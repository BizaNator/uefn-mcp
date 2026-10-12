#!/usr/bin/env python3
"""Normalize UEFN performance evidence and render a self-contained history report.

Python 3.10+, standard library only. This script reads an existing evidence
directory. It never controls UEFN, changes island content, or uploads data.

The ``build`` command writes:

* ``normalized_run.json`` (``uefn.performance-audit.run.v1``)
* ``history.json`` (``uefn.performance-audit.history.v1``)
* ``report.html`` (offline interactive comparison/history report)
* ``upload-plan.json`` (``uefn.performance-audit.upload-plan.v1``)

The upload plan is a deterministic hand-off contract for a future authenticated
hosted uploader. No endpoint, credential, or network operation is implemented.
"""
from __future__ import annotations

import argparse
import csv
from datetime import datetime, timezone
import fnmatch
import hashlib
import html
import json
import math
import os
from pathlib import Path
import re
import sys
from typing import Any, Iterable
from urllib.parse import quote


TOOL_VERSION = "1.0.0"
RUN_SCHEMA = "uefn.performance-audit.run.v1"
HISTORY_SCHEMA = "uefn.performance-audit.history.v1"
UPLOAD_SCHEMA = "uefn.performance-audit.upload-plan.v1"
MAX_SCAN_FILES = 50_000
MAX_PARSE_BYTES = 256 * 1024 * 1024

GROUPS = (
    "publish_memory",
    "project_size",
    "timing_insights",
    "spatial_profiler",
    "memory_snapshot",
    "primitive_stats",
    "logs",
)

HIGHEST_RE = re.compile(r"Highest Memory Usage:\s*([\d,]+)\s*/\s*([\d,]+)", re.I)
LOCATION_RE = re.compile(
    r"Highest Memory Location:\s*X=([\d,-]+)\s+Y=([\d,-]+)\s+Z=([\d,-]+)", re.I
)
MODULE_RE = re.compile(r"ModuleVersion\((\d+)\)")


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def utc_mtime(path: Path) -> str:
    return datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).isoformat().replace("+00:00", "Z")


def safe_float(value: Any) -> float | None:
    if value is None:
        return None
    raw = str(value).strip().replace(",", "")
    if not raw:
        return None
    try:
        number = float(raw)
    except ValueError:
        return None
    return number if math.isfinite(number) else None


def json_dump(value: Any, path: Path) -> None:
    path.write_text(
        json.dumps(value, indent=2, ensure_ascii=False, sort_keys=True, allow_nan=False) + "\n",
        encoding="utf-8",
    )


def read_text(path: Path, limit: int = MAX_PARSE_BYTES) -> str:
    data = path.read_bytes()[:limit]
    for encoding in ("utf-8-sig", "utf-16", "cp1252"):
        try:
            return data.decode(encoding)
        except UnicodeError:
            pass
    return data.decode("utf-8", errors="replace")


def read_table(path: Path) -> tuple[list[dict[str, str]], list[str], str]:
    if path.stat().st_size > MAX_PARSE_BYTES:
        raise ValueError(f"table exceeds {MAX_PARSE_BYTES} byte parser limit")
    text = read_text(path)
    sample = text[:65536]
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",\t;")
        delimiter = dialect.delimiter
    except csv.Error:
        delimiter = "\t" if "\t" in sample.partition("\n")[0] else ","
    reader = csv.DictReader(text.splitlines(), delimiter=delimiter)
    headers = [str(h or "").strip() for h in (reader.fieldnames or [])]
    rows: list[dict[str, str]] = []
    for raw in reader:
        rows.append({str(k or "").strip(): str(v or "").strip() for k, v in raw.items()})
    return rows, headers, delimiter


def classify(path: Path, headers: list[str] | None = None) -> str:
    name = path.name.lower()
    joined = " ".join(h.lower() for h in (headers or []))
    full = str(path).lower().replace("\\", "/")
    if name.endswith(".utrace"):
        return "timing_native_trace"
    header_set = {h.lower().replace(" ", "") for h in (headers or [])}
    if "memorytestresults-topresourcesbreakdownbytype" in name or "breakdown_by_type" in name:
        return "publish_memory_types"
    if "memorytestresults-topresourcesbysize" in name or "top_resources" in name:
        return "publish_memory_resources"
    if {"resource", "type", "size"}.issubset(header_set) and ("#actorrefs" in header_set or "#packagerefs" in header_set):
        return "publish_memory_resources"
    if {"type", "#", "size"}.issubset(header_set):
        return "publish_memory_types"
    if name.startswith("memorytestresults-") and name.endswith((".csv", ".tsv")):
        return "publish_memory_legacy"
    if "project_size" in name or "downloadsizebytes" in joined:
        return "project_size"
    if "primitivestats" in full or ("sum tris" in joined and "actor(s)" in joined):
        return "primitive_stats"
    if "memorysnapshot" in full or "memory snapshot" in joined:
        return "memory_snapshot"
    if "spatial" in full and (path.suffix.lower() in {".csv", ".tsv", ".json", ".uprofile"}):
        return "spatial_profiler"
    if any(token in name for token in ("timingevents", "timerstatistics", "timers", "threads")):
        return "timing_insights"
    if "inclusive" in joined and ("timer" in joined or "count" in joined):
        return "timing_insights"
    if path.suffix.lower() == ".log" or (path.suffix.lower() == ".txt" and "log" in name):
        return "log"
    return "other"


def group_for_kind(kind: str) -> str:
    if kind.startswith("publish_memory"):
        return "publish_memory"
    if kind == "project_size":
        return "project_size"
    if kind in {"timing_insights", "timing_native_trace"}:
        return "timing_insights"
    if kind in GROUPS:
        return kind
    if kind == "log":
        return "logs"
    return "other"


def discover(
    source: Path,
    output: Path | None = None,
    include_patterns: list[str] | None = None,
    exclude_patterns: list[str] | None = None,
) -> list[Path]:
    source = source.resolve()
    if not source.is_dir():
        raise ValueError(f"source is not a directory: {source}")
    out = output.resolve() if output else None
    found: list[Path] = []
    for path in sorted(source.rglob("*"), key=lambda p: str(p).lower()):
        if out and (path == out or out in path.parents):
            continue
        if path.is_symlink() or not path.is_file():
            continue
        rel = path.relative_to(source).as_posix()
        if include_patterns and not any(fnmatch.fnmatch(rel, pattern) for pattern in include_patterns):
            continue
        if exclude_patterns and any(fnmatch.fnmatch(rel, pattern) for pattern in exclude_patterns):
            continue
        found.append(path)
        if len(found) > MAX_SCAN_FILES:
            raise ValueError(f"source exceeds {MAX_SCAN_FILES} files")
    return found


def top_rows(rows: Iterable[dict[str, Any]], key: str, count: int = 50) -> list[dict[str, Any]]:
    eligible = [row for row in rows if isinstance(row.get(key), (int, float))]
    return sorted(eligible, key=lambda row: float(row[key]), reverse=True)[:count]


def parse_memory_resources(rows: list[dict[str, str]]) -> list[dict[str, Any]]:
    out = []
    for row in rows:
        value = safe_float(row.get("Size"))
        if value is None:
            continue
        out.append(
            {
                "resource": row.get("Resource") or row.get("Actor") or "UNKNOWN",
                "type": row.get("Type") or "UNKNOWN",
                "size_publish_units": value,
                "actor_refs": safe_float(row.get("# Actor Refs")),
                "package_refs": safe_float(row.get("# Package Refs")),
            }
        )
    return top_rows(out, "size_publish_units", 100)


def parse_memory_types(rows: list[dict[str, str]]) -> list[dict[str, Any]]:
    out = []
    for row in rows:
        size = safe_float(row.get("Size"))
        if size is None:
            continue
        out.append({"type": row.get("Type") or "UNKNOWN", "count": safe_float(row.get("#")), "size_publish_units": size})
    return top_rows(out, "size_publish_units", 100)


def parse_project_size(rows: list[dict[str, str]]) -> dict[str, Any]:
    parsed = []
    for row in rows:
        download = safe_float(row.get("DownloadSizeBytes"))
        upload = safe_float(row.get("UploadSizeBytes"))
        if download is None and upload is None:
            continue
        parsed.append(
            {
                "item": row.get("Item") or row.get("Package") or row.get("Name") or "UNKNOWN",
                "download_bytes": download,
                "upload_bytes": upload,
            }
        )
    return {
        "download_bytes": sum(r["download_bytes"] or 0 for r in parsed),
        "upload_bytes": sum(r["upload_bytes"] or 0 for r in parsed),
        "top_download": top_rows(parsed, "download_bytes", 100),
        "row_count": len(parsed),
    }


def parse_numeric_table(rows: list[dict[str, str]], limit: int = 100) -> dict[str, Any]:
    if not rows:
        return {"row_count": 0, "numeric_columns": [], "top_rows": []}
    numeric: dict[str, int] = {}
    for row in rows[: min(len(rows), 1000)]:
        for key, value in row.items():
            if safe_float(value) is not None:
                numeric[key] = numeric.get(key, 0) + 1
    columns = [key for key, count in numeric.items() if count >= max(1, min(len(rows), 1000) // 2)]
    rank = next((key for key in columns if any(token in key.lower() for token in ("size", "inclusive", "total", "memory", "time"))), None)
    cooked = []
    for row in rows:
        item = dict(row)
        for key in columns:
            item[key] = safe_float(row.get(key))
        cooked.append(item)
    if rank:
        cooked = sorted(cooked, key=lambda r: r.get(rank) or 0, reverse=True)
    return {"row_count": len(rows), "numeric_columns": columns, "rank_column": rank, "top_rows": cooked[:limit]}


def parse_log_metrics(text: str) -> dict[str, Any]:
    highest = list(HIGHEST_RE.finditer(text))
    locations = list(LOCATION_RE.finditer(text))
    modules = list(MODULE_RE.finditer(text))
    return {
        "highest_units": int(highest[-1].group(1).replace(",", "")) if highest else None,
        "limit_units": int(highest[-1].group(2).replace(",", "")) if highest else None,
        "highest_location_xyz": [int(locations[-1].group(i).replace(",", "")) for i in range(1, 4)] if locations else None,
        "module_version": modules[-1].group(1) if modules else None,
    }


def normalize_run(
    source: Path,
    output: Path | None,
    metadata: dict[str, str],
    include_patterns: list[str] | None = None,
    exclude_patterns: list[str] | None = None,
) -> dict[str, Any]:
    files = discover(source, output, include_patterns, exclude_patterns)
    evidence: list[dict[str, Any]] = []
    parsed: dict[str, list[dict[str, Any]]] = {group: [] for group in GROUPS}
    parsed["other"] = []
    log_metrics: list[dict[str, Any]] = []

    for path in files:
        headers: list[str] = []
        rows: list[dict[str, str]] = []
        parse_error = None
        if path.suffix.lower() in {".csv", ".tsv"}:
            try:
                rows, headers, _ = read_table(path)
            except (OSError, ValueError, csv.Error) as exc:
                parse_error = str(exc)
        kind = classify(path, headers)
        rel = path.relative_to(source.resolve()).as_posix()
        record = {
            "path": rel,
            "kind": kind,
            "group": group_for_kind(kind),
            "sha256": sha256_file(path),
            "bytes": path.stat().st_size,
            "mtime_utc": utc_mtime(path),
            "parse_status": "error" if parse_error else ("parsed" if rows else "preserved"),
        }
        if parse_error:
            record["parse_error"] = parse_error
        evidence.append(record)

        summary: dict[str, Any] | None = None
        if rows:
            if kind == "publish_memory_resources":
                summary = {"resources": parse_memory_resources(rows), "row_count": len(rows)}
            elif kind == "publish_memory_types":
                summary = {"types": parse_memory_types(rows), "row_count": len(rows)}
            elif kind == "publish_memory_legacy":
                summary = parse_numeric_table(rows)
            elif kind == "project_size":
                summary = parse_project_size(rows)
            elif kind in {"timing_insights", "spatial_profiler", "memory_snapshot", "primitive_stats"}:
                summary = parse_numeric_table(rows)
        if kind == "log":
            try:
                metrics = parse_log_metrics(read_text(path))
                if any(value is not None for value in metrics.values()):
                    log_metrics.append({"path": rel, **metrics})
            except OSError as exc:
                record["parse_status"] = "error"
                record["parse_error"] = str(exc)
        if summary is not None:
            parsed[group_for_kind(kind)].append({"path": rel, "kind": kind, **summary})

    evidence_hash = hashlib.sha256(
        "\n".join(f"{row['path']}\0{row['sha256']}\0{row['bytes']}" for row in evidence).encode("utf-8")
    ).hexdigest()
    run_id = metadata.get("run_id") or f"run-{evidence_hash[:12]}"
    latest_mtime = max((row["mtime_utc"] for row in evidence), default="UNKNOWN")
    newest_log = log_metrics[-1] if log_metrics else {}

    status = {}
    for group in GROUPS:
        group_evidence = [row for row in evidence if row["group"] == group]
        errors = [row for row in group_evidence if row["parse_status"] == "error"]
        status[group] = {
            "state": "missing" if not group_evidence else ("partial" if errors else "available"),
            "evidence_count": len(group_evidence),
            "parse_error_count": len(errors),
        }

    memory_resources = next(
        (item["resources"] for item in reversed(parsed["publish_memory"]) if "resources" in item), []
    )
    memory_types = next((item["types"] for item in reversed(parsed["publish_memory"]) if "types" in item), [])
    project_size = next((item for item in reversed(parsed["project_size"]) if "download_bytes" in item), None)

    return {
        "schema": RUN_SCHEMA,
        "tool_version": TOOL_VERSION,
        "run": {
            "id": run_id,
            "project": metadata.get("project") or "UNKNOWN",
            "module_version": metadata.get("module_version") or newest_log.get("module_version") or "UNKNOWN",
            "source_revision": metadata.get("source_revision") or "UNKNOWN",
            "engine_build": metadata.get("engine_build") or "UNKNOWN",
            "platform": metadata.get("platform") or "UNKNOWN",
            "scenario": metadata.get("scenario") or "UNKNOWN",
            "captured_utc": metadata.get("captured_utc") or latest_mtime,
            "captured_utc_basis": "operator" if metadata.get("captured_utc") else "latest_evidence_mtime",
            "source_root": portable_root(source.resolve(), output),
            "evidence_set_sha256": evidence_hash,
            "include_patterns": include_patterns or [],
            "exclude_patterns": exclude_patterns or [],
        },
        "availability": status,
        "measurements": {
            "publish_memory": {
                "highest_units": newest_log.get("highest_units"),
                "limit_units": newest_log.get("limit_units"),
                "highest_location_xyz": newest_log.get("highest_location_xyz"),
                "resources": memory_resources,
                "types": memory_types,
                "unit": "publish_memory_units",
            },
            "project_size": ({**project_size, "unit": "bytes"} if project_size else {"download_bytes": None, "upload_bytes": None, "top_download": [], "unit": "bytes"}),
            "timing_insights": parsed["timing_insights"],
            "spatial_profiler": parsed["spatial_profiler"],
            "memory_snapshot": parsed["memory_snapshot"],
            "primitive_stats": parsed["primitive_stats"],
        },
        "evidence": evidence,
        "limitations": [
            "Publish memory units, download bytes, Memory Snapshot bytes, Primitive Stats sizes, and timing durations remain separate units.",
            "A CSV name or file mtime does not by itself prove association with the named module version; pin metadata for controlled A/B runs.",
            "Spatial Profiler and Memory Snapshot native captures are preserved and indexed; their save/reopen acceptance requires a separate receipt.",
        ],
    }


def portable_root(source: Path, report_dir: Path | None) -> str:
    """Evidence root relative to the report directory, so no absolute local
    path (drive letter, user profile) is written into run/history/report
    files that the upload plan hands to a hosted adapter."""
    if report_dir is None:
        return source.name or "."
    try:
        return os.path.relpath(source, report_dir.resolve()).replace("\\", "/")
    except ValueError:  # different Windows drive: keep only the leaf name
        return source.name or "."


def load_run(path: Path, report_dir: Path | None = None) -> dict[str, Any]:
    value = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(value, dict) or value.get("schema") != RUN_SCHEMA:
        raise ValueError(f"history input is not {RUN_SCHEMA}: {path}")
    root = value.get("run", {}).get("source_root")
    if root and report_dir is not None:
        absolute = Path(root) if Path(root).is_absolute() else (path.parent / root).resolve()
        value["run"]["source_root"] = portable_root(absolute, report_dir)
    return value


def metric_value(run: dict[str, Any], key: str) -> float | None:
    if key == "publish_memory_units":
        return run.get("measurements", {}).get("publish_memory", {}).get("highest_units")
    if key == "download_bytes":
        return run.get("measurements", {}).get("project_size", {}).get("download_bytes")
    if key == "upload_bytes":
        return run.get("measurements", {}).get("project_size", {}).get("upload_bytes")
    return None


def build_history(current: dict[str, Any], older: list[dict[str, Any]]) -> dict[str, Any]:
    by_id: dict[str, dict[str, Any]] = {}
    for run in [*older, current]:
        by_id[run["run"]["id"]] = run
    runs = sorted(by_id.values(), key=lambda r: (r["run"].get("captured_utc", ""), r["run"]["id"]))
    comparisons = []
    for before, after in zip(runs, runs[1:]):
        deltas = []
        for key, unit in (("publish_memory_units", "publish_memory_units"), ("download_bytes", "bytes"), ("upload_bytes", "bytes")):
            a, b = metric_value(before, key), metric_value(after, key)
            deltas.append({"metric": key, "unit": unit, "before": a, "after": b, "delta": (b - a) if a is not None and b is not None else None})
        previous_resources = {
            (r.get("resource"), r.get("type")): r.get("size_publish_units")
            for r in before.get("measurements", {}).get("publish_memory", {}).get("resources", [])
        }
        changed = []
        for row in after.get("measurements", {}).get("publish_memory", {}).get("resources", []):
            key = (row.get("resource"), row.get("type"))
            old = previous_resources.get(key)
            new = row.get("size_publish_units")
            if old is not None and new is not None and old != new:
                changed.append({"resource": key[0], "type": key[1], "before": old, "after": new, "delta": new - old, "unit": "publish_memory_units"})
        comparisons.append({"before_run_id": before["run"]["id"], "after_run_id": after["run"]["id"], "metrics": deltas, "resource_deltas": sorted(changed, key=lambda r: abs(r["delta"]), reverse=True)[:100]})
    return {"schema": HISTORY_SCHEMA, "tool_version": TOOL_VERSION, "runs": runs, "comparisons": comparisons}


def report_link(report_dir: Path, source_root: Path, rel: str) -> str:
    absolute = source_root / Path(rel)
    target = os.path.relpath(absolute, report_dir).replace("\\", "/")
    return "/".join(quote(part) for part in target.split("/"))


def render_html(history: dict[str, Any], report_dir: Path) -> str:
    payload = json.dumps(history, ensure_ascii=False, sort_keys=True, allow_nan=False).replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
    # Evidence links are computed outside JS so the report remains portable with
    # its sibling evidence tree. Raw paths are labels, never injected as HTML.
    links: dict[str, dict[str, str]] = {}
    for run in history["runs"]:
        source = report_dir / run["run"]["source_root"]
        links[run["run"]["id"]] = {row["path"]: report_link(report_dir, source, row["path"]) for row in run["evidence"]}
    link_payload = json.dumps(links, ensure_ascii=False, sort_keys=True).replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
    return """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>UEFN Performance Audit History</title>
<style>
:root{--bg:#09111f;--panel:#111d30;--ink:#eaf2ff;--muted:#91a3bd;--line:#263750;--accent:#43d7b4;--bad:#ff6b7c;--warn:#ffca65}*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:14px/1.45 system-ui,Segoe UI,sans-serif}header{padding:24px 28px;border-bottom:1px solid var(--line);background:#0c1728;position:sticky;top:0;z-index:2}h1{margin:0 0 6px;font-size:24px}h2{font-size:17px;margin:0 0 12px}.muted{color:var(--muted)}main{padding:22px;display:grid;gap:18px}.controls,.cards,.grid{display:grid;gap:12px}.controls{grid-template-columns:minmax(220px,1fr) minmax(180px,.5fr)}.cards{grid-template-columns:repeat(auto-fit,minmax(190px,1fr))}.grid{grid-template-columns:repeat(auto-fit,minmax(430px,1fr))}.panel,.card{background:var(--panel);border:1px solid var(--line);border-radius:11px;padding:16px;min-width:0}.value{font-size:28px;font-weight:750}.delta.good{color:var(--accent)}.delta.bad{color:var(--bad)}select,input{width:100%;padding:9px 10px;border:1px solid var(--line);border-radius:7px;background:#0b1525;color:var(--ink)}table{width:100%;border-collapse:collapse;font-size:12px}th,td{text-align:left;border-bottom:1px solid var(--line);padding:7px;vertical-align:top}th{color:#b9c8dc;position:sticky;top:0;background:var(--panel);cursor:pointer}.scroll{max-height:460px;overflow:auto}.badge{display:inline-block;border:1px solid var(--line);padding:2px 7px;border-radius:99px;margin:2px;color:var(--muted)}.missing{color:var(--warn)}svg{width:100%;height:210px;overflow:visible}.axis{stroke:#50637e;stroke-width:1}.series{fill:none;stroke:var(--accent);stroke-width:3}.dot{fill:var(--accent)}a{color:#8bcaff;text-decoration:none}code{word-break:break-all;color:#c3d4ea}.wide{grid-column:1/-1}@media(max-width:800px){.controls,.grid{grid-template-columns:1fr}}
</style></head><body><header><h1>UEFN performance audit history</h1><div class="muted">Publish memory, cooked size, snapshot/profiler evidence, Primitive Stats and Timing Insights remain separate measurement systems.</div></header>
<main><section class="controls"><label>Run<select id="run"></select></label><label>Filter resources/evidence<input id="filter" placeholder="name, type, path"></label></section><section class="cards" id="cards"></section><section class="grid"><article class="panel"><h2>Publish memory history</h2><svg id="chart" viewBox="0 0 720 210"></svg></article><article class="panel"><h2>Evidence coverage</h2><div id="coverage"></div></article><article class="panel wide"><h2>Largest publish-memory resources</h2><div class="scroll"><table><thead><tr><th>Resource</th><th>Type</th><th>Size units</th><th>Actor refs</th><th>Package refs</th></tr></thead><tbody id="resources"></tbody></table></div></article><article class="panel wide"><h2>Cooked download leaders</h2><div class="scroll"><table><thead><tr><th>Item</th><th>Download</th><th>Upload</th></tr></thead><tbody id="download"></tbody></table></div></article><article class="panel wide"><h2>Comparison with previous run</h2><div id="comparison"></div></article><article class="panel wide"><h2>Raw evidence and hashes</h2><div class="scroll"><table><thead><tr><th>Kind</th><th>Path</th><th>Bytes</th><th>SHA-256</th><th>Parse</th></tr></thead><tbody id="evidence"></tbody></table></div></article><article class="panel wide"><h2>Profiler, snapshot, timing and Primitive Stats summaries</h2><pre id="details" class="muted"></pre></article></section></main>
<script id="data" type="application/json">""" + payload + """</script><script id="links" type="application/json">""" + link_payload + """</script>
<script>
const H=JSON.parse(document.querySelector('#data').textContent),L=JSON.parse(document.querySelector('#links').textContent);const $=s=>document.querySelector(s),esc=s=>String(s??'').replace(/[&<>\"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));const fmt=(v,u)=>v==null?'MISSING':u==='bytes'?`${(v/1048576).toFixed(2)} MiB`:Number(v).toLocaleString();const sel=$('#run');H.runs.forEach(r=>sel.add(new Option(`${r.run.id} — ${r.run.captured_utc}`,r.run.id)));sel.value=H.runs.at(-1)?.run.id||'';function current(){return H.runs.find(r=>r.run.id===sel.value)}function delta(v,u){if(v==null)return '<span class="missing">no comparable value</span>';let c=v<0?'good':v>0?'bad':'';return `<span class="delta ${c}">${v>0?'+':''}${fmt(v,u)}</span>`}function renderChart(){let pts=H.runs.map((r,i)=>({i,v:r.measurements.publish_memory.highest_units})).filter(x=>x.v!=null),svg=$('#chart');if(!pts.length){svg.innerHTML='<text x="20" y="40" fill="#91a3bd">No terminal publish-memory values captured.</text>';return}let max=Math.max(...pts.map(p=>p.v),100000),min=Math.min(...pts.map(p=>p.v),0),x=i=>40+(i/(Math.max(1,H.runs.length-1)))*650,y=v=>175-((v-min)/(max-min||1))*145;let d=pts.map((p,j)=>`${j?'L':'M'} ${x(p.i)} ${y(p.v)}`).join(' ');svg.innerHTML=`<line class="axis" x1="40" y1="175" x2="690" y2="175"/><line class="axis" x1="40" y1="30" x2="40" y2="175"/><path class="series" d="${d}"/>${pts.map(p=>`<circle class="dot" cx="${x(p.i)}" cy="${y(p.v)}" r="5"><title>${esc(H.runs[p.i].run.id)}: ${fmt(p.v)}</title></circle>`).join('')}<text x="44" y="24" fill="#91a3bd">${fmt(max)} units</text>`}function render(){let r=current(),q=$('#filter').value.toLowerCase(),m=r.measurements,idx=H.runs.indexOf(r),cmp=idx>0?H.comparisons.find(c=>c.before_run_id===H.runs[idx-1].run.id&&c.after_run_id===r.run.id):null,dm=cmp?.metrics.find(x=>x.metric==='publish_memory_units'),dd=cmp?.metrics.find(x=>x.metric==='download_bytes');$('#cards').innerHTML=`<div class="card"><div class="muted">Publish peak</div><div class="value">${fmt(m.publish_memory.highest_units)}</div><div>${delta(dm?.delta,'publish_memory_units')}</div></div><div class="card"><div class="muted">Publish limit</div><div class="value">${fmt(m.publish_memory.limit_units)}</div><div>${m.publish_memory.highest_location_xyz?esc(m.publish_memory.highest_location_xyz.join(', ')):'location MISSING'}</div></div><div class="card"><div class="muted">Cooked download</div><div class="value">${fmt(m.project_size.download_bytes,'bytes')}</div><div>${delta(dd?.delta,'bytes')}</div></div><div class="card"><div class="muted">Run / module</div><div class="value" style="font-size:18px">${esc(r.run.id)}</div><div>${esc(r.run.module_version)} · ${esc(r.run.source_revision)}</div></div>`;$('#coverage').innerHTML=Object.entries(r.availability).map(([k,v])=>`<span class="badge ${v.state==='missing'?'missing':''}">${esc(k)}: ${esc(v.state)} (${v.evidence_count})</span>`).join('');$('#resources').innerHTML=m.publish_memory.resources.filter(x=>JSON.stringify(x).toLowerCase().includes(q)).map(x=>`<tr><td>${esc(x.resource)}</td><td>${esc(x.type)}</td><td>${fmt(x.size_publish_units)}</td><td>${fmt(x.actor_refs)}</td><td>${fmt(x.package_refs)}</td></tr>`).join('')||'<tr><td colspan="5" class="missing">No matching resource rows.</td></tr>';$('#download').innerHTML=m.project_size.top_download.filter(x=>JSON.stringify(x).toLowerCase().includes(q)).map(x=>`<tr><td>${esc(x.item)}</td><td>${fmt(x.download_bytes,'bytes')}</td><td>${fmt(x.upload_bytes,'bytes')}</td></tr>`).join('')||'<tr><td colspan="3" class="missing">No matching Project Size rows.</td></tr>';$('#comparison').innerHTML=cmp?`<p>Against <b>${esc(cmp.before_run_id)}</b></p><table><thead><tr><th>Metric</th><th>Before</th><th>After</th><th>Delta</th></tr></thead><tbody>${cmp.metrics.map(x=>`<tr><td>${esc(x.metric)}</td><td>${fmt(x.before,x.unit)}</td><td>${fmt(x.after,x.unit)}</td><td>${delta(x.delta,x.unit)}</td></tr>`).join('')}</tbody></table>`:'<span class="missing">No previous normalized run.</span>';$('#evidence').innerHTML=r.evidence.filter(x=>JSON.stringify(x).toLowerCase().includes(q)).map(x=>`<tr><td>${esc(x.kind)}</td><td><a href="${esc(L[r.run.id]?.[x.path]||'#')}">${esc(x.path)}</a></td><td>${fmt(x.bytes,'bytes')}</td><td><code>${esc(x.sha256)}</code></td><td>${esc(x.parse_status)}</td></tr>`).join('');$('#details').textContent=JSON.stringify({timing_insights:m.timing_insights,spatial_profiler:m.spatial_profiler,memory_snapshot:m.memory_snapshot,primitive_stats:m.primitive_stats,limitations:r.limitations},null,2)}sel.onchange=render;$('#filter').oninput=render;renderChart();render();
</script></body></html>"""


def make_upload_plan(run: dict[str, Any], history: dict[str, Any], outputs: dict[str, Path]) -> dict[str, Any]:
    files = []
    for role, path in sorted(outputs.items()):
        files.append({"role": role, "path": path.name, "sha256": sha256_file(path), "bytes": path.stat().st_size, "content_type": "text/html" if path.suffix == ".html" else "application/json"})
    key_seed = "\n".join(f"{row['role']}\0{row['sha256']}" for row in files)
    return {
        "schema": UPLOAD_SCHEMA,
        "tool_version": TOOL_VERSION,
        "network_performed": False,
        "authentication": "required_by_future_hosted_adapter",
        "proposed_operation": "POST audit bundle, then return immutable audit URL and project history URL",
        "project": run["run"]["project"],
        "run_id": run["run"]["id"],
        "idempotency_key": hashlib.sha256(key_seed.encode("utf-8")).hexdigest(),
        "history_run_ids": [item["run"]["id"] for item in history["runs"]],
        "files": files,
    }


def build(args: argparse.Namespace) -> dict[str, Any]:
    source = args.source.resolve()
    output = args.output.resolve()
    if output == source:
        raise ValueError("output must not equal source")
    metadata = {key: getattr(args, key, None) for key in ("run_id", "project", "module_version", "source_revision", "engine_build", "platform", "scenario", "captured_utc")}
    run = normalize_run(source, output, metadata, args.include, args.exclude)
    history_inputs = [load_run(path.resolve(), output) for path in args.history]
    history = build_history(run, history_inputs)
    planned = {"normalized_run": str(output / "normalized_run.json"), "history": str(output / "history.json"), "report": str(output / "report.html"), "upload_plan": str(output / "upload-plan.json")}
    if args.dry_run:
        return {"ok": True, "dry_run": True, "schema": RUN_SCHEMA, "run_id": run["run"]["id"], "availability": run["availability"], "evidence_count": len(run["evidence"]), "planned_outputs": planned}
    if output.exists() and any(output.iterdir()):
        raise ValueError(f"output directory must be new or empty: {output}")
    output.mkdir(parents=True, exist_ok=True)
    run_path, history_path, report_path, upload_path = (output / "normalized_run.json", output / "history.json", output / "report.html", output / "upload-plan.json")
    json_dump(run, run_path)
    json_dump(history, history_path)
    report_path.write_text(render_html(history, output), encoding="utf-8")
    upload = make_upload_plan(run, history, {"normalized_run": run_path, "history": history_path, "report": report_path})
    json_dump(upload, upload_path)
    return {"ok": True, "dry_run": False, "run_id": run["run"]["id"], "availability": run["availability"], "evidence_count": len(run["evidence"]), "outputs": {**planned, "upload_plan_sha256": sha256_file(upload_path)}, "network_performed": False}


def parser() -> argparse.ArgumentParser:
    root = argparse.ArgumentParser(description=__doc__)
    root.add_argument("--version", action="version", version=TOOL_VERSION)
    sub = root.add_subparsers(dest="command", required=True)
    cmd = sub.add_parser("build", help="normalize one evidence directory and render history/report/upload plan")
    cmd.add_argument("--source", required=True, type=Path)
    cmd.add_argument("--output", required=True, type=Path)
    cmd.add_argument("--history", action="append", default=[], type=Path, help="prior normalized_run.json; repeatable")
    cmd.add_argument("--include", action="append", default=[], help="bundle-relative glob to include; repeatable")
    cmd.add_argument("--exclude", action="append", default=[], help="bundle-relative glob to exclude; repeatable")
    cmd.add_argument("--run-id")
    cmd.add_argument("--project")
    cmd.add_argument("--module-version")
    cmd.add_argument("--source-revision")
    cmd.add_argument("--engine-build")
    cmd.add_argument("--platform")
    cmd.add_argument("--scenario")
    cmd.add_argument("--captured-utc")
    cmd.add_argument("--dry-run", action="store_true")
    return root


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    try:
        result = build(args)
        print(json.dumps(result, ensure_ascii=False, sort_keys=True, allow_nan=False))
        return 0
    except (OSError, ValueError, TypeError, KeyError, json.JSONDecodeError) as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
