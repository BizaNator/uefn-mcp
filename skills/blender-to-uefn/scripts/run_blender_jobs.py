"""Run one isolated background Blender process per manifest entry. Uses host Python 3."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time


def read_jobs(path):
    rows = json.loads(path.read_text(encoding="utf-8"))
    if not isinstance(rows, list) or not rows:
        raise ValueError("manifest must be a non-empty JSON array")
    seen = set()
    for row in rows:
        if not isinstance(row, dict) or set(row) - {"id", "blend", "expect", "collection"}:
            raise ValueError("expected job fields: id, blend, expect, optional collection")
        name = row.get("id")
        if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,80}", name):
            raise ValueError(f"invalid job id {name!r}")
        if name.casefold() in seen:
            raise ValueError(f"duplicate job id {name!r}")
        seen.add(name.casefold())
        source = row.get("blend")
        if not isinstance(source, str):
            raise ValueError(f"{name}: blend path required")
        source = (path.parent / source).resolve(strict=True)
        if not source.is_file() or source.suffix.lower() != ".blend":
            raise ValueError(f"{name}: expected a .blend file")
        row["blend"] = str(source)
        outputs = row.get("expect")
        if not isinstance(outputs, list) or not outputs:
            raise ValueError(f"{name}: list at least one expected output")
        for output in outputs:
            if (not isinstance(output, str) or not output or Path(output).is_absolute()
                    or Path(output).anchor or ".." in Path(output).parts):
                raise ValueError(f"{name}: expected output must be relative to out/")
        if "collection" in row and not isinstance(row["collection"], str):
            raise ValueError(f"{name}: collection must be a name")
    return rows


def run_job(job, root, blender, worker, threads, strict):
    folder = root / ("job-" + job["id"])
    folder.mkdir()
    out = folder / "out"
    out.mkdir()
    tmp = folder / "tmp"
    tmp.mkdir()
    env = os.environ.copy()
    for key in list(env):
        if key.startswith("BLENDER_USER_"):
            del env[key]
    env.update(BLENDER_USER_RESOURCES=str(folder / "profile"),
               TMP=str(tmp), TEMP=str(tmp), TMPDIR=str(tmp))
    command = [blender, "-b", "--factory-startup", "--disable-autoexec",
               "-t", str(threads), job["blend"], "--python-exit-code", "17",
               "--python", str(worker), "--", "--out", str(out)]
    if "collection" in job:
        command.extend(["--collection", job["collection"]])
    if strict:
        command.append("--strict")
    entry = dict(job, command=command, started=time.time(), log=str(folder / "blender.log"))
    with open(entry["log"], "wb") as log:
        try:
            with subprocess.Popen(command, cwd=folder, env=env, stdout=log,
                                  stderr=subprocess.STDOUT) as child:
                entry["pid"] = child.pid
                entry["exit"] = child.wait()
        except OSError as exc:
            entry.update(exit=None, launch_error=str(exc))
    entry["ended"] = time.time()
    entry["missing_or_empty"] = [
        name for name in job["expect"]
        if not (out / name).is_file() or (out / name).stat().st_size == 0
    ]
    entry["ok"] = entry["exit"] == 0 and not entry["missing_or_empty"]
    return entry


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--run", required=True, type=Path, help="new directory, must not exist")
    parser.add_argument("--jobs", type=int, default=2, help="simultaneous Blender processes")
    parser.add_argument("--threads", type=int, default=1, help="Blender -t per process")
    parser.add_argument("--blender", default="blender")
    parser.add_argument("--worker", type=Path, help="custom Blender script accepting --out DIR")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:] if "bpy" in sys.modules else None)
    if args.jobs < 1 or not 1 <= args.threads <= 1024:
        parser.error("--jobs must be positive and --threads must be in 1..1024")
    try:
        jobs = read_jobs(args.manifest.resolve())
        blender = shutil.which(args.blender)
        if not blender:
            raise ValueError(f"Blender executable unavailable: {args.blender}")
        blender = str(Path(blender).resolve())
        worker = (args.worker or Path(__file__).with_name("export_uefn_fbx.py")).resolve(strict=True)
        if not worker.is_file():
            raise ValueError(f"worker is not a file: {worker}")
        root = args.run.resolve()
        root.mkdir(parents=True, exist_ok=False)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))

    def launch(job):
        return run_job(job, root, blender, worker, args.threads, args.worker is None)

    with ThreadPoolExecutor(max_workers=min(args.jobs, len(jobs))) as pool:
        results = list(pool.map(launch, jobs))
    report = root / "summary.json"
    report.write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8")
    passed = sum(row["ok"] for row in results)
    print(f"BLENDER_JOBS passed={passed} failed={len(jobs) - passed} report={report}")
    return int(passed != len(jobs))


if __name__ == "__main__":
    raise SystemExit(main())
