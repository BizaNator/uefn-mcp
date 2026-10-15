#!/usr/bin/env python3
"""HYDRA platform-digest publish and outbound refresh poll.

Regenerates nothing Epic has not already written. The installed editor's
Fortnite / Verse / UnrealEngine *.digest.verse files are the source. This
process uploads them to the digest manifest and can poll GET /digest/refresh
the same way compile_worker.py polls a broker: the machine opens every
connection. Nothing listens for an inbound job.

Commands:
  collect     print the local platform digests (no network)
  publish     upload and commit the manifest
  poll-once   claim one refresh job, publish, ack
  poll        stay up: poll the queue, and publish when the local release is newer

Env:
  DIGEST_PUBLISH_URL     default https://uefnmcp.com
  DIGEST_PUBLISH_TOKEN   Bearer value of the Worker secret DIGEST_PUBLISH_TOKEN
  UEFN_INSTALL_VERSION   optional Release-XX.YY-CL-N override
  EPIC_MANIFESTS_DIR     Epic launcher Manifests directory
  DIGEST_POLL_SEC        poll loop interval (default 30)
  DIGEST_PUBLISH_CHECK_SEC  how often poll also publishes a newer local release

Exit 2 when the token is missing. Exit 3 when the digest files are behind the
installed Fortnite/UEFN build (launch the editor so it rewrites them, then
retry). A failed publish does not delete the local files.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import local_digest_db as digest_db  # noqa: E402

PLATFORM_FILES = (
    "Fortnite.digest.verse",
    "Verse.digest.verse",
    "UnrealEngine.digest.verse",
)
DEFAULT_BASE = "https://uefnmcp.com"
DEFAULT_POLL = 30.0
DEFAULT_PUBLISH_CHECK = 6 * 60 * 60


class PublishError(Exception):
    def __init__(self, code: str, message: str, status: int = 1):
        super().__init__(message)
        self.code = code
        self.status = status


def release_from_label(label: str) -> str | None:
    import re
    m = re.search(r"Release-\d+\.\d+-CL-\d+", label or "")
    return m.group(0) if m else None


def parse_release(version: str) -> tuple[int, int, int]:
    import re
    m = re.fullmatch(r"Release-(\d+)\.(\d+)-CL-(\d+)", version or "")
    if not m:
        raise PublishError("bad_version", f"not a release version: {version}")
    return tuple(int(x) for x in m.groups())  # type: ignore[return-value]


def compare_release(a: str, b: str) -> int:
    pa, pb = parse_release(a), parse_release(b)
    return (pa > pb) - (pa < pb)


def file_sha256(path: Path) -> tuple[str, int]:
    h = hashlib.sha256()
    size = 0
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
            size += len(chunk)
    return h.hexdigest(), size


def read_install_version(manifests_dir: Path | None = None) -> str | None:
    override = (os.environ.get("UEFN_INSTALL_VERSION") or "").strip()
    if override:
        return release_from_label(override)
    if manifests_dir is None:
        raw = (os.environ.get("EPIC_MANIFESTS_DIR") or "").strip()
        if raw:
            manifests_dir = Path(raw)
        else:
            programdata = os.environ.get("PROGRAMDATA") or r"C:\ProgramData"
            manifests_dir = Path(programdata) / "Epic" / "EpicGamesLauncher" / "Data" / "Manifests"
    if not manifests_dir.is_dir():
        return None
    best: tuple[int, str] | None = None
    for item in manifests_dir.glob("*.item"):
        try:
            blob = item.read_bytes()
        except OSError:
            continue
        if not blob or not any(blob[:64]):
            continue
        try:
            doc = json.loads(blob.decode("utf-8", "replace"))
        except json.JSONDecodeError:
            continue
        if not isinstance(doc, dict):
            continue
        app = str(doc.get("AppName") or "")
        main = str(doc.get("MainGameAppName") or "")
        if "Fortnite" not in app and "Fortnite" not in main:
            continue
        ver = release_from_label(str(doc.get("AppVersionString") or ""))
        if not ver:
            continue
        rank = 0 if app == "Fortnite_Studio" else 1 if app == "Fortnite" else 2
        if best is None or rank < best[0] or (rank == best[0] and compare_release(ver, best[1]) > 0):
            best = (rank, ver)
    return best[1] if best else None


def collect_platform(digest_dir: str | None = None, manifests_dir: Path | None = None) -> dict:
    roots = [Path(digest_dir)] if digest_dir else digest_db.discover_roots()
    found = digest_db.discover_platform_digests(roots, cache_dir=None)
    files: dict[str, dict] = {}
    versions: list[str] = []
    missing: list[str] = []
    for stem, filename in (
        ("Fortnite", "Fortnite.digest.verse"),
        ("Verse", "Verse.digest.verse"),
        ("UnrealEngine", "UnrealEngine.digest.verse"),
    ):
        path = found.get(stem)
        if not path or not path.is_file():
            missing.append(filename)
            continue
        with open(path, "rb") as fh:
            head = fh.read(8192).decode("utf-8", "replace")
        label = digest_db.parse_build_label(head)
        ver = release_from_label(label)
        sha, size = file_sha256(path)
        files[filename] = {
            "path": str(path),
            "sha256": sha,
            "size": size,
            "build_label": label,
            "version": ver,
        }
        if ver:
            versions.append(ver)
    install = read_install_version(manifests_dir)
    if missing:
        return {
            "ok": False,
            "code": "missing_digest",
            "error": "missing " + ", ".join(missing),
            "files": files,
            "install_version": install,
        }
    unique = set(versions)
    if len(unique) != 1:
        return {
            "ok": False,
            "code": "version_mismatch",
            "error": f"platform digests disagree: {sorted(unique) or ['unparsed']}",
            "files": files,
            "install_version": install,
        }
    version = versions[0]
    behind = bool(install and compare_release(version, install) < 0)
    return {
        "ok": True,
        "version": version,
        "install_version": install,
        "behind_install": behind,
        "files": files,
    }


def token_from(value: str) -> str:
    token = (value or os.environ.get("DIGEST_PUBLISH_TOKEN") or "").strip()
    if not token:
        raise PublishError("no_token", "DIGEST_PUBLISH_TOKEN is empty — fail-closed", status=2)
    return token


def base_url(value: str) -> str:
    return (value or os.environ.get("DIGEST_PUBLISH_URL") or DEFAULT_BASE).rstrip("/")


def http(method: str, url: str, token: str, body: bytes | None = None, headers: dict | None = None, timeout: float = 120.0) -> tuple[int, bytes]:
    hdrs = {"Accept": "application/json", "Authorization": f"Bearer {token}"}
    if headers:
        hdrs.update(headers)
    req = urllib.request.Request(url, data=body, headers=hdrs, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read() if e.fp else b""


def _json_body(raw: bytes) -> dict:
    if not raw:
        return {}
    try:
        parsed = json.loads(raw.decode("utf-8"))
    except json.JSONDecodeError:
        return {"ok": False, "error": {"code": "bad_json", "message": raw[:300].decode("utf-8", "replace")}}
    return parsed if isinstance(parsed, dict) else {"ok": False, "error": {"message": "response was not an object"}}


def publish_collected(collected: dict, *, base: str, token: str, force: bool = False, allow_behind: bool = False) -> dict:
    if not collected.get("ok"):
        raise PublishError(collected.get("code") or "collect_failed", collected.get("error") or "collect failed")
    if collected.get("behind_install") and not allow_behind:
        raise PublishError(
            "digest_behind_install",
            f"digest {collected.get('version')} is behind installed {collected.get('install_version')}. "
            "Launch UEFN so it rewrites the amalgamated digests, then publish again.",
            status=3,
        )
    version = collected["version"]
    for name in PLATFORM_FILES:
        meta = collected["files"][name]
        path = Path(meta["path"])
        data = path.read_bytes()
        status, raw = http(
            "PUT",
            f"{base}/digest/objects/{version}/{name}",
            token,
            data,
            headers={"Content-Type": "application/octet-stream", "X-Digest-Sha256": meta["sha256"]},
        )
        if status >= 300:
            err = _json_body(raw)
            message = (err.get("error") or {}).get("message") if isinstance(err.get("error"), dict) else raw[:200].decode("utf-8", "replace")
            raise PublishError("upload_failed", f"PUT {name} -> {status}: {message}")
    payload = {"version": version}
    if force:
        payload["force"] = True
    status, raw = http(
        "POST",
        f"{base}/digest/publish",
        token,
        json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json"},
    )
    doc = _json_body(raw)
    if status >= 300 or doc.get("ok") is False:
        err = doc.get("error") if isinstance(doc.get("error"), dict) else {}
        raise PublishError(err.get("code") or "publish_failed", err.get("message") or f"publish -> {status}")
    doc["uploaded"] = list(PLATFORM_FILES)
    return doc


def publish_local(args: argparse.Namespace) -> dict:
    token = token_from(args.token)
    collected = collect_platform(args.digest_dir or None, Path(args.manifests_dir) if args.manifests_dir else None)
    if collected.get("behind_install") and args.wait_sec > 0 and not args.allow_behind:
        deadline = time.time() + args.wait_sec
        while collected.get("behind_install") and time.time() < deadline:
            time.sleep(min(5.0, max(0.2, deadline - time.time())))
            collected = collect_platform(args.digest_dir or None, Path(args.manifests_dir) if args.manifests_dir else None)
    return publish_collected(
        collected,
        base=base_url(args.base_url),
        token=token,
        force=args.force,
        allow_behind=args.allow_behind,
    )


def poll_once(args: argparse.Namespace) -> dict:
    token = token_from(args.token)
    base = base_url(args.base_url)
    status, raw = http("GET", f"{base}/digest/refresh", token, timeout=30.0)
    if status == 204 or not raw:
        return {"ok": True, "claimed": False}
    if status >= 300:
        err = _json_body(raw)
        message = (err.get("error") or {}).get("message") if isinstance(err.get("error"), dict) else f"GET /digest/refresh -> {status}"
        raise PublishError("poll_failed", message or f"GET /digest/refresh -> {status}")
    job = _json_body(raw)
    job_id = job.get("job_id")
    if not job_id:
        return {"ok": True, "claimed": False}
    try:
        result = publish_local(args)
        ack = {"ok": True, "version": result.get("version")}
        http(
            "POST",
            f"{base}/digest/refresh/{job_id}/result",
            token,
            json.dumps(ack).encode("utf-8"),
            headers={"Content-Type": "application/json"},
        )
        return {"ok": True, "claimed": True, "job_id": job_id, "version": result.get("version"), "publish": result}
    except PublishError as e:
        http(
            "POST",
            f"{base}/digest/refresh/{job_id}/result",
            token,
            json.dumps({"ok": False, "error": f"{e.code}: {e}"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
        )
        raise


def publish_if_newer(args: argparse.Namespace) -> dict | None:
    """Scheduled half of the poll loop. Skip when the manifest is already this release."""
    token = token_from(args.token)
    base = base_url(args.base_url)
    collected = collect_platform(args.digest_dir or None, Path(args.manifests_dir) if args.manifests_dir else None)
    if not collected.get("ok"):
        return collected
    status, raw = http("GET", f"{base}/digest/latest", token, timeout=30.0)
    if status == 404:
        return publish_collected(
            collected,
            base=base,
            token=token,
            force=args.force,
            allow_behind=args.allow_behind,
        )
    if status >= 300:
        return {"ok": False, "code": "manifest_unreachable", "error": f"GET /digest/latest -> {status}"}
    remote = _json_body(raw)
    remote_version = remote.get("version")
    if remote_version and compare_release(collected["version"], remote_version) <= 0:
        same = True
        remote_files = remote.get("files") or {}
        for name in PLATFORM_FILES:
            meta = remote_files.get(name) or {}
            if meta.get("sha256") != collected["files"][name]["sha256"]:
                same = False
                break
        if same or compare_release(collected["version"], remote_version) < 0:
            return {"ok": True, "skipped": True, "version": collected["version"], "remote": remote_version}
    return publish_collected(
        collected,
        base=base,
        token=token,
        force=args.force,
        allow_behind=args.allow_behind,
    )


def poll_forever(args: argparse.Namespace) -> int:
    poll = float(args.poll_sec)
    check = float(args.publish_check_sec)
    last = 0.0
    while True:
        try:
            report = poll_once(args)
            if report.get("claimed"):
                print(json.dumps(report), file=sys.stderr)
        except PublishError as e:
            print(f"digest publish: {e.code}: {e}", file=sys.stderr)
        except Exception as e:  # noqa: BLE001 — keep polling
            print(f"digest publish: {e}", file=sys.stderr)
        now = time.time()
        if now - last >= check:
            last = now
            try:
                report = publish_if_newer(args)
                if report and not report.get("skipped"):
                    print(json.dumps({"scheduled": True, **report}), file=sys.stderr)
            except PublishError as e:
                print(f"digest publish: {e.code}: {e}", file=sys.stderr)
            except Exception as e:  # noqa: BLE001
                print(f"digest publish: {e}", file=sys.stderr)
        time.sleep(poll)


def emit(payload: dict, status: int = 0) -> int:
    json.dump(payload, sys.stdout)
    sys.stdout.write("\n")
    return status


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Publish HYDRA platform digests and poll for refresh jobs")
    p.add_argument("--digest-dir", default=os.environ.get("UEFN_DIGEST_DIR", ""))
    p.add_argument("--manifests-dir", default="")
    p.add_argument("--base-url", default=os.environ.get("DIGEST_PUBLISH_URL", ""))
    p.add_argument("--token", default="")
    p.add_argument("--wait-sec", type=float, default=0)
    p.add_argument("--allow-behind", action="store_true")
    p.add_argument("--force", action="store_true")
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("collect")
    sub.add_parser("publish")
    sub.add_parser("poll-once")
    poll = sub.add_parser("poll")
    poll.add_argument("--poll-sec", type=float, default=float(os.environ.get("DIGEST_POLL_SEC") or DEFAULT_POLL))
    poll.add_argument("--publish-check-sec", type=float, default=float(os.environ.get("DIGEST_PUBLISH_CHECK_SEC") or DEFAULT_PUBLISH_CHECK))
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        if args.cmd == "collect":
            return emit(collect_platform(args.digest_dir or None, Path(args.manifests_dir) if args.manifests_dir else None))
        if args.cmd == "publish":
            return emit(publish_local(args))
        if args.cmd == "poll-once":
            return emit(poll_once(args))
        if args.cmd == "poll":
            return poll_forever(args)
    except PublishError as e:
        return emit({"ok": False, "code": e.code, "error": str(e)}, e.status)
    return emit({"ok": False, "error": f"unknown cmd {args.cmd}"}, 1)


if __name__ == "__main__":
    raise SystemExit(main())
