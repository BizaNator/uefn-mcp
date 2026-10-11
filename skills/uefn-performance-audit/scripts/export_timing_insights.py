#!/usr/bin/env python3
"""Plan or run offline Timing Insights exports. Never controls a live editor.

Default: create a new output directory, response file and provenance manifest.
--execute additionally runs only the explicitly supplied UnrealInsights binary.
The supported input magic is the locally witnessed 2CRT trace format; other
versions are refused, not guessed. A magic check is not full trace validation.
"""

import argparse
import csv
import hashlib
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import time
from datetime import datetime, timezone


EXPORTS = {
    "threads.csv": "TimingInsights.ExportThreads",
    "timers.csv": "TimingInsights.ExportTimers",
    "events.csv": "TimingInsights.ExportTimingEvents",
    "statistics.csv": "TimingInsights.ExportTimerStatistics",
}
ERROR_PATTERN = re.compile(
    r"unknown\s+command|unrecognized\s+command|command\s+not\s+found|"
    r"\berror\s*:|\bfatal\s+error\b|failed\s+to\s+(?:open|load|analy[sz]e|export)|"
    r"(?:analysis|analy[sz]er)\b[^\r\n]{0,100}\b(?:failed|failure|error)\b",
    re.IGNORECASE,
)
OPTIONAL_PROFILER_PATTERN = re.compile(r"^LogWindows: Failed to load '(?:aqProf|VtuneApi|VtuneApi32e)\.dll' \(GetLastError=126\)$")
CSV_FIELDS = {
    "threads.csv": ({"Id", "Name", "Group"}, {"Id"}, set()),
    "timers.csv": ({"Id", "Type", "Name", "File", "Line"}, {"Id", "Line"}, set()),
    "events.csv": ({"ThreadId", "TimerId", "StartTime", "EndTime", "Depth"},
                   {"ThreadId", "TimerId", "Depth"}, {"StartTime", "EndTime"}),
    "statistics.csv": ({"Name", "Count", "Incl", "Excl"}, {"Count"}, {"Incl", "Excl"}),
}


def utc_now():
    return datetime.now(timezone.utc).isoformat()


def safe_text(value, label):
    if not value or any(ord(char) < 32 for char in value) or '"' in value:
        raise ValueError(f"{label} must be nonempty and contain no control characters or double quotes")
    return value


def safe_path(value, label):
    safe_text(value, label)
    path = Path(value).expanduser().resolve()
    safe_text(str(path), label)
    return path


def fingerprint(path):
    digest = hashlib.sha256()
    before = path.stat()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    after = path.stat()
    if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
        raise ValueError(f"File changed while hashing: {path}")
    return {"path": str(path), "bytes": after.st_size, "sha256": digest.hexdigest(),
            "mtime_ns": after.st_mtime_ns}


def inspect_csv(path):
    result = fingerprint(path)
    with path.open("r", encoding="utf-8-sig", newline="") as stream:
        reader = csv.reader(stream, strict=True)
        header = next(reader, [])
        required, integer_fields, float_fields = CSV_FIELDS[path.name]
        if not required.issubset(header) or len(set(header)) != len(header):
            raise ValueError(f"Unexpected CSV schema for {path.name}: {header}")
        rows = 0
        inconsistent = 0
        open_events = 0
        for row in reader:
            if not any(cell.strip() for cell in row):
                continue
            rows += 1
            inconsistent += len(row) != len(header)
            if len(row) == len(header):
                values = dict(zip(header, row))
                for field in integer_fields:
                    if int(values[field]) < 0:
                        raise ValueError(f"Negative {field} in {path.name}, row {rows}")
                for field in float_fields:
                    if path.name == "events.csv" and field == "EndTime" and values[field] in {"+inf", "inf"}:
                        open_events += 1
                        continue  # Native export represents an unclosed scope; preserve, never invent its duration.
                    if not math.isfinite(float(values[field])) or float(values[field]) < 0:
                        raise ValueError(f"Invalid {field} in {path.name}, row {rows}")
                if path.name == "events.csv" and float(values["EndTime"]) < float(values["StartTime"]):
                    raise ValueError(f"Event ends before start in row {rows}")
    result.update(header=header, row_count=rows, inconsistent_row_count=inconsistent)
    result["open_event_count"] = open_events
    result["valid"] = bool(header and any(cell.strip() for cell in header) and rows and not inconsistent)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("trace", help="Existing, completed .utrace with witnessed 2CRT magic")
    parser.add_argument("--insights", required=True, help="Explicit existing UnrealInsights executable")
    parser.add_argument("--output", required=True, help="NEW evidence directory; existing paths are refused")
    parser.add_argument("--execute", action="store_true", help="Execute the plan; otherwise do not launch anything")
    parser.add_argument("--timeout", type=float, default=60.0, help="Owned process timeout in seconds (default: 60)")
    parser.add_argument("--start-time", type=float, help="Event-only start time in trace seconds")
    parser.add_argument("--end-time", type=float, help="Event-only end time in trace seconds")
    parser.add_argument("--threads", help="Event-only thread filter; statistics remain unfiltered")
    parser.add_argument("--timers", help="Event-only timer filter; statistics remain unfiltered")
    args = parser.parse_args()
    try:
        trace = safe_path(args.trace, "trace")
        insights = safe_path(args.insights, "insights")
        output = safe_path(args.output, "output")
        if not trace.is_file() or trace.suffix.lower() != ".utrace":
            raise ValueError("Input must be an existing .utrace file, not a CSV or exported table")
        with trace.open("rb") as stream:
            magic = stream.read(4)
        if magic != b"2CRT":
            raise ValueError(f"Unsupported/unverified trace magic {magic.hex()}; expected witnessed 2CRT")
        if not insights.is_file():
            raise ValueError("--insights must name an existing executable")
        if output.exists():
            raise ValueError("--output already exists; use a new directory to preserve earlier evidence")
        if not math.isfinite(args.timeout) or args.timeout <= 0:
            raise ValueError("--timeout must be finite and positive")
        for label, value in (("start-time", args.start_time), ("end-time", args.end_time)):
            if value is not None and (not math.isfinite(value) or value < 0):
                raise ValueError(f"--{label} must be finite and nonnegative")
        if args.start_time is not None and args.end_time is not None and args.end_time <= args.start_time:
            raise ValueError("--end-time must exceed --start-time")
        event_options = []
        for name, value in (("threads", args.threads), ("timers", args.timers)):
            if value is not None:
                event_options.append(f'-{name}="{safe_text(value, name)}"')
        for name, value in (("startTime", args.start_time), ("endTime", args.end_time)):
            if value is not None:
                event_options.append(f"-{name}={value:.17g}")
        trace_before = fingerprint(trace)
        tool_before = fingerprint(insights)
        output.mkdir(parents=True, exist_ok=False)
    except (OSError, ValueError) as error:
        parser.error(str(error))

    rsp = output / "export.rsp"
    log = output / "insights.log"
    console = output / "process_output.log"
    commands = []
    for filename, command in EXPORTS.items():
        suffix = " " + " ".join(event_options) if filename == "events.csv" and event_options else ""
        commands.append(f'{command} "{(output / filename).as_posix()}"{suffix}')
    rsp.write_text("\n".join(commands) + "\n", encoding="utf-8")
    argv = [str(insights), f"-OpenTraceFile={trace}", "-NoUI", "-AutoQuit", "-Unattended",
            f"-ABSLOG={log}", f"-ExecOnAnalysisCompleteCmd=@={rsp}"]
    manifest = {
        "schema": 1, "created_utc": utc_now(), "status": "planned", "executed": False,
        "trace_before": trace_before, "tool_before": tool_before, "trace_magic": magic.hex(),
        "trace_format_validation": "2CRT header only; successful native analysis still required",
        "response_file": fingerprint(rsp), "argv": argv, "timeout_seconds": args.timeout,
        "exports": {name: {"scope": "filtered" if name == "events.csv" and event_options else "full"}
                    for name in EXPORTS},
        "event_filters": event_options, "statistics_filters": [], "errors": [], "warnings": [],
        "limits": ["No live-editor control; no missing instrumentation can be recovered",
                   "UEFN CSV-derived capture compatibility is unverified; CSV input is refused",
                   "Statistics timer and column filters are intentionally unsupported",
                   "Timing durations and row counts are not publish-memory measurements"],
    }

    def save_manifest():
        (output / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")

    save_manifest()
    if not args.execute:
        print(json.dumps({"status": "planned", "executed": False, "manifest": str(output / "manifest.json")}))
        return 0

    manifest.update(status="running", executed=True, started_utc=utc_now())
    save_manifest()
    process = None
    began = time.monotonic()
    try:
        with console.open("wb") as stream:
            process = subprocess.Popen(argv, cwd=output, shell=False, stdin=subprocess.DEVNULL,
                                       stdout=stream, stderr=subprocess.STDOUT,
                                       creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0)
            manifest["owned_pid"] = process.pid
            save_manifest()
            try:
                manifest["return_code"] = process.wait(timeout=args.timeout)
            except (subprocess.TimeoutExpired, KeyboardInterrupt) as error:
                process.kill()  # Only this exact subprocess; no names, taskkill or process-tree kill.
                manifest["return_code"] = process.wait(timeout=10)
                manifest["errors"].append("Owned process timed out" if isinstance(error, subprocess.TimeoutExpired)
                                          else "Interrupted; owned process killed")
        if manifest.get("return_code") != 0:
            manifest["errors"].append(f"Native process exit code: {manifest.get('return_code')}")
    except (OSError, subprocess.SubprocessError) as error:
        manifest["errors"].append(f"Execution failure: {error}")
    finally:
        if process is not None and process.poll() is None:
            process.kill()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                manifest["errors"].append("Owned process did not report exit after kill")
        manifest.update(finished_utc=utc_now(), elapsed_seconds=time.monotonic() - began)

    try:
        manifest["trace_after"] = fingerprint(trace)
        if manifest["trace_after"]["sha256"] != trace_before["sha256"]:
            manifest["errors"].append("Input trace changed during export")
    except (OSError, ValueError) as error:
        manifest["errors"].append(f"Trace verification failed: {error}")
    for filename in EXPORTS:
        try:
            inspected = inspect_csv(output / filename)
            manifest["exports"][filename].update(inspected)
            if inspected["open_event_count"]:
                manifest["warnings"].append({"export": filename, "open_event_count": inspected["open_event_count"],
                    "meaning": "Unclosed native scopes retained as +inf; exclude from completed-duration comparisons"})
            if not inspected["valid"]:
                manifest["errors"].append(f"Empty/malformed CSV: {filename}; rows={inspected['row_count']}, "
                                          f"inconsistent={inspected['inconsistent_row_count']}")
        except (OSError, UnicodeError, csv.Error, ValueError) as error:
            manifest["errors"].append(f"Export verification failed: {error}")
    manifest["logs"] = []
    for path in (log, console):
        if not path.is_file():
            manifest["errors"].append(f"Expected log absent: {path.name}")
            continue
        try:
            entry = fingerprint(path)
            raw = path.read_bytes()
            encoding = "utf-16" if raw.startswith((b"\xff\xfe", b"\xfe\xff")) else "utf-8-sig"
            lines = raw.decode(encoding, errors="replace").splitlines()
            warning_lines = [line[:1500] for line in lines
                             if OPTIONAL_PROFILER_PATTERN.search(line) or "Warning:" in line]
            matches = [line[:1500] for line in lines
                       if ERROR_PATTERN.search(line) and not OPTIONAL_PROFILER_PATTERN.search(line)]
            entry["warning_lines"] = warning_lines[:100]
            if warning_lines:
                manifest["warnings"].append({"log": path.name, "count": len(warning_lines), "lines": warning_lines[:100]})
            entry["error_line_count"] = len(matches)
            entry["error_lines"] = matches[:100]
            manifest["logs"].append(entry)
            if matches:
                manifest["errors"].append(f"Error indications in {path.name}: {len(matches)}")
        except (OSError, ValueError) as error:
            manifest["errors"].append(f"Log verification failed: {path.name}: {error}")
    manifest["status"] = "failed" if manifest["errors"] else ("succeeded_with_warnings" if manifest["warnings"] else "succeeded")
    save_manifest()
    print(json.dumps({"status": manifest["status"], "manifest": str(output / "manifest.json"),
                      "errors": manifest["errors"]}))
    return 1 if manifest["errors"] else 0


if __name__ == "__main__":
    sys.exit(main())
