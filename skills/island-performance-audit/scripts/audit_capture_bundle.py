#!/usr/bin/env python3
"""Offline evidence integrity and readiness report. Python 3.10+, stdlib only.

No editor calls, network, CSV aggregation, unit conversion or source modification.
Readiness is a review of recorded evidence, not independent gameplay verification.
init --output NEW_DIR; review manifest.json --output NEW_REPORT_DIR
Exit codes: 0 PASS, 1 FAIL, 2 INCOMPLETE; malformed invocation/file errors: 2.
"""
from __future__ import annotations

import argparse
from datetime import datetime, timezone
import hashlib
import html
import json
import math
import os
from pathlib import Path, PureWindowsPath
import re
import stat
import sys
from urllib.parse import quote

TOOL_VERSION = "1.1.0"
REQUIRED_RUN = ("id", "project", "engine_build", "module_version", "source_revision",
                "platform", "client", "scenario", "cook_method", "captured_utc")
REQUIRED_CHECKS = ("publish_memory", "download_budget", "validation", "gameplay",
                   "spatial_capture_reopen", "memory_snapshot_export", "timing_capture")
PIN_KEYS = ("run_id", "module_version", "source_revision", "engine_build")
REOPEN_STATES = {"not_attempted", "passed", "failed", "unsupported", "not_applicable", "unknown"}
CHECK_KINDS = {
    "publish_memory": "publish_memory_result",
    "download_budget": "project_size_result",
    "validation": "validation_receipt",
    "gameplay": "gameplay_receipt",
    "memory_snapshot_export": "memory_snapshot_csv",
}
TIMING_UI_KINDS = {"timing_threads_csv", "timing_timers_csv", "timing_events_csv", "timing_statistics_csv"}


def fingerprint_file(path: Path) -> dict:
    digest = hashlib.sha256()
    before = path.stat()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    after = path.stat()
    if (before.st_size, before.st_mtime_ns, before.st_ino) != (after.st_size, after.st_mtime_ns, after.st_ino):
        raise ValueError(f"File changed while hashing: {path}")
    return {"sha256": digest.hexdigest(), "bytes": after.st_size, "mtime_ns": after.st_mtime_ns}


def sha256_file(path: Path) -> str:
    return fingerprint_file(path)["sha256"]


def contained_artifact_path(root: Path, raw: str) -> Path:
    """Refuse untrusted path escapes before stat/hash can reach an outside file."""
    if (any(ord(c) < 32 for c in raw) or ":" in raw or raw.startswith(("/", "\\"))
            or PureWindowsPath(raw).drive or Path(raw).is_absolute()):
        raise ValueError("artifact path must be bundle-relative; absolute, UNC, device, URL and control-character paths are refused")
    relative = Path(raw.replace("\\", "/"))
    if ".." in relative.parts:
        raise ValueError("parent traversal is refused; copy the artifact into the bundle")
    current = root
    for part in relative.parts:
        current = current / part
        try:
            meta = current.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(meta.st_mode) or getattr(meta, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400):
            raise ValueError("symbolic links, junctions and reparse points are refused")
    resolved = current.resolve()
    if not resolved.is_relative_to(root):
        raise ValueError("resolved artifact is outside the bundle")
    return resolved


def utc_timestamp(value) -> bool:
    if not isinstance(value, str):
        return False
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return parsed.utcoffset() is not None and parsed.utcoffset().total_seconds() == 0
    except ValueError:
        return False


def text_present(value) -> bool:
    return isinstance(value, str) and bool(value.strip())


def audit_manifest(manifest_path: Path) -> dict:
    manifest_path = manifest_path.resolve()
    manifest_before = manifest_path.stat()
    manifest_raw = manifest_path.read_bytes()
    manifest_after = manifest_path.stat()
    if (manifest_before.st_size, manifest_before.st_mtime_ns, manifest_before.st_ino) != (manifest_after.st_size, manifest_after.st_mtime_ns, manifest_after.st_ino):
        raise ValueError("Manifest changed while reading")
    manifest_hash = hashlib.sha256(manifest_raw).hexdigest()
    document = json.loads(manifest_raw.decode("utf-8-sig"))
    if not isinstance(document, dict):
        raise ValueError("Manifest must be a JSON object")
    issues = []

    def issue(status, message):
        issues.append({"status": status, "message": message})

    if document.get("schema_version") != 1:
        issue("INCOMPLETE", "schema_version must be 1")
    run = document.get("run", {})
    if not isinstance(run, dict):
        run = {}
    for key in REQUIRED_RUN:
        if not text_present(run.get(key)):
            issue("INCOMPLETE", f"Missing run metadata: {key}")
        elif run[key].strip().lower() in {"unknown", "unavailable", "not recorded", "pending", "tbd"}:
            issue("INCOMPLETE", f"Run metadata not established: {key}")
    if not utc_timestamp(run.get("captured_utc")):
        issue("INCOMPLETE", "run.captured_utc must be an ISO 8601 UTC timestamp")
    if "baseline_run_id" in document and (not text_present(document["baseline_run_id"]) or document["baseline_run_id"] == run.get("id")):
        issue("INCOMPLETE", "baseline_run_id must identify a different run")

    def records(key):
        value = document.get(key, [])
        if not isinstance(value, list) or any(not isinstance(row, dict) for row in value):
            issue("INCOMPLETE", f"{key} must be an array of objects")
            return []
        return value

    artifacts, by_id = [], {}
    for source in records("artifacts"):
        row = dict(source)
        aid = row.get("id")
        row.update(status="VERIFIED", external=False, problems=[])

        def problem(status, message):
            row["problems"].append(message)
            if row["status"] != "FAIL":
                row["status"] = status
            issue(status, f"Artifact {aid or '<unnamed>'}: {message}")

        for key in ("id", "kind", "path", "scope", "capture_utc", "reopen_status"):
            if not text_present(row.get(key)):
                problem("INCOMPLETE", f"missing {key}")
        if not utc_timestamp(row.get("capture_utc")):
            if row.get("run_association") == "unverified" and row.get("capture_utc") == "UNKNOWN":
                row["capture_time_status"] = "UNKNOWN; filesystem mtime is not capture time"
            else:
                problem("INCOMPLETE", "capture_utc must be UTC ISO 8601, or explicit UNKNOWN for unverified evidence")
        if row.get("reopen_status") not in REOPEN_STATES:
            problem("INCOMPLETE", "invalid reopen_status")
        if not isinstance(row.get("reopen_evidence", []), list):
            problem("INCOMPLETE", "reopen_evidence must be an array of artifact IDs")
        if not isinstance(aid, str) or not aid:
            aid = f"invalid-artifact-{len(artifacts)}"
            row["id"] = aid
        if aid in by_id:
            problem("FAIL", "duplicate artifact ID")
            by_id[aid]["status"] = "FAIL"
            by_id[aid]["problems"].append("duplicate artifact ID")
        association = row.get("run_association")
        if association not in ("verified", "unverified"):
            problem("INCOMPLETE", "run_association must explicitly be verified or unverified")
        if not text_present(row.get("run_id")):
            problem("INCOMPLETE", "explicit run_id is required")
        for key in PIN_KEYS:
            run_key = "id" if key == "run_id" else key
            if key in row and row[key] != run.get(run_key):
                problem("FAIL", f"{key} does not match this run; put historical data in a separate manifest")
            elif association == "verified" and not text_present(row.get(key)):
                problem("INCOMPLETE", f"verified run association requires {key}")
        expected = row.get("sha256", "")
        valid_hash = isinstance(expected, str) and re.fullmatch(r"[0-9a-fA-F]{64}", expected)
        if not valid_hash:
            problem("INCOMPLETE", "missing or invalid expected SHA256")
        raw_path = row.get("path")
        if text_present(raw_path):
            try:
                resolved = contained_artifact_path(manifest_path.parent, raw_path)
                row["resolved_path"] = str(resolved)
                if not resolved.is_file():
                    problem("INCOMPLETE", "file missing or not a regular file")
                else:
                    fingerprint = fingerprint_file(resolved)
                    row["bytes"] = fingerprint["bytes"]
                    row["actual_sha256"] = fingerprint["sha256"]
                    row["mtime_ns"] = fingerprint["mtime_ns"]
                    if valid_hash and row["actual_sha256"] != expected.lower():
                        problem("FAIL", "SHA256 mismatch")
            except (OSError, ValueError) as exc:
                problem("INCOMPLETE", f"artifact cannot be safely read: {exc}")
        artifacts.append(row)
        by_id[aid] = row

    # A reopen is an operator claim supported by a separate retained receipt.
    # Hash verification proves preservation, not that the viewer import occurred.
    for row in artifacts:
        if row.get("reopen_status") == "passed":
            refs = row.get("reopen_evidence", [])
            if (not isinstance(refs, list) or not refs or
                    any(not isinstance(ref, str) or ref == row["id"] or
                        ref not in by_id or by_id[ref]["status"] != "VERIFIED" or
                        by_id[ref].get("run_association") != "verified" or
                        by_id[ref].get("kind") != "reopen_receipt" or
                        by_id[ref].get("reopens_artifact_id") != row["id"] or
                        by_id[ref].get("terminal_result") != "passed" or
                        by_id[ref].get("reopen_status") == "passed" for ref in refs)):
                row["problems"].append("reopen passed claim lacks a separate verified receipt")
                if row["status"] != "FAIL":
                    row["status"] = "INCOMPLETE"
                issue("INCOMPLETE", f"Artifact {row['id']}: reopen claim lacks a verified terminal receipt (not another reopened capture)")

    checks, seen_checks = [], set()
    for source in records("checks"):
        row = dict(source)
        cid = row.get("id")
        row["recorded_status"] = row.get("status", "unknown")
        row["problems"] = []
        if not text_present(cid):
            cid = f"invalid-check-{len(checks)}"
            row["id"] = cid
            row["problems"].append("missing check ID")
        if cid in seen_checks:
            row["problems"].append("duplicate check ID")
            issue("INCOMPLETE", f"Duplicate check ID: {cid}")
        seen_checks.add(cid)
        if row["recorded_status"] not in ("pass", "fail", "unknown"):
            row["problems"].append("status must be pass, fail or unknown")
        if not text_present(row.get("label")):
            row["problems"].append("missing label")
        evidence = row.get("evidence_ids", [])
        if not isinstance(evidence, list) or not evidence or any(not isinstance(x, str) for x in evidence):
            row["problems"].append("no valid evidence IDs")
        else:
            for aid in evidence:
                if aid not in by_id or by_id[aid]["status"] != "VERIFIED":
                    row["problems"].append(f"evidence {aid} is missing or not verified")
                elif by_id[aid].get("run_association") != "verified":
                    row["problems"].append(f"evidence {aid} is preserved but its association with this run is unverified")
        if row["recorded_status"] == "pass":
            ready = [by_id[x] for x in evidence if isinstance(x, str) and x in by_id] if isinstance(evidence, list) else []
            kinds = {r.get("kind") for r in ready if isinstance(r.get("kind"), str)}
            if cid in CHECK_KINDS and CHECK_KINDS[cid] not in kinds:
                row["problems"].append(f"passing check requires artifact kind {CHECK_KINDS[cid]}")
            if cid == "spatial_capture_reopen" and not any(r.get("kind") == "spatial_profiler_native" and r.get("reopen_status") == "passed" for r in ready):
                row["problems"].append("passing check requires a spatial_profiler_native capture with passed reopen and separate terminal receipt")
            if cid == "timing_capture" and "timing_native_trace" not in kinds:
                limits = row.get("limitations")
                if not TIMING_UI_KINDS.issubset(kinds):
                    row["problems"].append("passing timing check requires a native trace or all four timing UI export kinds")
                if not isinstance(limits, list) or not limits or any(not text_present(v) for v in limits):
                    row["problems"].append("UI-only timing evidence requires explicit limitations as a nonempty string array")
            if not text_present(row.get("notes")):
                row["problems"].append("passing check requires human-reviewed scope/result notes")
        if row["recorded_status"] == "unknown":
            row["problems"].append("result not established")
        row["status"] = ("INCOMPLETE" if row["problems"] else
                         "PASS" if row["recorded_status"] == "pass" else "FAIL")
        checks.append(row)
    for cid in REQUIRED_CHECKS:
        if cid not in seen_checks:
            checks.append({"id": cid, "label": cid, "status": "INCOMPLETE",
                           "recorded_status": "unknown", "evidence_ids": [],
                           "notes": "Required check missing", "problems": ["required check missing"]})

    metrics = []
    for source in records("metrics"):
        row = dict(source)
        problems = []
        value = row.get("value")
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            problems.append("value must be a finite number")
            row["value"] = None
        for key in ("name", "unit", "source_artifact_id", "scope"):
            if not text_present(row.get(key)):
                problems.append(f"missing {key}")
        aid = row.get("source_artifact_id")
        if not isinstance(aid, str) or aid not in by_id or by_id[aid]["status"] != "VERIFIED":
            problems.append("metric source is missing or not verified")
        elif by_id[aid].get("run_association") != "verified":
            problems.append("metric source run association is unverified")
        row["status"] = "INCOMPLETE" if problems else "VERIFIED"
        row["problems"] = problems
        metrics.append(row)
        for problem in problems:
            issue("INCOMPLETE", f"Metric {row.get('name', '<unnamed>')}: {problem}")

    collection = document.get("collection")
    if collection is not None:
        if not isinstance(collection, dict) or collection.get("status") not in ("COMPLETE", "INCOMPLETE"):
            issue("INCOMPLETE", "collection must record COMPLETE or INCOMPLETE")
            collection = None
        else:
            if collection["status"] != "COMPLETE":
                issue("INCOMPLETE", "Collector reports incomplete evidence collection")
            # Collector metadata is displayed as recorded, never converted into game memory.
            collection = {"status": collection["status"],
                          "summary_text": json.dumps(collection.get("summary", {}), ensure_ascii=False, allow_nan=False),
                          "issues_text": json.dumps(collection.get("issues", []), ensure_ascii=False, allow_nan=False),
                          "sensitivity": str(collection.get("sensitivity", ""))}

    primitive_stats = []
    for source in records("primitive_stats"):
        row = {"status": "INCOMPLETE", "source_artifact_id": source.get("source_artifact_id"), "problems": []}
        try:
            aid = source.get("source_artifact_id")
            if not isinstance(aid, str) or aid not in by_id or by_id[aid]["status"] != "VERIFIED":
                raise ValueError("PrimitiveStats source is missing or not hash-verified")
            raw_artifact = by_id[aid]
            if raw_artifact.get("kind") != "primitive_stats_csv":
                raise ValueError("PrimitiveStats source artifact kind must be primitive_stats_csv")
            summary_path = source.get("summary_path")
            table_path = source.get("table_path")
            if not text_present(summary_path) or not text_present(table_path):
                raise ValueError("PrimitiveStats summary and table paths are required")
            normalized = lambda p: str(p).replace("\\", "/")
            summary_matches = [a for a in artifacts if normalized(a.get("path")) == normalized(summary_path)]
            table_matches = [a for a in artifacts if normalized(a.get("path")) == normalized(table_path)]
            if len(summary_matches) != 1 or len(table_matches) != 1:
                raise ValueError("Derived PrimitiveStats paths must identify unique declared artifacts")
            summary_artifact, table_artifact = summary_matches[0], table_matches[0]
            if any(a["status"] != "VERIFIED" or a.get("kind") != "primitive_stats_derived" for a in (summary_artifact, table_artifact)):
                raise ValueError("Derived PrimitiveStats artifacts must have verified hashes and primitive_stats_derived kind")
            if summary_artifact.get("bytes", 0) > 32 * 1024 * 1024:
                raise ValueError("PrimitiveStats summary exceeds the 32 MiB review bound")
            resolved = contained_artifact_path(manifest_path.parent, summary_artifact["path"])
            raw = resolved.read_bytes()
            if hashlib.sha256(raw).hexdigest() != summary_artifact["actual_sha256"]:
                issue("FAIL", "PrimitiveStats summary changed after initial verification")
                raise ValueError("PrimitiveStats summary changed after verification")
            parsed = json.loads(raw.decode("utf-8-sig"))
            if not isinstance(parsed, dict) or parsed.get("source_sha256") != raw_artifact["actual_sha256"]:
                issue("FAIL", "PrimitiveStats derived summary does not match the source CSV SHA256")
                raise ValueError("PrimitiveStats summary source SHA256 mismatch")
            count = parsed.get("parsed_rows")
            if isinstance(count, bool) or not isinstance(count, int) or count < 0:
                raise ValueError("PrimitiveStats parsed_rows must be a nonnegative integer")
            if parsed.get("parse_problems"):
                raise ValueError("PrimitiveStats parser reports unresolved row problems")
            if not text_present(source.get("size_unit")):
                raise ValueError("PrimitiveStats size unit and its qualification must be recorded")
            top = {}
            for key in ("top_by_size", "top_by_count", "top_by_sum_tris"):
                values = parsed.get(key)
                if not isinstance(values, list) or any(not isinstance(v, dict) for v in values):
                    raise ValueError(f"PrimitiveStats {key} must be an array of rows")
                top[key] = []
                for item in values[:20]:
                    clean = {}
                    for name in ("Object", "Actor(s)", "Type"):
                        if not isinstance(item.get(name), str):raise ValueError(f"PrimitiveStats row missing {name}")
                        clean[name] = item[name]
                    for name in ("Count", "Tris", "Sum Tris", "Size"):
                        value = item.get(name)
                        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                            raise ValueError(f"PrimitiveStats row invalid {name}")
                        clean[name] = value
                    top[key].append(clean)
            row.update(status="VERIFIED", parsed_rows=count, size_unit=source["size_unit"],
                       source_sha256=raw_artifact["actual_sha256"], run_association=raw_artifact.get("run_association"),
                       summary_artifact_id=summary_artifact["id"], table_artifact_id=table_artifact["id"],
                       reported_totals_text=json.dumps(parsed.get("reported_totals", []), ensure_ascii=False, allow_nan=False), **top)
        except (OSError, UnicodeError, ValueError, TypeError) as exc:
            row["problems"].append(str(exc));issue("INCOMPLETE", f"PrimitiveStats summary: {exc}")
        primitive_stats.append(row)

    conclusions = document.get("conclusions", [])
    if not isinstance(conclusions, list) or any(not isinstance(c, str) for c in conclusions):
        issue("INCOMPLETE", "conclusions must be an array of strings")
        conclusions = []
    statuses = [item["status"] for item in issues + checks]
    status = "FAIL" if "FAIL" in statuses else "INCOMPLETE" if "INCOMPLETE" in statuses else "PASS"
    return {
        "schema_version": 1, "tool_version": TOOL_VERSION,
        "audited_utc": datetime.now(timezone.utc).isoformat(),
        "manifest_path": str(manifest_path), "manifest_sha256": manifest_hash,
        "status": status, "run": run, "issues": issues, "artifacts": artifacts,
        "baseline_run_id": document.get("baseline_run_id"),
        "checks": checks, "metrics": metrics, "conclusions": conclusions,
        "collection": collection, "primitive_stats": primitive_stats,
        "limitations": [
            "PASS means the required human-attested checks have preserved, kind-matched and explicitly run-associated evidence; this tool does not independently validate native result contents, gameplay, budget compliance or reopen actions.",
            "Evidence contents are not parsed to infer budget compliance. A reviewer must record the measured limit and result correctly.",
            "No totals or conversions are computed across memory units, bytes, snapshot inclusive estimates or timings.",
            "Only bundle-relative, contained regular files are read; external paths, UNC/device paths, symlinks and junctions are refused. Preserve the bundle and report together for portable links.",
        ],
    }


def render_html(audit: dict, output_dir: Path) -> str:
    def esc(value):
        return html.escape(str(value), quote=True)

    def table(title, headings, rows):
        return (f'<section aria-label="{esc(title)}"><h2>{esc(title)}</h2><div class="scroll">'
                '<table><thead><tr>' + ''.join(f'<th scope="col">{esc(h)}</th>' for h in headings) +
                '</tr></thead><tbody>' + ''.join(rows) + '</tbody></table></div></section>')

    def tr(status, cells):
        return f'<tr data-status="{esc(status)}">' + ''.join(f'<td>{c}</td>' for c in cells) + '</tr>'

    def badge(status):
        return f'<strong class="badge {esc(status.lower())}">{esc(status)}</strong>'

    def evidence_links(ids):
        if not isinstance(ids, list):
            return esc(ids)
        return ', '.join(f'<a href="#artifact-{quote(str(i), safe="")}">{esc(i)}</a>' for i in ids)

    artifact_rows = []
    for row in audit["artifacts"]:
        path = row.get("resolved_path")
        link = esc(row.get("path", ""))
        if path:
            try:
                href = './' + quote(os.path.relpath(path, output_dir).replace(os.sep, '/'), safe='/.')
            except ValueError:
                href = Path(path).as_uri()
            link = f'<a href="{esc(href)}">{link}</a>'
        details = '<br>'.join(esc(p) for p in row["problems"])
        details += '<br>Run association: <strong>' + esc(row.get("run_association", "missing")) + '</strong>'
        if row.get("capture_time_status"):
            details += '<br>' + esc(row["capture_time_status"])
        if row["external"]:
            details += '<br><strong>External file — not portable</strong>'
        cells = [f'<span id="artifact-{quote(row["id"], safe="")}">{esc(row["id"])}</span><br>{esc(row.get("kind", ""))}',
                 badge(row["status"]), link, esc(row.get("scope", "")),
                 esc(row.get("capture_utc", "")),
                 f'{esc(row.get("bytes", "unknown"))} bytes<br><code>{esc(row.get("actual_sha256", "unavailable"))}</code>',
                 esc(row.get("reopen_status", "unknown")) + '<br>' + evidence_links(row.get("reopen_evidence", [])), details]
        artifact_rows.append(tr(row["status"], cells))
    check_rows = [tr(r["status"], [esc(r["id"]) + '<br>' + esc(r.get("label", "")), badge(r["status"]),
                  esc(r["recorded_status"]), evidence_links(r.get("evidence_ids", [])),
                  esc(r.get("notes", "")) + '<br>' + '<br>'.join(esc(x) for x in r["problems"])]) for r in audit["checks"]]
    metric_rows = [tr(r["status"], [esc(r.get("name", "")), esc(r.get("value", "")), esc(r.get("unit", "")),
                   esc(r.get("scope", "")), evidence_links([r.get("source_artifact_id", "")]),
                   badge(r["status"]) + '<br>' + '<br>'.join(esc(x) for x in r["problems"])]) for r in audit["metrics"]]
    issues = ''.join(f'<li>{badge(i["status"])} {esc(i["message"])}</li>' for i in audit["issues"]) or '<li>No structural or integrity issues detected.</li>'
    metadata = ''.join(f'<dt>{esc(k)}</dt><dd>{esc(v)}</dd>' for k, v in audit["run"].items())
    tables = table("Required and additional checks", ["Check", "Audited status", "Recorded status", "Evidence", "Notes / gaps"], check_rows)
    tables += table("Metrics — no cross-unit aggregation", ["Metric", "Value", "Unit", "Scope", "Source", "Status"], metric_rows)
    tables += table("Preserved evidence", ["ID / kind", "Status", "File", "Scope", "Capture UTC", "Size / computed SHA256", "Reopen claim / receipt", "Gaps"], artifact_rows)
    if audit.get("collection"):
        c = audit["collection"]
        tables += ('<section><h2>Collection coverage — collector reported</h2><p>' + esc(c["status"]) +
                   '; this status is separate from measurement readiness.</p><pre>' + esc(c["summary_text"]) +
                   '</pre><p>' + esc(c["sensitivity"]) + '</p><pre>' + esc(c["issues_text"]) + '</pre></section>')
    for p in audit.get("primitive_stats", []):
        tables += '<section><h2>PrimitiveStats — editor mesh census</h2><p>' + badge(p["status"]) + ' ' + evidence_links([p.get("source_artifact_id", "")]) + '</p>'
        if p["status"] != "VERIFIED":
            tables += '<ul>' + ''.join('<li>'+esc(x)+'</li>' for x in p["problems"]) + '</ul></section>'
            continue
        tables += ('<p>' + esc(p["parsed_rows"]) + ' parsed rows. Size unit: ' + esc(p["size_unit"]) +
                   '. Run association: <strong>' + esc(p["run_association"]) + '</strong>.</p>' +
                   '<p>Editor estimates and counts only; these are not publish memory, client RAM, cooked bytes or proved savings. '
                   'Values below come from the hash-verified derived JSON and are bound to the source CSV hash. Footer values stay separate.</p>' +
                   '<p>Derived files: ' + evidence_links([p["summary_artifact_id"], p["table_artifact_id"]]) +
                   '</p><details><summary>Exporter-reported footer totals</summary><pre>' + esc(p["reported_totals_text"]) + '</pre></details></section>')
        for key,title in (("top_by_size", "PrimitiveStats: top mesh sizes"), ("top_by_count", "PrimitiveStats: top instance counts"), ("top_by_sum_tris", "PrimitiveStats: top summed triangles")):
            tables += table(title, ["Object", "Actor(s)", "Type", "Count", "Triangles", "Sum triangles", "Size (recorded editor unit)"],
                            [tr("VERIFIED", [esc(r[k]) for k in ("Object", "Actor(s)", "Type", "Count", "Tris", "Sum Tris", "Size")]) for r in p[key]])
    return '''<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Island performance evidence audit</title><style>
:root{font:16px system-ui,sans-serif;color:#182638;background:#f1f5f9}body{margin:0}main{max-width:1500px;margin:auto;padding:24px}h1{font-size:2rem;margin-bottom:8px}h2{margin-top:0}section,.card{background:white;border:1px solid #cbd5e1;border-radius:10px;padding:20px;margin:18px 0}.lead{max-width:90ch}.badge{display:inline-block;padding:4px 7px;border-radius:4px;font-size:.85rem;white-space:nowrap}.pass,.verified{color:#075632;background:#dcfce7}.fail{color:#991b1b;background:#fee2e2}.incomplete{color:#854d0e;background:#fef3c7}.scroll{overflow-x:auto}table{width:100%;border-collapse:collapse}td,th{padding:10px;text-align:left;vertical-align:top;border-bottom:1px solid #dbe3ee}th{background:#edf2f7}code{overflow-wrap:anywhere;font-size:.8rem}a{color:#0756a3}a:focus,input:focus,select:focus{outline:3px solid #f59e0b;outline-offset:3px}dl{display:grid;grid-template-columns:minmax(140px,200px) 1fr;gap:8px}dt{font-weight:bold}dd{margin:0;overflow-wrap:anywhere}.controls{display:flex;gap:20px;flex-wrap:wrap}input,select{font:inherit;padding:8px;max-width:100%}label{display:block}.muted{color:#475569}li{margin:8px 0}svg{width:100%;height:auto;max-width:1050px}tr[hidden]{display:none}@media print{.controls{display:none}body{background:white}main{padding:0}section,.card{break-inside:avoid;border:0;padding:0}.scroll{overflow:visible}table{font-size:10px}a{color:inherit}tr[hidden]{display:table-row}}
section{min-width:0}pre{white-space:pre-wrap;overflow-wrap:anywhere}p,li{overflow-wrap:anywhere}
</style></head><body><main>''' + f'<h1>Island performance evidence audit</h1><p>{badge(audit["status"])} <strong>{esc(audit["run"].get("id", "Unidentified run"))}</strong></p>' + '''
<p class="lead">This report checks the integrity and completeness of recorded evidence. It does not run an editor, recompute publish memory, interpret private engine data, or independently prove gameplay. An incomplete or mismatched capture never becomes a passing check.</p>
<section aria-label="Repeatable workflow"><h2>Evidence workflow</h2><svg viewBox="0 0 1050 116" role="img" aria-labelledby="flow-title flow-desc"><title id="flow-title">Capture to readiness workflow</title><desc id="flow-desc">Pin version and scenario, capture current measurements, export and hash files, reopen supported captures, review required gates and gaps.</desc><defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto"><path d="M0 0 L7 3 L0 6" fill="#475569"/></marker></defs><g fill="#e8eff8" stroke="#64748b"><rect x="2" y="15" width="182" height="80" rx="8"/><rect x="216" y="15" width="182" height="80" rx="8"/><rect x="430" y="15" width="182" height="80" rx="8"/><rect x="644" y="15" width="182" height="80" rx="8"/><rect x="858" y="15" width="188" height="80" rx="8"/></g><g stroke="#475569" marker-end="url(#arrow)"><path d="M184 55 H211"/><path d="M398 55 H425"/><path d="M612 55 H639"/><path d="M826 55 H853"/></g><g font-family="system-ui,sans-serif" font-size="15" text-anchor="middle" fill="#182638"><text x="93" y="47">1. Pin run<tspan x="93" dy="23">version + scenario</tspan></text><text x="307" y="47">2. Capture<tspan x="307" dy="23">current measurements</tspan></text><text x="521" y="47">3. Preserve<tspan x="521" dy="23">exports + SHA256</tspan></text><text x="735" y="47">4. Reopen<tspan x="735" dy="23">supported captures</tspan></text><text x="952" y="47">5. Review<tspan x="952" dy="23">gates + explicit gaps</tspan></text></g></svg></section>
''' + f'<section><h2>Run provenance</h2><dl>{metadata}</dl><p class="muted">Manifest SHA256: <code>{esc(audit["manifest_sha256"])}</code><br>Audited: {esc(audit["audited_utc"])} · Tool {esc(audit["tool_version"])}</p></section>' + '''
<div class="card controls" role="search"><label>Search checks, metrics and evidence<br><input type="search" id="search" placeholder="Search name, scope, hash or notes"></label><label>Audited status<br><select id="status"><option value="">All statuses</option><option>PASS</option><option>VERIFIED</option><option>FAIL</option><option>INCOMPLETE</option></select></label><p id="matches" aria-live="polite"></p></div>
''' + tables + f'<section><h2>Integrity and metadata findings</h2><ul>{issues}</ul></section><section><h2>Recorded conclusions — reviewer authored</h2><ul>' + ''.join(f'<li>{esc(c)}</li>' for c in audit["conclusions"]) + '</ul></section><section><h2>Limits of this review</h2><ul>' + ''.join(f'<li>{esc(x)}</li>' for x in audit["limitations"]) + '''</ul></section>
<script>"use strict";const query=document.getElementById('search'),status=document.getElementById('status'),rows=Array.from(document.querySelectorAll('tbody tr'));function filter(){const q=query.value.toLocaleLowerCase(),s=status.value;let n=0;for(const row of rows){row.hidden=!(row.textContent.toLocaleLowerCase().includes(q)&&(!s||row.dataset.status===s));if(!row.hidden)n++;}document.getElementById('matches').textContent=n+' of '+rows.length+' rows shown';}query.addEventListener('input',filter);status.addEventListener('change',filter);filter();</script>
</main></body></html>'''


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", action="version", version=TOOL_VERSION)
    sub = parser.add_subparsers(dest="command", required=True)
    init = sub.add_parser("init", help="Create a new capture bundle with an incomplete manifest")
    init.add_argument("--output", required=True, type=Path)
    review = sub.add_parser("review", help="Hash listed artifacts and generate an offline HTML/JSON report")
    review.add_argument("manifest", type=Path)
    review.add_argument("--output", required=True, type=Path)
    args = parser.parse_args(argv)
    try:
        if args.command == "init":
            template = Path(__file__).resolve().parent.parent / "templates" / "run_manifest.template.json"
            content = template.read_text(encoding="utf-8")
            args.output.mkdir(parents=True, exist_ok=False)
            (args.output / "artifacts").mkdir()
            (args.output / "manifest.json").write_text(content, encoding="utf-8")
            print(json.dumps({"manifest": str((args.output / "manifest.json").resolve()), "status": "INCOMPLETE"}))
            return 0
        audit = audit_manifest(args.manifest)
        args.output.mkdir(parents=True, exist_ok=False)
        (args.output / "audit.json").write_text(json.dumps(audit, indent=2, ensure_ascii=False, allow_nan=False) + "\n", encoding="utf-8")
        (args.output / "report.html").write_text(render_html(audit, args.output.resolve()), encoding="utf-8")
        print(json.dumps({"status": audit["status"], "report": str((args.output / "report.html").resolve()),
                          "artifacts": len(audit["artifacts"]), "checks": len(audit["checks"])}))
        return {"PASS": 0, "FAIL": 1, "INCOMPLETE": 2}[audit["status"]]
    except (OSError, ValueError, TypeError) as exc:
        print(f"audit_capture_bundle: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
