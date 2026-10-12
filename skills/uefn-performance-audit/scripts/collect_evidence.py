#!/usr/bin/env python3
"""Preserve approved named evidence trees offline. No editor/process/network control.

Every discovered file has a receipt; selected stable regular files are copied.
Caps, locked/changing files and incomplete traversal are reported, never hidden.
Collected files are sensitive and UNVERIFIED against a run unless the operator
pins exact source paths. A source mtime never establishes its module or run.
"""
from __future__ import annotations
import argparse
from collections import Counter, deque
import csv
from datetime import datetime, timezone
import fnmatch
import hashlib
import json
import math
import os
from pathlib import Path
import re
import stat
import sys
import uuid

from audit_capture_bundle import REQUIRED_RUN, sha256_file

VERSION = "1.0.0"
DEFAULT_LIMITS = dict(max_depth=16, max_scan_entries=100000, max_files=50000,
                      max_file_bytes=10 * 1024**3, max_total_bytes=10 * 1024**3)
PRIMITIVE_HEADER = ["Object", "Actor(s)", "Type", "Count", "HWInstances", "Inst Sections", "Tris", "Sum Tris",
                    "Size", "VC", "Inst VC", "Avg LM", "Avg OL", "Sum Avg", "Cost", "LM", "Res", "Min R", "Max R", "Avg R"]


def now():
    return datetime.now(timezone.utc).isoformat()


def expanded_path(value):
    if not isinstance(value, str) or not value.strip():
        raise ValueError("Source directory must be a nonempty path")
    def replace(match):
        name = next(group for group in match.groups() if group is not None)
        if name not in os.environ:
            raise ValueError(f"Required environment variable is absent: {name}")
        return os.environ[name]
    expanded = re.sub(r"\$\{([A-Za-z_][A-Za-z_0-9]*)\}|%([A-Za-z_][A-Za-z_0-9]*)%|\$([A-Za-z_][A-Za-z_0-9]*)", replace, value)
    path = Path(expanded).expanduser()
    if not path.is_absolute():
        raise ValueError(f"Source path must be absolute after environment expansion: {value}")
    if path == Path(path.anchor):
        raise ValueError("A drive or share root is not an approved named evidence tree")
    return path


def is_reparse(path):
    info = path.lstat()
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, "st_file_attributes", 0) & 0x400)


def check_named_root(path):
    for part in [path, *path.parents]:
        if part.exists() and is_reparse(part):
            raise ValueError(f"Source traverses a symlink/reparse point: {part}")
    resolved = path.resolve()
    if resolved == Path(resolved.anchor):
        raise ValueError("Source resolves to a drive or share root")
    return resolved


def fingerprint(info):
    return (info.st_size, info.st_mtime_ns, info.st_ino, info.st_dev)


def stable_copy(source, destination):
    """Two source hashes, target hash and before/after stats; no retry."""
    if is_reparse(source):
        raise OSError("Source changed to a symlink/reparse point")
    before = source.stat()
    if not stat.S_ISREG(before.st_mode):
        raise OSError("Source is not a regular file")
    first_hash = sha256_file(source)
    if fingerprint(before) != fingerprint(source.stat()):
        raise OSError("Source changed during initial hash")
    destination.parent.mkdir(parents=True, exist_ok=True)
    partial = destination.with_name(destination.name + ".partial")
    digest = hashlib.sha256()
    try:
        with source.open("rb") as input_file, partial.open("xb") as output_file:
            while chunk := input_file.read(1024 * 1024):
                output_file.write(chunk)
                digest.update(chunk)
        after = source.stat()
        second_hash = sha256_file(source)
        final_stat = source.stat()
        if (is_reparse(source) or fingerprint(before) != fingerprint(after) or
                fingerprint(before) != fingerprint(final_stat) or first_hash != second_hash or first_hash != digest.hexdigest()):
            raise OSError("Source changed during preservation")
        partial.rename(destination)
        return {"sha256": first_hash, "bytes": before.st_size,
                "source_mtime_utc": datetime.fromtimestamp(before.st_mtime, timezone.utc).isoformat(),
                "source_mtime_ns": before.st_mtime_ns}
    except BaseException:
        if partial.exists():
            partial.unlink()
        raise


def primitive_csv_values(line, delimiter):
    """Bound actor-list fields explicitly; restore the process-wide CSV setting."""
    previous = csv.field_size_limit()
    try:
        csv.field_size_limit(16 * 1024**2)
        return next(csv.reader([line], delimiter=delimiter))
    finally:
        csv.field_size_limit(previous)


def parse_primitive_stats(path, source_path, source_sha256, top_n=50):
    raw = path.read_bytes()
    encoding = "utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
    lines = raw.decode(encoding).splitlines()
    if not lines:
        raise ValueError("Empty PrimitiveStats export")
    delimiter = "\t" if "\t" in lines[0] else ","
    header = primitive_csv_values(lines[0], delimiter)
    header = [h.strip() for h in header]
    if header not in (PRIMITIVE_HEADER, PRIMITIVE_HEADER + [""]):
        raise ValueError("Unrecognized PrimitiveStats header; export retained without inferred columns")
    rows, problems, reported_totals = [], [], []
    for index, line in enumerate(lines[1:], 2):
        if not line.strip():
            continue
        values = primitive_csv_values(line, delimiter)
        # Unreal's Actor(s) parenthesized list is not always RFC4180 quoted.
        # Numeric/type suffix has fixed columns; preserve its actor list verbatim.
        if len(values) != len(header):
            first = line.split(delimiter, 1)
            values = [first[0], *first[1].rsplit(delimiter, len(header) - 2)] if len(first) == 2 else []
        if len(values) != len(header):
            problems.append({"line": index, "reason": "Column count mismatch"})
            continue
        row = {k: v.strip() for k, v in zip(header, values) if k}
        failed = False
        for key in PRIMITIVE_HEADER[3:]:
            try:
                # Unreal's summary footer uses space grouping (for example 21 078).
                number = float(re.sub(r"[\s\u00a0\u202f]", "", row[key]))
                if not math.isfinite(number):
                    raise ValueError("nonfinite")
                row[key] = int(number) if number.is_integer() else number
            except ValueError:
                failed = True
                problems.append({"line": index, "reason": f"Non-numeric {key}"})
                break
        if not failed:
            if not row["Object"] and not row["Actor(s)"] and not row["Type"]:
                reported_totals.append(row)
            else:
                rows.append(row)
    def ranked(key):
        return sorted(rows, key=lambda row: row[key], reverse=True)[:top_n]
    return {"schema_version": 1, "source_path": str(source_path), "source_sha256": source_sha256,
            "scope": "Editor primitive census; historical/current run association unverified unless separately pinned",
            "size_unit": "editor-KB (UE5.8 UPrimitiveStats API annotation; capture build confirmation pending)",
            "limitations": "Not publish memory units, not runtime resident bytes, and not cooked download. No cross-row size aggregation.",
            "parsed_rows": len(rows), "parse_problems": problems,
            "reported_totals": reported_totals,
            "top_by_size": ranked("Size"), "top_by_count": ranked("Count"), "top_by_sum_tris": ranked("Sum Tris"),
            "rows": rows}


def collect(config_path, output):
    config_path = Path(config_path).resolve()
    config = json.loads(config_path.read_text(encoding="utf-8-sig"))
    if config.get("schema_version") != 1:
        raise ValueError("collection schema_version must be 1")
    limits = {**DEFAULT_LIMITS, **config.get("limits", {})}
    if any(isinstance(v, bool) or not isinstance(v, int) or v < 0 for v in limits.values()):
        raise ValueError("All limits must be nonnegative integers")
    sources = config.get("sources", [])
    if not isinstance(sources, list) or not sources:
        raise ValueError("Configure at least one named source directory")
    output = Path(output).resolve()
    roots, source_ids = [], set()
    for source in sources:
        sid = source.get("id", "")
        if not re.fullmatch(r"[A-Za-z0-9_-]+", sid) or sid in source_ids:
            raise ValueError("Source IDs must be unique simple filename identifiers")
        source_ids.add(sid)
        expanded = expanded_path(source["directory"])
        if str(expanded).startswith(("\\\\", "//")) and config.get("allow_network_sources") is not True:
            raise ValueError("Network/UNC sources require explicit allow_network_sources=true")
        root = check_named_root(expanded)
        if output.is_relative_to(root) or root.is_relative_to(output):
            raise ValueError("Output and source directories must not overlap")
        for prior in roots:
            if root.is_relative_to(prior[1]) or prior[1].is_relative_to(root):
                raise ValueError("Source directories overlap; list each tree once")
        patterns = source.get("patterns", ["*"])
        if not isinstance(patterns, list) or not patterns or any(not isinstance(p, str) or '/' in p or '\\' in p for p in patterns):
            raise ValueError("patterns must contain filename-only globs")
        roots.append((source, root))
    classifications = {}
    for row in config.get("classified_files", []):
        source_path = check_named_root(expanded_path(row["source_path"]))
        if not any(source_path.is_relative_to(root) for _, root in roots):
            raise ValueError("Classified path is outside approved roots")
        if row.get("run_id") != config.get("run", {}).get("id"):
            raise ValueError("Classified source path run_id must match the configured run")
        classifications[str(source_path)] = row
    output.mkdir(parents=True, exist_ok=False)
    (output / "artifacts").mkdir()
    template = Path(__file__).resolve().parent.parent / "templates" / "run_manifest.template.json"
    manifest = json.loads(template.read_text(encoding="utf-8"))
    manifest["run"].update(config.get("run", {}))
    for key in REQUIRED_RUN:
        if not manifest["run"].get(key):
            manifest["run"][key] = "UNKNOWN"
    if manifest["run"]["id"] == "UNKNOWN":
        manifest["run"]["id"] = "collection-" + str(uuid.uuid4())
    # Collection time is not a source-capture or run timestamp.
    manifest["sensitivity"] = "LOCAL SENSITIVE: logs may contain tokens, account IDs and private paths. Review/redact before sharing; no automatic upload."
    manifest["conclusions"] = ["Automatically collected evidence only; readiness checks remain UNKNOWN. Source modification time does not establish run identity."]
    inventory, issues, primitives = [], [], []
    total_bytes = file_count = scan_count = 0
    scan_halted = False
    for source, root in roots:
        sid = source["id"]
        if not root.is_dir():
            issues.append({"source_id": sid, "reason": "Source directory missing", "required": source.get("required", True)})
            continue
        queue = deque([(root, 0)])
        while queue:
            directory, depth = queue.popleft()
            if scan_halted:
                issues.append({"source_id": sid, "path": str(directory), "reason": "Not enumerated after scan-entry cap"})
                continue
            try:
                with os.scandir(directory) as iterator:
                    for entry in iterator:
                        scan_count += 1
                        if scan_count > limits["max_scan_entries"]:
                            scan_halted = True
                            issues.append({"source_id": sid, "path": str(directory), "reason": "Scan-entry cap reached; remaining entries not enumerated"})
                            break
                        path = Path(entry.path)
                        row = {"source_id": sid, "source_path": str(path), "relative_path": str(path.relative_to(root)), "status": "skipped"}
                        try:
                            if is_reparse(path):
                                row["reason"] = "Symlink/reparse point excluded; target not followed"
                                inventory.append(row)
                                continue
                            if entry.is_dir(follow_symlinks=False):
                                if source.get("recursive", True) and depth < limits["max_depth"]:
                                    queue.append((path, depth + 1))
                                elif source.get("recursive", True):
                                    issues.append({"source_id": sid, "path": str(path), "reason": "Depth cap reached; subtree not enumerated"})
                                continue
                            if not entry.is_file(follow_symlinks=False):
                                row["reason"] = "Not a regular file"
                                inventory.append(row)
                                continue
                            info = path.stat()
                            row["bytes"] = info.st_size
                            row["source_mtime_utc"] = datetime.fromtimestamp(info.st_mtime, timezone.utc).isoformat()
                            if not any(fnmatch.fnmatchcase(path.name.lower(), pattern.lower()) for pattern in source.get("patterns", ["*"])):
                                row.update(status="excluded", reason="Outside configured filename patterns")
                                inventory.append(row)
                                continue
                            file_count += 1
                            if file_count > limits["max_files"]:
                                row["reason"] = "File-copy count cap reached"
                            elif info.st_size > limits["max_file_bytes"]:
                                row["reason"] = "Per-file byte cap exceeded"
                            elif total_bytes + info.st_size > limits["max_total_bytes"]:
                                row["reason"] = "Total copy byte cap exceeded"
                            else:
                                destination = output / "artifacts" / sid / path.relative_to(root)
                                row.update(stable_copy(path, destination))
                                total_bytes += row["bytes"]
                                row.update(status="copied", destination=str(destination.relative_to(output)))
                                aid = f"file-{len(manifest['artifacts']) + 1:06d}"
                                kind = "primitive_stats_csv" if "primitivestats" in [part.lower() for part in path.parts] and path.suffix.lower() == ".csv" else source.get("kind", "evidence")
                                classified = classifications.get(str(path.resolve())) if config.get("operator_pinned_run") is True else None
                                artifact = {"id": aid, "kind": kind, "path": row["destination"], "sha256": row["sha256"],
                                            "run_id": manifest["run"]["id"],
                                            "scope": classified.get("scope", "Operator-classified exact source") if classified else "Unverified run association; historical/current local evidence",
                                            "capture_utc": classified.get("capture_utc", "UNKNOWN") if classified else "UNKNOWN",
                                            "collected_utc": now(), "source_path": str(path), "source_mtime_utc": row["source_mtime_utc"],
                                            "run_association": "verified" if classified else "unverified", "reopen_status": "not_attempted", "reopen_evidence": []}
                                if classified:
                                    artifact["run_id"] = manifest["run"]["id"]
                                    for key in ("engine_build", "module_version", "source_revision"):
                                        artifact[key] = manifest["run"][key]
                                manifest["artifacts"].append(artifact)
                                row["artifact_id"] = aid
                                if kind == "primitive_stats_csv":
                                    try:
                                        if row["bytes"] > 256 * 1024**2:
                                            raise ValueError("PrimitiveStats exceeds 256 MiB parser budget; full raw file is preserved")
                                        parsed = parse_primitive_stats(destination, path, row["sha256"])
                                        summary_path = output / "derived" / (aid + "-primitive-summary.json")
                                        summary_path.parent.mkdir(exist_ok=True)
                                        summary_path.write_text(json.dumps(parsed, indent=2, ensure_ascii=False, allow_nan=False) + "\n", encoding="utf-8")
                                        table_path = summary_path.with_suffix(".csv")
                                        with table_path.open("w", encoding="utf-8", newline="") as stream:
                                            writer = csv.DictWriter(stream, fieldnames=PRIMITIVE_HEADER + ["source_path", "source_sha256", "size_unit"])
                                            writer.writeheader()
                                            for primitive in parsed["rows"]:
                                                writer.writerow({**primitive, "source_path": str(path), "source_sha256": row["sha256"], "size_unit": parsed["size_unit"]})
                                        for generated in (summary_path, table_path):
                                            manifest["artifacts"].append({"id": aid + "-derived-" + generated.suffix[1:],
                                                "kind": "primitive_stats_derived", "path": str(generated.relative_to(output)),
                                                "run_id": manifest["run"]["id"],
                                                "sha256": sha256_file(generated), "scope": "Derived editor census summary; inherits unverified source run association",
                                                "capture_utc": now(), "run_association": "unverified", "source_artifact_id": aid,
                                                "reopen_status": "not_applicable", "reopen_evidence": []})
                                        primitives.append({"source_artifact_id": aid, "source_path": str(path), "source_sha256": row["sha256"],
                                                           "summary_path": str(summary_path.relative_to(output)), "table_path": str(table_path.relative_to(output)),
                                                           "parsed_rows": parsed["parsed_rows"], "size_unit": parsed["size_unit"],
                                                           "top_by_size": parsed["top_by_size"][:20], "top_by_count": parsed["top_by_count"][:20], "top_by_sum_tris": parsed["top_by_sum_tris"][:20]})
                                        if parsed["parse_problems"]:
                                            issues.append({"source_id": sid, "path": str(path), "reason": "PrimitiveStats contains unparsed rows", "details": parsed["parse_problems"]})
                                    except (ValueError, UnicodeError, csv.Error) as exc:
                                        issues.append({"source_id": sid, "path": str(path), "reason": f"PrimitiveStats parser: {exc}"})
                        except OSError as exc:
                            row["reason"] = f"Locked, changed, inaccessible or failed preservation: {exc}"
                        inventory.append(row)
            except OSError as exc:
                issues.append({"source_id": sid, "path": str(directory), "reason": f"Directory enumeration failed: {exc}"})
    counts = Counter(row["status"] for row in inventory)
    incomplete = counts["skipped"] > 0 or any(issue.get("required", True) for issue in issues)
    receipt = {"schema_version": 1, "tool_version": VERSION, "collection_id": manifest["run"]["id"], "collected_utc": now(),
               "config_path": str(config_path), "config_sha256": sha256_file(config_path), "sensitivity": manifest["sensitivity"],
               "status": "INCOMPLETE" if incomplete else "COMPLETE", "limits": limits, "source_roots": [str(root) for _, root in roots],
               "summary": {"inventory_records": len(inventory), "scan_entries": scan_count, "copied_files": counts["copied"],
                           "skipped_files": counts["skipped"], "excluded_files": counts["excluded"], "copied_bytes": total_bytes,
                           "inventory_complete": not scan_halted and not any("enumerat" in issue["reason"] for issue in issues)},
               "issues": issues, "files": inventory, "primitive_stats": primitives}
    manifest["collection"] = {key: receipt[key] for key in ("status", "summary", "sensitivity", "issues")}
    manifest["primitive_stats"] = primitives
    (output / "collection_receipt.json").write_text(json.dumps(receipt, indent=2, ensure_ascii=False, allow_nan=False) + "\n", encoding="utf-8")
    (output / "collection_config.json").write_text(json.dumps(config, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    for name in ("collection_receipt.json", "collection_config.json"):
        manifest["artifacts"].append({"id": name.removesuffix(".json"), "kind": "collection_receipt",
            "run_id": manifest["run"]["id"],
            "path": name, "sha256": sha256_file(output / name), "scope": "Automatic collection provenance; not a native measurement",
            "capture_utc": receipt["collected_utc"], "run_association": "unverified", "reopen_status": "not_applicable", "reopen_evidence": []})
    (output / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False, allow_nan=False) + "\n", encoding="utf-8")
    return receipt


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", action="version", version=VERSION)
    parser.add_argument("--config", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args(argv)
    try:
        receipt = collect(args.config, args.output)
        print(json.dumps({"status": receipt["status"], "summary": receipt["summary"], "manifest": str((args.output / "manifest.json").resolve())}))
        return 0 if receipt["status"] == "COMPLETE" else 2
    except (OSError, ValueError, TypeError, KeyError) as exc:
        print(f"collect_evidence: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
