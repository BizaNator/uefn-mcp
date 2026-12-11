"""Verify an Actions preview artifact before signing its installer as opaque bytes."""
import argparse
import base64
import hashlib
import json
import os
import re
import stat
import subprocess
import tempfile
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


REPOSITORY = "BizaNator/uefn-mcp"
REPOSITORY_ID = 1270711287
WORKFLOW_PATH = ".github/workflows/desktop.yml"
CONTRACT_PATH = "desktop/src-tauri/tauri.conf.json"
ARTIFACT_NAME = "uefnmcp-desktop-unsigned"
API = f"https://api.github.com/repos/{REPOSITORY}/"
BOOTSTRAP_PR = 310
# #310 predates the default-branch Desktop workflow. Both reviewed recipes use
# the same unsigned PR builder. Their protected-tag publishing jobs differ.
BOOTSTRAP_RECIPE_HASHES = {
    "b3a719ed10198c51c8ea045c562f52ed991959fccec7679484df6bc2adfa51f0",
    "a9ad252e81145adcd8ef0a08a1b2be6c50acd08eda595ebe78fb1f4a95ff7ab2",
}
MAX_ARCHIVE = 512 * 1024 * 1024
SHA = re.compile(r"[0-9a-f]{40}")
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
VERSION = re.compile(r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-(alpha|beta)\.([1-9][0-9]*))?")


class Refused(Exception):
    pass


def require(condition, reason):
    if not condition:
        raise Refused(reason)


def numeric(value):
    return type(value) is int and value > 0


def timestamp(value):
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def repository(obj):
    return obj.get("id") == REPOSITORY_ID and obj.get("full_name") == REPOSITORY


def verify_run(event, run, workflow, pr, default_branch):
    seen = event["workflow_run"]
    require(repository(event["repository"]) and repository(run["repository"]) and repository(run["head_repository"]),
            "Preview signing only accepts runs and heads in the canonical repository.")
    require(numeric(run["id"]) and numeric(run["run_attempt"]) and run["id"] == seen["id"]
            and run["run_attempt"] == seen["run_attempt"] and run["head_sha"] == seen["head_sha"],
            "The completion event does not identify the current run attempt.")
    require(run["event"] == "pull_request" and run["status"] == "completed" and run["conclusion"] == "success"
            and run["workflow_id"] == workflow["id"] and run["path"] == WORKFLOW_PATH and workflow["path"] == WORKFLOW_PATH,
            "The run did not successfully complete the sanctioned PR build.")
    linked = run["pull_requests"]
    require(len(linked) == 1 and linked[0]["number"] == pr["number"] and pr["state"] == "open",
            "The run must still identify one open pull request.")
    head, base = pr["head"], pr["base"]
    recorded = linked[0]
    require(repository(head["repo"]) and repository(base["repo"]) and recorded["head"]["repo"]["id"] == REPOSITORY_ID
            and recorded["base"]["repo"]["id"] == REPOSITORY_ID and base["ref"] == recorded["base"]["ref"] == default_branch,
            "The pull request is outside the approved repository or base branch.")
    require(SHA.fullmatch(run["head_sha"]) and head["sha"] == recorded["head"]["sha"] == run["head_sha"]
            and head["ref"] == recorded["head"]["ref"] == run["head_branch"] and SHA.fullmatch(recorded["base"]["sha"]),
            "The run no longer represents the current PR head.")
    return recorded["base"]["sha"]


def verify_artifact(payload, jobs, run):
    require(payload["total_count"] == 1 and len(payload["artifacts"]) == 1,
            "Expected exactly one immutable unsigned desktop artifact.")
    artifact = payload["artifacts"][0]
    association = artifact["workflow_run"]
    require(artifact["name"] == ARTIFACT_NAME and artifact["expired"] is False and numeric(artifact["id"])
            and DIGEST.fullmatch(artifact.get("digest") or "") and 0 < artifact["size_in_bytes"] <= MAX_ARCHIVE,
            "The unsigned artifact is expired, oversized or lacks a verified archive digest.")
    require(association["id"] == run["id"] and association["head_sha"] == run["head_sha"]
            and association["repository_id"] == association["head_repository_id"] == REPOSITORY_ID,
            "The artifact belongs to a different run, head or repository.")
    windows = [job for job in jobs["jobs"] if job["name"] == "windows"
               and job["conclusion"] == "success" and job["status"] == "completed"]
    require(len(windows) == 1 and timestamp(windows[0]["started_at"]) <= timestamp(artifact["created_at"])
            <= timestamp(windows[0]["completed_at"]),
            "The artifact did not originate during the successful Windows job of this attempt.")
    return artifact


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class Github:
    def __init__(self, token):
        require(token, "The repository read token is unavailable.")
        self.open = build_opener(NoRedirect).open
        self.headers = {"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json",
                        "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "uefnmcp-preview-signer"}

    def get(self, path):
        with self.open(Request(API + path, headers=self.headers), timeout=20) as response:
            return json.load(response)

    def contents(self, path, sha):
        require(SHA.fullmatch(sha), "The source commit is invalid.")
        response = self.get(f"contents/{path}?ref={sha}")
        require(response["type"] == "file" and response["path"] == path and response["encoding"] == "base64",
                "The source file is unavailable for the approved commit.")
        return base64.b64decode(response["content"])

    def archive(self, artifact_id, path):
        request = Request(API + f"actions/artifacts/{artifact_id}/zip", headers=self.headers)
        try:
            response = self.open(request, timeout=20)
        except HTTPError as redirect:
            if redirect.code != 302:
                raise
            destination = redirect.headers.get("Location", "")
            url = urlsplit(destination)
            require(url.scheme == "https" and url.username is None and url.password is None and url.port in (None, 443)
                    and (url.hostname or "").endswith((".blob.core.windows.net", ".actions.githubusercontent.com")),
                    "The archive redirect did not use an approved asset host.")
            # This new request deliberately carries no GitHub token.
            response = self.open(Request(destination), timeout=60)
        with response, path.open("xb") as out:
            copy_bounded(response, out, MAX_ARCHIVE)


def copy_bounded(source, destination, limit):
    total = 0
    while True:
        chunk = source.read(1024 * 1024)
        if not chunk:
            return total
        total += len(chunk)
        require(total <= limit, "The artifact exceeds the size limit.")
        destination.write(chunk)


def file_hash(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def extract_installer(archive, digest, name, destination):
    require(digest == "sha256:" + file_hash(archive), "The downloaded archive hash does not match GitHub's immutable digest.")
    with zipfile.ZipFile(archive) as bundle:
        files = bundle.infolist()
        require(len(files) == 1, "The archive must contain only the Windows installer.")
        member = files[0]
        mode = stat.S_IFMT(member.external_attr >> 16)
        require(member.filename == member.orig_filename == name and not member.is_dir() and mode in (0, stat.S_IFREG)
                and not (member.flag_bits & 1) and member.compress_type in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                and 64 <= member.file_size <= MAX_ARCHIVE, "The archive entry is not the expected regular installer.")
        with bundle.open(member) as stream, destination.open("xb") as out:
            require(stream.read(2) == b"MZ", "The installer does not have a Windows executable header.")
            out.write(b"MZ")
            require(copy_bounded(stream, out, MAX_ARCHIVE - 2) + 2 == member.file_size, "The installer length does not match the archive.")


def canonical_public_key(raw):
    decoded = base64.b64decode(raw.strip(), validate=True)
    require(decoded.startswith(b"untrusted comment: minisign public key:") and len(decoded) < 512,
            "The updater public key is not a canonical Tauri key.")
    lines = decoded.splitlines()
    require(len(lines) == 2 and len(base64.b64decode(lines[1], validate=True)) == 42,
            "The updater public key packet is invalid.")
    return decoded


def prepare(args):
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    run_id = event["workflow_run"]["id"]
    require(numeric(run_id) and repository(event["repository"]), "Unexpected workflow event.")
    client = Github(os.environ.get("GH_TOKEN"))
    run = client.get(f"actions/runs/{run_id}")
    linked = run.get("pull_requests", [])
    require(len(linked) == 1 and numeric(linked[0]["number"]), "The run is not associated with exactly one PR.")
    pr = client.get(f"pulls/{linked[0]['number']}")
    workflow = client.get("actions/workflows/desktop.yml")
    default_branch = event["repository"]["default_branch"]
    trusted_sha = os.environ["GITHUB_SHA"]
    require(os.environ["GITHUB_REF"] == f"refs/heads/{default_branch}" and SHA.fullmatch(trusted_sha),
            "The signer must run on the source repository default branch.")
    base_sha = verify_run(event, run, workflow, pr, default_branch)
    candidate = client.contents(WORKFLOW_PATH, run["head_sha"])
    recipe_hash = hashlib.sha256(candidate).hexdigest()
    trusted = args.source / WORKFLOW_PATH
    if trusted.is_file():
        require(candidate == trusted.read_bytes() == client.contents(WORKFLOW_PATH, base_sha),
                "The PR build recipe differs from the trusted default-branch recipe.")
    else:
        require(pr["number"] == BOOTSTRAP_PR and recipe_hash in BOOTSTRAP_RECIPE_HASHES,
                "The initial Desktop PR requires the reviewed unsigned workflow hash pinned in the signer.")
    config = json.loads(client.contents(CONTRACT_PATH, run["head_sha"]))
    require(config.get("productName") == "UEFNMCP" and config.get("identifier") == "com.uefnmcp.desktop",
            "The build does not identify the canonical Desktop application.")
    version = config["version"]
    require(isinstance(version, str) and len(version) <= 48 and VERSION.fullmatch(version), "Unsupported package version.")
    channel = VERSION.fullmatch(version)[4]
    approved_key = canonical_public_key(os.environ["UEFNMCP_UPDATER_PUBKEY"])
    require(canonical_public_key(config["plugins"]["updater"]["pubkey"]) == approved_key,
            "The built app key differs from the configured updater key.")
    jobs = client.get(f"actions/runs/{run_id}/attempts/{run['run_attempt']}/jobs?per_page=100")
    artifact = verify_artifact(client.get(f"actions/runs/{run_id}/artifacts?name={ARTIFACT_NAME}&per_page=100"), jobs, run)
    args.stage.mkdir(mode=0o700)
    name = f"UEFNMCP_{version}_x64-setup.exe"
    with tempfile.TemporaryDirectory(dir=args.stage) as work:
        archive = Path(work) / "artifact.zip"
        client.archive(artifact["id"], archive)
        extract_installer(archive, artifact["digest"], name, args.stage / name)
    # Recheck the current PR head after downloading, immediately before the signing step.
    fresh = client.get(f"pulls/{pr['number']}")
    verify_run(event, run, workflow, fresh, default_branch)
    publishable = bool(channel and os.environ.get(f"UEFNMCP_DESKTOP_{channel.upper()}_SIGNING") == "true")
    receipt = {
        "repository": REPOSITORY, "pr": pr["number"], "head_sha": run["head_sha"], "base_sha": base_sha,
        "workflow_id": workflow["id"], "build_recipe_sha256": recipe_hash, "trusted_signer_sha": trusted_sha, "run_id": run_id,
        "run_attempt": run["run_attempt"], "artifact_id": artifact["id"], "archive_digest": artifact["digest"],
        "installer": name, "installer_sha256": file_hash(args.stage / name), "version": version,
        "updater_public_key_sha256": hashlib.sha256(approved_key).hexdigest(),
        "publication": "candidate-only", "channel": channel if publishable else None,
    }
    (args.stage / "receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")


def verify_signature(path, signature, approved_key, version, verifier="/usr/bin/minisign"):
    raw = base64.b64decode(signature, validate=True)
    with tempfile.TemporaryDirectory(dir=path.parent) as work:
        directory = Path(work)
        (directory / "key.pub").write_bytes(approved_key)
        (directory / "signature").write_bytes(raw)
        subprocess.run([verifier, "-V", "-q", "-m", str(path), "-x", str(directory / "signature"),
                        "-p", str(directory / "key.pub")], check=True, env={"PATH": "/usr/bin:/bin"},
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    lines = raw.decode("ascii").splitlines()
    require(len(lines) == 4 and lines[2].startswith("trusted comment: "), "The signature lacks its authenticated metadata.")
    comment = lines[2].removeprefix("trusted comment: ").split("\t")
    require([field for field in comment if field.startswith("version:")] == [f"version:{version}"]
            and [field for field in comment if field.startswith("file:")] == [f"file:{path.name}"],
            "The authenticated filename or app version does not match the reviewed build.")


def sign(args):
    receipt = json.loads((args.stage / "receipt.json").read_text())
    version = VERSION.fullmatch(receipt["version"])
    require(version and receipt["installer"] == f"UEFNMCP_{version[0]}_x64-setup.exe",
            "The sealed preview input does not name the approved installer.")
    path = args.stage / receipt["installer"]
    require(path.is_file() and not path.is_symlink() and file_hash(path) == receipt["installer_sha256"],
            "The installer changed after input verification.")
    approved_key = canonical_public_key(os.environ["UEFNMCP_UPDATER_PUBKEY"])
    require(hashlib.sha256(approved_key).hexdigest() == receipt["updater_public_key_sha256"],
            "The signing job does not have the verified updater public key.")
    require(os.environ.get("TAURI_SIGNING_PRIVATE_KEY"), "The owner-selected repository signing key is unavailable.")
    sig_path = path.with_name(path.name + ".sig")
    require(not sig_path.exists() and not sig_path.is_symlink(), "An unexpected signature file was present.")
    tauri = args.source / ".github/desktop-preview-signer/node_modules/.bin/tauri"
    subprocess.run([str(tauri), "signer", "sign", "--app-version", version[0], str(path)], cwd=args.stage, check=True,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    require(file_hash(path) == receipt["installer_sha256"] and sig_path.is_file() and sig_path.stat().st_size < 4096,
            "The installer or its signature does not fit the verified input.")
    signature = sig_path.read_text(encoding="ascii").strip()
    verify_signature(path, signature, approved_key, version[0])
    receipt["signature_sha256"] = file_hash(sig_path)
    receipt["verified"] = True
    (args.stage / "receipt.json").write_text(json.dumps(receipt, indent=2) + "\n")
    channel = receipt["channel"]
    if channel in ("alpha", "beta") and version[4] == channel:
        feed = {
            "version": version[0], "pub_date": datetime.now(timezone.utc).isoformat(),
            "platforms": {"windows-x86_64": {
                "signature": signature, "url": f"https://uefnmcp.com/download/desktop/{channel}/{path.name}",
            }},
        }
        (args.stage / "candidate-feed.json").write_text(json.dumps(feed, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("prepare", "sign"))
    parser.add_argument("--source", required=True, type=Path)
    parser.add_argument("--stage", required=True, type=Path)
    args = parser.parse_args()
    args.source = args.source.resolve()
    args.stage = args.stage.resolve()
    try:
        (prepare if args.action == "prepare" else sign)(args)
    except Refused as error:
        raise SystemExit(str(error)) from None
    except (OSError, ValueError, KeyError, AttributeError, TypeError, zipfile.BadZipFile, subprocess.CalledProcessError):
        raise SystemExit("Preview signer failed metadata, tool or signature validation.") from None
