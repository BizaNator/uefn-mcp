#!/usr/bin/env python3
"""Client compile worker — outbound-only (VISL-85 / VISL-6).

This is the Windows compile farm. It polls a broker OVER THE NETWORK
(the build machine initiates every connection; nothing connects INTO the box)
and runs compile_project locally via uefn-mcp / the editor's :1962.

It is NOT a hosted tool pack. The broker (and Vectorize / vi-site-worker)
live in BiloxiStudios/VerseIsland. This file is the canonical client
worker; do not re-implement it as a Cloudflare Worker.

Env:
  BROKER_URL      e.g. http://broker.example.lan:8092   (required)
  BROKER_SECRET   X-Broker-Key                  (required; fail-closed)
  GATE_DIR        scratch .verse drop for incoming jobs
  MCP_ROOT        uefn-mcp checkout (for scripts/compile-once.mjs)
  POLL_SEC        default 2
  DIGEST_DIR_WIN  if set, POST local *.digest.verse to broker /digests on start
"""

from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

DEFAULT_POLL = 2.0
MAX_DIGEST_BYTES = 8 * 1024 * 1024


def broker_url() -> str:
    return (os.environ.get("BROKER_URL") or "").rstrip("/")


def broker_secret() -> str:
    return os.environ.get("BROKER_SECRET") or ""


def auth_headers() -> dict[str, str]:
    secret = broker_secret()
    if not secret:
        raise SystemExit("BROKER_SECRET is empty — fail-closed (VISL-85)")
    return {"X-Broker-Key": secret, "Accept": "application/json"}


def http(method: str, path: str, body: dict | None = None, timeout: float = 30.0) -> tuple[int, bytes]:
    url = f"{broker_url()}{path}"
    data = None
    headers = auth_headers()
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read() if e.fp else b""


def poll_work() -> dict | None:
    """GET /work → job dict, or None on 204 / empty."""
    status, raw = http("GET", "/work", timeout=15.0)
    if status == 204 or not raw:
        return None
    if status != 200:
        print(f"worker: GET /work -> {status} {raw[:200]!r}", file=sys.stderr)
        return None
    job = json.loads(raw.decode("utf-8"))
    if not job.get("job_id"):
        return None
    return job


def post_result(job_id: str, payload: dict) -> None:
    status, raw = http("POST", f"/work/{job_id}/result", payload, timeout=30.0)
    if status >= 300:
        print(f"worker: POST result {job_id} -> {status} {raw[:200]!r}", file=sys.stderr)


def write_gate(verse_code: str, gate_dir: Path, name: str = "_gate.verse") -> Path:
    gate_dir.mkdir(parents=True, exist_ok=True)
    dest = gate_dir / name
    dest.write_text(verse_code, encoding="utf-8")
    return dest


def run_local_compile(mcp_root: Path, timeout_sec: int) -> dict:
    """Invoke the local compile-once helper. Never SSH."""
    script = mcp_root / "scripts" / "compile-once.mjs"
    if not script.is_file():
        return {"ok": False, "error": f"missing {script}"}
    import subprocess
    node = os.environ.get("NODE_BIN") or "node"
    try:
        r = subprocess.run(
            [node, str(script), "--timeout", str(timeout_sec)],
            cwd=str(mcp_root),
            capture_output=True,
            text=True,
            timeout=timeout_sec + 30,
        )
    except subprocess.TimeoutExpired:
        return {"ok": False, "error": f"compile-once timed out after {timeout_sec}s"}
    out = (r.stdout or "").strip()
    if not out:
        return {"ok": False, "error": (r.stderr or "compile-once produced no JSON").strip()}
    try:
        return json.loads(out.splitlines()[-1])
    except json.JSONDecodeError:
        return {"ok": False, "error": f"non-JSON compile-once output: {out[:400]}"}


def discover_upload_digests(digest_dir: Path) -> list[tuple[str, str]]:
    """(name, text) for Fortnite/Verse/UnrealEngine.digest.verse. Skip *Internal."""
    out: list[tuple[str, str]] = []
    if not digest_dir.exists():
        return out
    for dirpath, _dirnames, filenames in os.walk(digest_dir):
        for fn in filenames:
            if not fn.endswith(".digest.verse"):
                continue
            if "Internal" in fn:
                continue
            if "-Published-Assets" in dirpath:
                continue
            p = Path(dirpath) / fn
            if p.stat().st_size > MAX_DIGEST_BYTES:
                continue
            stem = fn.replace(".digest.verse", "")
            if stem not in ("Fortnite", "Verse", "UnrealEngine"):
                continue
            out.append((stem, p.read_text(encoding="utf-8", errors="replace")))
    return out


def upload_digests(digest_dir: Path) -> dict:
    """VISL-6: outbound POST /digests. No-op when DIGEST_DIR_WIN unset."""
    files = discover_upload_digests(digest_dir)
    if not files:
        return {"ok": True, "uploaded": 0, "reason": "no platform digests found"}
    body = {"digests": {name: text for name, text in files}}
    status, raw = http("POST", "/digests", body, timeout=60.0)
    if status == 404:
        return {"ok": True, "uploaded": 0, "reason": "broker has no /digests (older broker)"}
    if status >= 300:
        return {"ok": False, "status": status, "error": raw[:300].decode("utf-8", "replace")}
    return {"ok": True, "uploaded": len(files), "names": [n for n, _ in files]}


def handle_job(job: dict, gate_dir: Path, mcp_root: Path) -> dict:
    verse = job.get("verse_code") or ""
    timeout = int(job.get("timeout") or 180)
    dest = write_gate(verse, gate_dir)
    try:
        return run_local_compile(mcp_root, timeout)
    finally:
        try:
            dest.unlink()
        except OSError:
            pass


def loop_once(*, gate_dir: Path, mcp_root: Path) -> bool:
    """Poll once. Returns True if a job was handled."""
    job = poll_work()
    if not job:
        return False
    job_id = job["job_id"]
    print(f"worker: claimed {job_id}", file=sys.stderr)
    try:
        result = handle_job(job, gate_dir, mcp_root)
        if result.get("error") and not result.get("numErrors") and result.get("ok") is False:
            post_result(job_id, {"error": result.get("error"), "result": result})
        else:
            post_result(job_id, {"result": result})
    except Exception as e:  # noqa: BLE001 — worker must always ACK
        post_result(job_id, {"error": str(e)})
    return True


def main() -> int:
    if not broker_url():
        print("BROKER_URL is required (outbound poll target)", file=sys.stderr)
        return 2
    broker_secret()  # fail-closed
    gate_dir = Path(os.environ.get("GATE_DIR") or os.environ.get("UEFN_GATE_DIR") or r"C:\UEFN\gate")
    mcp_root = Path(os.environ.get("MCP_ROOT") or Path(__file__).resolve().parent.parent)
    poll = float(os.environ.get("POLL_SEC") or DEFAULT_POLL)
    digest_dir = os.environ.get("DIGEST_DIR_WIN")
    if digest_dir:
        report = upload_digests(Path(digest_dir))
        print(f"worker: digest upload {report}", file=sys.stderr)

    print(f"worker: polling {broker_url()}/work every {poll}s (outbound only)", file=sys.stderr)
    while True:
        try:
            loop_once(gate_dir=gate_dir, mcp_root=mcp_root)
        except Exception as e:  # noqa: BLE001
            print(f"worker: loop error {e}", file=sys.stderr)
        time.sleep(poll)


if __name__ == "__main__":
    if os.environ.get("WORKER_ONCE") == "1":
        # Test / one-shot: do not loop forever.
        if not broker_url():
            raise SystemExit(2)
        gate_dir = Path(os.environ.get("GATE_DIR") or ".")
        mcp_root = Path(os.environ.get("MCP_ROOT") or Path(__file__).resolve().parent.parent)
        handled = loop_once(gate_dir=gate_dir, mcp_root=mcp_root)
        raise SystemExit(0 if True else 1)
    raise SystemExit(main())
