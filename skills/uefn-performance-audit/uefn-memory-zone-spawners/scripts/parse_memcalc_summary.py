"""Parse the latest UEFN "Memory Calculation Results Summary" block from an editor log into JSON.

Project > Launch Memory Calculation writes the summary to the editor log
(%LOCALAPPDATA%/UnrealEditorFortnite/Saved/Logs/UnrealEditorFortnite.log) when the sampler finishes:
Result, Highest Memory Usage x / limit, location, the Top Resources by Size table, the breakdown by type
and the CSV paths under Saved/MemoryTestResults.

Usage:
    python parse_memcalc_summary.py LOGFILE [--after OFFSET] [--output OUT.json]

--after OFFSET skips the first OFFSET bytes (record the log size before you launch the calculation so an older
summary is never reported as the new one). Exit 0 = summary found, 1 = none found, 2 = bad input.
Python 3.10+ standard library only; read-only.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

LOG_PREFIX = re.compile(r"^\[(?P<ts>[^\]]*)\]\[[^\]]*\]MemoryTestResults: ?(?P<msg>.*)$")
SECTION = re.compile(r"^-{3,}\s+(?P<name>\S.*?)\s+-{3,}$")
DASHES = re.compile(r"^-+(?: -+)+$")
SUMMARY_NAME = "Memory Calculation Results Summary"


def _int(text: str) -> int | None:
    t = text.strip().replace(",", "")
    return int(t) if re.fullmatch(r"-?\d+", t) else None


def message_lines(text: str) -> list[tuple[str, str]]:
    """(timestamp, message) for every MemoryTestResults log line, in order. Other lines are dropped."""
    out = []
    for raw in text.splitlines():
        m = LOG_PREFIX.match(raw.rstrip("\r"))
        if m:
            out.append((m.group("ts"), m.group("msg").rstrip()))
    return out


def find_blocks(msgs: list[tuple[str, str]]) -> list[int]:
    """Indices of summary headers that open a block (followed by a Result: line within 3 lines)."""
    starts = []
    for i, (_, msg) in enumerate(msgs):
        sec = SECTION.match(msg.strip())
        if sec and sec.group("name") == SUMMARY_NAME:
            if any(m.strip().startswith("Result:") for _, m in msgs[i + 1:i + 4]):
                starts.append(i)
    return starts


def column_spans(dash_line: str) -> list[tuple[int, int]]:
    return [(m.start(), m.end()) for m in re.finditer(r"-+", dash_line)]


def split_row(line: str, spans: list[tuple[int, int]]) -> tuple[list[str], str]:
    """Fixed-width cells (columns are right-aligned and may contain spaces) plus whatever follows the last column."""
    cells = [line[a:b].strip() for a, b in spans]
    return cells, line[spans[-1][1]:].strip() if spans else line.strip()


def parse_links(rest: str) -> list[str]:
    return [p.strip() for p in re.split(r"(?=Browse to )", rest) if p.strip()]


def _table(msgs, i):
    """Header + dash line at msgs[i], msgs[i+1]; returns (header cells, rows, next index)."""
    header_line, dash_line = msgs[i][1], msgs[i + 1][1]
    spans = column_spans(dash_line)
    header, _ = split_row(header_line, spans)
    rows = []
    j = i + 2
    while j < len(msgs):
        line = msgs[j][1]
        if not line.strip() or SECTION.match(line.strip()):
            break
        cells, rest = split_row(line, spans)
        rows.append((cells, rest))
        j += 1
    return header, rows, j


def parse_block(msgs: list[tuple[str, str]], start: int) -> dict:
    out: dict = {
        "found": True,
        "timestamp": msgs[start][0],
        "result": None,
        "duration": None,
        "duration_s": None,
        "highest_memory_usage": None,
        "limit": None,
        "over_limit_by": None,
        "percent_of_limit": None,
        "highest_memory_location": None,
        "locations_sampled": None,
        "top_resources": [],
        "breakdown_by_type": [],
        "csv_files": [],
    }
    section = None
    i = start + 1
    while i < len(msgs):
        line = msgs[i][1].strip()
        sec = SECTION.match(line)
        if sec:
            if sec.group("name") == SUMMARY_NAME:
                break  # closing banner or the next block
            section = sec.group("name")
            i += 1
            continue
        if section is None:
            key, _, value = line.partition(":")
            value = value.strip()
            if key == "Result":
                out["result"] = value
            elif key == "Duration":
                out["duration"] = value
                m = re.fullmatch(r"(\d+)s", value)
                out["duration_s"] = int(m.group(1)) if m else None
            elif key == "Highest Memory Usage":
                used, _, limit = value.partition("/")
                out["highest_memory_usage"], out["limit"] = _int(used), _int(limit)
            elif key == "Highest Memory Location":
                loc = dict(re.findall(r"([XYZ])=(-?[\d,]+)", value))
                out["highest_memory_location"] = {k.lower(): _int(v) for k, v in loc.items()} or None
            elif key == "Number of Locations Sampled":
                out["locations_sampled"] = _int(value)
            i += 1
            continue
        if i + 1 < len(msgs) and DASHES.match(msgs[i + 1][1].strip()) and line:
            header, rows, i = _table(msgs, i)
            if section == "Top Resources by Size":
                for cells, rest in rows:
                    if len(cells) < 5:
                        continue
                    out["top_resources"].append({
                        "resource": cells[0], "type": cells[1], "actor_refs": _int(cells[2]),
                        "package_refs": _int(cells[3]), "size": _int(cells[4]), "links": parse_links(rest)})
            elif section == "Breakdown of Top Resources by Type":
                for cells, _ in rows:
                    if len(cells) >= 3:
                        out["breakdown_by_type"].append({"type": cells[0], "count": _int(cells[1]),
                                                         "size": _int(cells[2])})
            continue
        if line.lower().endswith(".csv"):
            out["csv_files"].append(line)
        i += 1
    if out["highest_memory_usage"] is not None and out["limit"]:
        out["over_limit_by"] = out["highest_memory_usage"] - out["limit"]
        out["percent_of_limit"] = round(100.0 * out["highest_memory_usage"] / out["limit"], 1)
    out["verse_packages"] = {r["resource"]: {"size": r["size"], "actor_refs": r["actor_refs"]}
                             for r in out["top_resources"]
                             if r["type"] == "Verse" and r["resource"] in ("Assets", "_Verse")}
    return out


def parse_text(text: str) -> dict:
    msgs = message_lines(text)
    starts = find_blocks(msgs)
    if not starts:
        return {"found": False, "blocks_found": 0}
    out = parse_block(msgs, starts[-1])
    out["blocks_found"] = len(starts)
    return out


def parse_file(path: str | Path, after: int = 0) -> dict:
    data = Path(path).read_bytes()
    if after < 0 or after > len(data):
        raise ValueError("--after %d is outside the file (%d bytes)" % (after, len(data)))
    out = parse_text(data[after:].decode("utf-8", errors="replace"))
    out["source"] = str(path)
    out["offset"] = after
    out["size_bytes"] = len(data)
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("logfile")
    ap.add_argument("--after", type=int, default=0, help="byte offset to start reading from")
    ap.add_argument("--output", help="write JSON here instead of stdout")
    args = ap.parse_args(argv)
    try:
        out = parse_file(args.logfile, args.after)
    except (OSError, ValueError) as exc:
        print(json.dumps({"found": False, "error": str(exc)}), file=sys.stderr)
        return 2
    text = json.dumps(out, indent=1)
    if args.output:
        Path(args.output).write_text(text + "\n", encoding="utf-8", newline="\n")
    else:
        print(text)
    return 0 if out.get("found") else 1


if __name__ == "__main__":
    sys.exit(main())
