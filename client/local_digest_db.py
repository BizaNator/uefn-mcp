#!/usr/bin/env python3
"""Local Verse digest → SQLite index (VISL-277).

Built on the box from the UEFN install's live digest files. Never packed.
SQL exact lookup, no embeddings / Vectorize.

Reuses the proven parse_digest_text + classify_kind contract from
a sibling uefn_diff.py (scope-aware nested module{} →
fully-qualified Module::Sub.Type.member). This copy is the CLIENT-side
canonical implementation so uefn-mcp does not import the hosted KB.

Constraints encoded from VISL-277 / VISL-443:
- BUILD on first run; rebuild when a file's hash changes. Never ship a frozen DB.
- Per-file reindex (platform digests are COLD; Assets is HOT / per-project).
- Prefer Digests/BuiltIn/<Name> over the legacy <Name>/<Name>.digest.verse sibling.
- Hash-settle (blake2b, two samples) — Assets.digest.verse is written IN-PLACE.
- NEVER resolve <Project>-Published-Assets (permanent 316-byte blank).
- Blank Assets digest is the common case, not an error.
- Do not implement "never accept fewer members" (legitimate shrink happens).
- A Verse-only compile does not rewrite Assets.digest.verse; do not fake a trigger.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sqlite3
import sys
import time
from pathlib import Path

CANON_CAVEAT = (
    "The digest says what EXISTS; the COMPILER says how to spell it. "
    "A digest-derived call that fails to compile means the compiler wins."
)

MISS_NOTE = (
    "no match found in {digest}; a miss is not proof of absence"
)

# VISL-443: a Verse-only compile does not rewrite Assets.digest.verse.
# Observed live (42.10, Template_CharacterCamerasAndNPCs): identity-proven
# compile_project left Assets content_hash / 41.30 build_label unchanged.
# Do not invent an editor hook. Re-ingest only when the file itself drifts.
ASSETS_REFRESH_NOTE = (
    "Assets.digest.verse is not rewritten by a Verse-only compile_project / "
    "watch_build. UEFN refreshes it when Verse-exposed project assets change "
    "(import, Scene Graph, material/mesh Verse bindings). This indexer "
    "re-ingests the file only when content_hash drifts. unchanged after a "
    "successful Verse compile is expected — not a failed reindex."
)

PUBLISHED_ASSETS_MARK = "-Published-Assets"
BLANK_DIGEST_MARKERS = (
    "this digest intentionally left blank",
    "intentionally left blank",
)

PLATFORM_DIGESTS = ("Fortnite", "Verse", "UnrealEngine")
ALL_DIGESTS = PLATFORM_DIGESTS + ("Assets",)

DECL_RE = re.compile(
    r"^(?P<indent>\s*)"
    r"(?:var\s+)?"
    r"(?:(?P<recv>\([^)]+\))\.)?"
    r"(?P<name>[A-Za-z_][A-Za-z0-9_]*)"
    r"(?P<specs>(?:<[^>]+>)*)"
    r"(?P<rest>.*)$"
)

KIND_CLASS = re.compile(r":=\s*class\b")
KIND_MODULE = re.compile(r":=\s*module\b")
KIND_ENUM = re.compile(r":=\s*enum\b")
KIND_INTERFACE = re.compile(r":=\s*interface\b")
KIND_STRUCT = re.compile(r":=\s*struct\b")
KIND_FN = re.compile(r"\([^;{]*\)\s*(?:<[^>]+>)*\s*:")
BUILD_RE = re.compile(r"\+\+Fortnite\+[A-Za-z0-9.+-]+")
USING_RE = re.compile(r"^\s*using\s*\{")
DIAG_OPEN_RE = re.compile(r"^\s*<#>")

SETTLE_GAP_SEC = 0.2


# ---------------------------------------------------------------------------
# Path guards
# ---------------------------------------------------------------------------

def refuse_published_assets(path: str | Path) -> None:
    p = str(path).replace("/", os.sep)
    if PUBLISHED_ASSETS_MARK in p:
        raise ValueError(
            f"refused Published-Assets path (permanent blank digest): {path}"
        )


def is_internal_digest(path: str | Path) -> bool:
    name = Path(path).name
    return "Internal" in name


def is_blank_digest_text(text: str) -> bool:
    low = text.lower()
    return any(m in low for m in BLANK_DIGEST_MARKERS) and low.count(":=") == 0


# ---------------------------------------------------------------------------
# Hash-settle (blake2b, two samples). MD4 is unavailable in hashlib/node.
# ---------------------------------------------------------------------------

def file_blake2b(path: str | Path) -> str:
    h = hashlib.blake2b(digest_size=32)
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 16), b""):
            h.update(chunk)
    return h.hexdigest()


def hash_settle(path: str | Path, gap: float = SETTLE_GAP_SEC) -> str | None:
    """Return a stable content hash, or None if the file is still being written."""
    p = Path(path)
    if not p.is_file():
        return None
    h1 = file_blake2b(p)
    time.sleep(gap)
    if not p.is_file():
        return None
    h2 = file_blake2b(p)
    if h1 != h2:
        return None
    return h1


# ---------------------------------------------------------------------------
# Parser — scope-aware nested module{} (uefn_diff.parse_digest_text contract)
# ---------------------------------------------------------------------------

def classify_kind(line: str) -> str:
    if KIND_MODULE.search(line):
        return "module"
    if KIND_CLASS.search(line):
        return "class"
    if KIND_ENUM.search(line):
        return "enum"
    if KIND_INTERFACE.search(line):
        return "interface"
    if KIND_STRUCT.search(line):
        return "struct"
    if KIND_FN.search(line) or (":=" not in line and "(" in line and ")" in line):
        return "function"
    if line.lstrip().startswith("var "):
        return "data"
    if ":=" in line:
        return "data"
    if ":" in line:
        return "data"
    return "member"


def parse_build_label(text: str) -> str:
    m = BUILD_RE.search(text)
    if m:
        return m.group(0)
    for line in text.splitlines()[:20]:
        if "Generated from build:" in line:
            return line.split("Generated from build:", 1)[1].strip()
    return ""


def _strip_specs(name_and_specs: str) -> str:
    return re.sub(r"<[^>]*>", "", name_and_specs).strip()


def parse_digest_text(text: str, module: str) -> list[dict]:
    """Parse a digest into member dicts.

    FQN shape: Module::Sub.Type.member  (module = Fortnite|Verse|UnrealEngine|Assets)
    Tracks nested `Name := module {` / class / enum / interface scopes.
    `<#>` diagnostic blocks and `using { ... }` are ignored.
    A truncated file parses without raising — callers must hash-settle first.
    """
    if is_blank_digest_text(text):
        return []

    members: list[dict] = []
    # stack of (name, kind, brace_depth_at_open)
    scope: list[tuple[str, str, int]] = []
    brace_depth = 0
    in_diag = False
    in_using = False
    using_depth = 0
    def fqn_for(name: str) -> str:
        parts = [s[0] for s in scope]
        if parts:
            return f"{module}::{'.'.join(parts + [name])}"
        return f"{module}::{name}"

    def parent_fqn() -> str:
        parts = [s[0] for s in scope]
        if not parts:
            return module
        return f"{module}::{'.'.join(parts)}"

    def emit(name: str, kind: str, signature: str) -> None:
        if not name or name in ("using", "external"):
            return
        members.append({
            "fqn": fqn_for(name),
            "name": name,
            "kind": kind,
            "parent": parent_fqn(),
            "signature": signature.strip(),
        })

    lines = text.splitlines()
    i = 0
    while i < len(lines):
        raw = lines[i]
        line = raw.rstrip()
        stripped = line.strip()

        # Diagnostic <#> ... (may be one line or a block until a blank / decl)
        if DIAG_OPEN_RE.match(stripped):
            in_diag = True
            i += 1
            continue
        if in_diag:
            if not stripped or DECL_RE.match(stripped) and ":=" in stripped:
                in_diag = False
                if not stripped:
                    i += 1
                    continue
            else:
                i += 1
                continue

        if stripped.startswith("#") or not stripped:
            i += 1
            continue

        # using { ... } — skip the whole import block
        if USING_RE.match(stripped):
            in_using = True
            using_depth = stripped.count("{") - stripped.count("}")
            if using_depth <= 0:
                in_using = False
            i += 1
            continue
        if in_using:
            using_depth += stripped.count("{") - stripped.count("}")
            if using_depth <= 0:
                in_using = False
            i += 1
            continue

        opens = stripped.count("{")
        closes = stripped.count("}")

        m = DECL_RE.match(stripped)
        if m and not stripped.startswith("}"):
            name = m.group("name")
            recv = m.group("recv")
            rest = (m.group("specs") or "") + (m.group("rest") or "")
            kind = classify_kind(stripped)
            sig = stripped
            if recv:
                # extension method: (InAgent: agent).GetNPCBehavior...
                kind = "function"
            scoped = kind in ("module", "class", "enum", "interface", "struct")
            emit(name, kind, sig)
            if scoped and opens > 0:
                scope.append((name, kind, brace_depth + 1))
            elif scoped and stripped.endswith(":"):
                # colon-indented form (rare); treat as open until dedent — we
                # primarily see brace form in live 41.x digests.
                scope.append((name, kind, brace_depth))

        brace_depth += opens - closes
        while scope and brace_depth < scope[-1][2]:
            scope.pop()

        i += 1

    return members


# ---------------------------------------------------------------------------
# Discovery
# ---------------------------------------------------------------------------

def default_localappdata() -> Path:
    if os.environ.get("LOCALAPPDATA"):
        return Path(os.environ["LOCALAPPDATA"])
    return Path.home() / "AppData" / "Local"


def default_verse_project_dir() -> Path:
    override = os.environ.get("UEFN_VERSE_PROJECT_DIR")
    if override:
        return Path(override)
    return default_localappdata() / "UnrealEditorFortnite" / "Saved" / "VerseProject"


def _path_segments(path: str) -> list[str]:
    return [p for p in str(path).replace("\\", "/").split("/") if p]


def derive_project_name(explicit: str | None = None, *, env: dict | None = None) -> str:
    """Project key for VerseProject/<name> and Assets.digest.verse.

    Precedence: UEFN_PROJECT_NAME / UEFN_PROJECT -> explicit / UEFN_PROJECT_PATH
    -> UEFN_PROJECT_ROOT (walk back from Content/Verse, skipping Plugins/<P>).
    """
    e = os.environ if env is None else env
    named = (e.get("UEFN_PROJECT_NAME") or e.get("UEFN_PROJECT") or "").strip()
    if named:
        return named

    def from_root(raw: str) -> str:
        raw = (raw or "").rstrip("/\\")
        if not raw:
            return ""
        segs = _path_segments(raw)
        if not segs:
            return ""
        content_idx = None
        for i in range(len(segs) - 1, -1, -1):
            if segs[i] == "Content":
                content_idx = i
                break
        if content_idx is not None and content_idx > 0:
            after = segs[content_idx + 1 :]
            if not after or after[0].lower() == "verse":
                idx = content_idx - 1
                if idx >= 1 and segs[idx - 1] == "Plugins":
                    idx -= 2
                return segs[idx] if idx >= 0 else segs[-1]
        return segs[-1]

    got = from_root(explicit or e.get("UEFN_PROJECT_PATH") or "")
    if got:
        return got
    return from_root(e.get("UEFN_PROJECT_ROOT") or "")


def default_db_path() -> Path:
    override = os.environ.get("UEFN_DIGEST_DB")
    if override:
        return Path(override)
    return default_localappdata() / "uefn-mcp" / "digest.sqlite"


def _walk_digest_files(root: Path) -> list[Path]:
    if not root.exists():
        return []
    out: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(root):
        # Never descend into Published-Assets
        dirnames[:] = [d for d in dirnames if PUBLISHED_ASSETS_MARK not in d]
        for fn in filenames:
            if not fn.endswith(".digest.verse"):
                continue
            p = Path(dirpath) / fn
            if is_internal_digest(p):
                continue
            if PUBLISHED_ASSETS_MARK in str(p):
                continue
            out.append(p)
    return out


def digest_layout_kind(path: str | Path) -> str:
    """'synced' for a verified manifest swap, 'builtin' for Digests/BuiltIn, else 'legacy'.

    VISL-443: 42.10 writes the live platform digests under Digests/BuiltIn.
    The older <Project>/<Name>/<Name>.digest.verse sibling can linger a
    release behind. First-found os.walk order is not a preference.
    A synced tree is versions/Release-XX.YY-CL-N-<sha>/ under the digest cache.
    """
    segs = [s.lower() for s in _path_segments(str(path))]
    if "versions" in segs and any(s.startswith("release-") for s in segs):
        return "synced"
    try:
        i = segs.index("digests")
    except ValueError:
        return "legacy"
    if i + 1 < len(segs) and segs[i + 1] == "builtin":
        return "builtin"
    return "legacy"


def digest_layout_rank(path: str | Path) -> int:
    """Lower is better. Prefer Digests/BuiltIn over the legacy sibling."""
    return 0 if digest_layout_kind(path) == "builtin" else 1


def assets_refresh_payload(assets_report: dict | None = None) -> dict:
    assets = assets_report or {}
    return {
        "rewritten_by_verse_compile": False,
        "unchanged": bool(assets.get("unchanged")),
        "empty": bool(assets.get("empty")),
        "note": ASSETS_REFRESH_NOTE,
    }


def _prefer_project_roots(roots: list[Path], project: str) -> list[Path]:
    """Visit VerseProject/<project> before sibling folders (first-found otherwise wins)."""
    ordered: list[Path] = []
    seen: set[str] = set()

    def add(p: Path | None) -> None:
        if not p:
            return
        key = os.path.normcase(os.path.normpath(str(p)))
        if key in seen:
            return
        seen.add(key)
        ordered.append(p)

    if project:
        for root in roots:
            if not root:
                continue
            if root.name == project:
                add(root)
            else:
                add(root / project)
    for root in roots:
        add(root)
    return ordered


def synced_platform_paths(cache_dir: str | Path | None) -> dict[str, Path]:
    """Platform files named by digests/state.json. Empty unless all three exist.

    The Node sync writes this file only after sha256 verification and a
    successful reindex. A missing or partial state falls through to the
    editor's own digest files.
    """
    if not cache_dir:
        return {}
    state_path = Path(cache_dir) / "state.json"
    if not state_path.is_file():
        return {}
    try:
        state = json.loads(state_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, UnicodeError):
        return {}
    if not isinstance(state, dict) or state.get("active") is False:
        return {}
    files = state.get("files")
    if not isinstance(files, dict):
        return {}
    found: dict[str, Path] = {}
    for name in PLATFORM_DIGESTS:
        meta = files.get(f"{name}.digest.verse")
        if not isinstance(meta, dict) or not meta.get("path"):
            return {}
        path = Path(str(meta["path"]))
        try:
            if not path.is_file() or is_internal_digest(path) or PUBLISHED_ASSETS_MARK in str(path):
                return {}
        except OSError:
            return {}
        found[name] = path
    return found


def discover_platform_digests(
    roots: list[Path], prefer_project: str | None = None, cache_dir: str | Path | None = None
) -> dict[str, Path]:
    """Find Fortnite/Verse/UnrealEngine.digest.verse. Skip *Internal.

    When a project name is known (arg or UEFN_PROJECT_PATH / UEFN_PROJECT_NAME),
    prefer that project's VerseProject folder over the first sibling under Saved\\VerseProject.

    Inside a project tree, prefer Digests/BuiltIn/<Name>/<Name>.digest.verse
    over the legacy <Name>/<Name>.digest.verse sibling (VISL-443). A verified
    manifest cache (cache_dir/state.json) outranks both. discover and index
    share this function so client_status cannot report a stale path.
    """
    prefer = (prefer_project if prefer_project is not None else derive_project_name()).strip()
    found: dict[str, Path] = {}
    ranks: dict[str, int] = {}
    synced = synced_platform_paths(cache_dir)
    if len(synced) == len(PLATFORM_DIGESTS):
        return synced
    for root in _prefer_project_roots(roots, prefer):
        if not root:
            continue
        for p in _walk_digest_files(root):
            stem = p.name.replace(".digest.verse", "")
            if stem not in PLATFORM_DIGESTS:
                continue
            rank = digest_layout_rank(p)
            if stem not in found or rank < ranks[stem]:
                found[stem] = p
                ranks[stem] = rank
        if len(found) == 3 and all(ranks.get(n) == 0 for n in PLATFORM_DIGESTS):
            break
    return found


def discover_assets_digest(project: str, verse_project_dir: Path | None = None) -> Path | None:
    """<VerseProject>/<P>/<P>-Assets/Assets.digest.verse — NEVER Published-Assets."""
    if not project:
        return None
    vpd = verse_project_dir or default_verse_project_dir()
    candidate = vpd / project / f"{project}-Assets" / "Assets.digest.verse"
    refuse_published_assets(candidate)
    if candidate.is_file():
        return candidate
    # Fallback: search under verse project dir for <P>-Assets only
    if vpd.exists():
        for p in _walk_digest_files(vpd):
            if p.name == "Assets.digest.verse" and f"{project}-Assets" in str(p):
                refuse_published_assets(p)
                return p
    return None


def discover_roots() -> list[Path]:
    roots: list[Path] = []
    seen: set[str] = set()

    def add(p: Path | None) -> None:
        if not p:
            return
        key = os.path.normcase(os.path.normpath(str(p)))
        if key in seen:
            return
        seen.add(key)
        roots.append(p)

    env = os.environ.get("UEFN_DIGEST_DIR")
    if env:
        add(Path(env))
    vpd = default_verse_project_dir()
    project = derive_project_name()
    if project:
        add(vpd / project)
    add(vpd)
    proj = os.environ.get("UEFN_PROJECT_PATH") or os.environ.get("UEFN_PROJECT_ROOT")
    if proj:
        p = Path(proj)
        add(p)
        # Intermediate/Verse is a common drop for Modules/FortniteGame/{Fortnite,Verse,UE}
        if p.name.lower() == "verse":
            add(p.parent)
    return roots


# ---------------------------------------------------------------------------
# SQLite
# ---------------------------------------------------------------------------

SCHEMA = """
CREATE TABLE IF NOT EXISTS members (
  digest TEXT NOT NULL,
  project TEXT NOT NULL DEFAULT '',
  fqn TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  parent TEXT NOT NULL,
  signature TEXT NOT NULL,
  source_path TEXT NOT NULL,
  build_label TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_members_fqn ON members(fqn);
CREATE INDEX IF NOT EXISTS idx_members_name ON members(name);
CREATE INDEX IF NOT EXISTS idx_members_digest ON members(digest, project);
CREATE INDEX IF NOT EXISTS idx_members_kind ON members(kind);

CREATE TABLE IF NOT EXISTS meta (
  digest TEXT NOT NULL,
  project TEXT NOT NULL DEFAULT '',
  source_path TEXT NOT NULL,
  build_label TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  member_count INTEGER NOT NULL,
  indexed_at TEXT NOT NULL,
  PRIMARY KEY (digest, project)
);
"""


def connect_db(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path))
    conn.row_factory = sqlite3.Row
    conn.executescript(SCHEMA)
    return conn


def _meta_row(conn: sqlite3.Connection, digest: str, project: str) -> sqlite3.Row | None:
    return conn.execute(
        "SELECT * FROM meta WHERE digest=? AND project=?", (digest, project)
    ).fetchone()


def index_file(
    conn: sqlite3.Connection,
    path: Path,
    digest: str,
    project: str = "",
    *,
    settle: bool = True,
    gap: float = SETTLE_GAP_SEC,
) -> dict:
    refuse_published_assets(path)
    if not path.is_file():
        return {"ok": False, "error": f"missing {path}", "digest": digest, "project": project}

    h = hash_settle(path, gap) if settle else file_blake2b(path)
    if h is None:
        return {
            "ok": False,
            "skipped": "unstable",
            "reason": "hash-settle failed (file still being written)",
            "digest": digest,
            "project": project,
            "source_path": str(path),
        }

    prev = _meta_row(conn, digest, project)
    if prev and prev["content_hash"] == h:
        prev_path = str(prev["source_path"])
        same_path = os.path.normcase(os.path.normpath(prev_path)) == os.path.normcase(
            os.path.normpath(str(path))
        )
        if not same_path:
            # Same bytes, newer layout (BuiltIn vs legacy). Point sources at
            # the path discover/index actually use — do not re-parse.
            conn.execute(
                "UPDATE meta SET source_path=? WHERE digest=? AND project=?",
                (str(path), digest, project),
            )
            conn.execute(
                "UPDATE members SET source_path=? WHERE digest=? AND project=?",
                (str(path), digest, project),
            )
            conn.commit()
        return {
            "ok": True,
            "unchanged": True,
            "path_reconciled": not same_path,
            "digest": digest,
            "project": project,
            "source_path": str(path),
            "previous_source_path": prev_path if not same_path else None,
            "build_label": prev["build_label"],
            "member_count": prev["member_count"],
            "content_hash": h,
        }

    text = path.read_text(encoding="utf-8", errors="replace")
    build = parse_build_label(text)
    rows = parse_digest_text(text, digest)

    conn.execute("DELETE FROM members WHERE digest=? AND project=?", (digest, project))
    conn.executemany(
        "INSERT INTO members(digest, project, fqn, name, kind, parent, signature, source_path, build_label) "
        "VALUES (?,?,?,?,?,?,?,?,?)",
        [
            (digest, project, r["fqn"], r["name"], r["kind"], r["parent"], r["signature"], str(path), build)
            for r in rows
        ],
    )
    conn.execute(
        "INSERT OR REPLACE INTO meta(digest, project, source_path, build_label, content_hash, member_count, indexed_at) "
        "VALUES (?,?,?,?,?,?,datetime('now'))",
        (digest, project, str(path), build, h, len(rows)),
    )
    conn.commit()
    return {
        "ok": True,
        "unchanged": False,
        "digest": digest,
        "project": project,
        "source_path": str(path),
        "build_label": build,
        "member_count": len(rows),
        "content_hash": h,
        "previous_count": prev["member_count"] if prev else None,
    }


def ensure_index(
    conn: sqlite3.Connection,
    *,
    project: str = "",
    roots: list[Path] | None = None,
    verse_project_dir: Path | None = None,
    settle: bool = True,
    cache_dir: str | Path | None = None,
) -> dict:
    report = {"platform": {}, "assets": None}
    found = discover_platform_digests(
        roots or discover_roots(), prefer_project=project or None, cache_dir=cache_dir
    )
    for name in PLATFORM_DIGESTS:
        p = found.get(name)
        if not p:
            report["platform"][name] = {"ok": False, "error": "digest not found"}
            continue
        report["platform"][name] = index_file(conn, p, name, "", settle=settle)
    if project:
        ap = discover_assets_digest(project, verse_project_dir)
        if ap:
            report["assets"] = index_file(conn, ap, "Assets", project, settle=settle)
        else:
            report["assets"] = {
                "ok": True,
                "empty": True,
                "reason": "no per-project Assets.digest.verse (normal until a Verse file exists and assets are imported+compiled)",
                "project": project,
            }
    return report


def _sources_payload(conn: sqlite3.Connection, digest: str | None, project: str) -> list[dict]:
    q = "SELECT digest, project, source_path, build_label, member_count FROM meta"
    args: list = []
    clauses = []
    if digest:
        clauses.append("digest=?")
        args.append(digest)
    if project:
        clauses.append("(project=? OR project='')")
        args.append(project)
    if clauses:
        q += " WHERE " + " AND ".join(clauses)
    rows = conn.execute(q, args).fetchall()
    return [dict(r) for r in rows]


def envelope(conn: sqlite3.Connection, body: dict, *, digest: str | None = None, project: str = "") -> dict:
    body = dict(body)
    body["canon"] = CANON_CAVEAT
    body["sources"] = _sources_payload(conn, digest, project)
    return body


def search_digest(conn, query: str, digest: str | None = None, project: str = "", limit: int = 10) -> dict:
    like = f"%{query}%"
    sql = (
        "SELECT digest, project, fqn, name, kind, parent, signature, source_path, build_label "
        "FROM members WHERE (fqn LIKE ? OR name LIKE ? OR signature LIKE ?)"
    )
    args: list = [like, like, like]
    if digest:
        sql += " AND digest=?"
        args.append(digest)
    if project:
        sql += " AND (project=? OR project='')"
        args.append(project)
    sql += " ORDER BY CASE WHEN name LIKE ? THEN 0 ELSE 1 END, name LIMIT ?"
    args.extend([f"{query}%", max(1, min(int(limit), 100))])
    rows = [dict(r) for r in conn.execute(sql, args).fetchall()]
    out = {"query": query, "digest": digest, "count": len(rows), "results": rows}
    if not rows:
        out["miss"] = MISS_NOTE.format(digest=digest or "all local digests")
    return envelope(conn, out, digest=digest, project=project)


def get_symbol(conn, name: str, digest: str | None = None, project: str = "") -> dict:
    sql = (
        "SELECT digest, project, fqn, name, kind, parent, signature, source_path, build_label "
        "FROM members WHERE name=? OR fqn=? OR fqn LIKE ?"
    )
    args: list = [name, name, f"%::{name}"]
    if digest:
        sql += " AND digest=?"
        args.append(digest)
    if project:
        sql += " AND (project=? OR project='')"
        args.append(project)
    rows = [dict(r) for r in conn.execute(sql, args).fetchall()]
    # Prefer exact name / fqn tail matches that aren't Internal
    out = {"name": name, "digest": digest, "count": len(rows), "symbols": rows}
    if not rows:
        out["miss"] = MISS_NOTE.format(digest=digest or "all local digests")
    return envelope(conn, out, digest=digest, project=project)


def list_members(conn, class_or_module: str, project: str = "") -> dict:
    # Parents are Module::Sub.Type — match short name as the last path segment.
    sql = (
        "SELECT digest, project, fqn, name, kind, parent, signature, source_path, build_label "
        "FROM members WHERE parent=? OR parent LIKE ? OR parent LIKE ? OR fqn=?"
    )
    args = [
        class_or_module,
        f"%.{class_or_module}",
        f"%::{class_or_module}",
        class_or_module,
    ]
    if project:
        sql += " AND (project=? OR project='')"
        args.append(project)
    sql += " ORDER BY kind, name"
    rows = [dict(r) for r in conn.execute(sql, args).fetchall()]
    # Prefer children of the type, not the type itself
    children = [r for r in rows if r["parent"].endswith(class_or_module) or r["parent"].endswith(f"::{class_or_module}")]
    use = children or rows
    out = {"class_or_module": class_or_module, "count": len(use), "members": use}
    if not use:
        out["miss"] = MISS_NOTE.format(digest="local digest")
    return envelope(conn, out, project=project)


def list_modules(conn, digest: str | None = None, project: str = "") -> dict:
    sql = "SELECT digest, project, fqn, name, kind, parent, signature, source_path, build_label FROM members WHERE kind='module'"
    args: list = []
    if digest:
        sql += " AND digest=?"
        args.append(digest)
    if project:
        sql += " AND (project=? OR project='')"
        args.append(project)
    sql += " ORDER BY fqn"
    rows = [dict(r) for r in conn.execute(sql, args).fetchall()]
    return envelope(conn, {"digest": digest, "count": len(rows), "modules": rows}, digest=digest, project=project)


def validate_symbol(conn, name: str, project: str = "") -> dict:
    got = get_symbol(conn, name, None, project)
    exists = bool(got.get("symbols"))
    out = {
        "name": name,
        "exists": exists,
        "symbols": got.get("symbols", []),
    }
    if not exists:
        out["miss"] = MISS_NOTE.format(digest="all local digests")
    return envelope(conn, out, project=project)


def run_readonly_sql(conn, query: str, limit: int = 50) -> dict:
    """Run one SELECT / WITH query against the same digest SQLite.

    Write statements are refused. This is the local SQL surface over the
    unified Fortnite / Verse / UnrealEngine / Assets index. There is no
    embedding or vector table in this DB — semantic search is hosted
    (search_hosted_kb).
    """
    q = (query or "").strip().rstrip(";")
    if not q:
        raise ValueError("empty SQL")
    if ";" in q:
        raise ValueError("one statement only")
    head = q.lstrip().split(None, 1)[0].upper()
    if head not in ("SELECT", "WITH", "EXPLAIN", "PRAGMA"):
        raise ValueError(
            f"read-only SQL only (SELECT / WITH / EXPLAIN / PRAGMA), not {head}"
        )
    if head == "PRAGMA" and not re.match(r"(?i)^pragma\s+(table_info|index_list)\b", q):
        raise ValueError("PRAGMA limited to table_info / index_list")
    capped = max(1, min(int(limit), 200))
    cur = conn.execute(q)
    cols = [d[0] for d in (cur.description or [])]
    rows = []
    truncated = False
    for i, row in enumerate(cur):
        if i >= capped:
            truncated = True
            break
        rows.append({cols[j]: row[j] for j in range(len(cols))})
    return envelope(conn, {
        "sql": q,
        "columns": cols,
        "count": len(rows),
        "truncated": truncated,
        "rows": rows,
        "vector": False,
        "note": (
            "SQL over local digest.sqlite. No embeddings in this DB. "
            "Semantic / vector search is hosted: search_hosted_kb."
        ),
    })


def list_devices(conn, project: str = "") -> dict:
    rows = [dict(r) for r in conn.execute(
        "SELECT digest, project, fqn, name, kind, parent, signature, source_path, build_label "
        "FROM members WHERE kind='class' AND name LIKE '%_device' "
        "AND (digest='Fortnite' OR digest='Assets') "
        + ("AND (project=? OR project='')" if project else "")
        + " ORDER BY digest, name",
        ((project,) if project else ()),
    ).fetchall()]
    out = {"count": len(rows), "devices": rows}
    if not rows:
        out["miss"] = MISS_NOTE.format(digest="Fortnite/Assets")
    return envelope(conn, out, digest="Fortnite", project=project)


# ---------------------------------------------------------------------------
# CLI (JSON on stdout — Node wrapper + tests)
# ---------------------------------------------------------------------------

def _cmd_index(args: argparse.Namespace) -> dict:
    conn = connect_db(Path(args.db))
    try:
        roots = [Path(args.digest_dir)] if args.digest_dir else None
        vpd = Path(args.verse_project_dir) if args.verse_project_dir else None
        report = ensure_index(
            conn,
            project=args.project or "",
            roots=roots,
            verse_project_dir=vpd,
            settle=not args.no_settle,
            cache_dir=Path(args.digest_cache) if args.digest_cache else None,
        )
        layouts = {
            name: digest_layout_kind(info["source_path"])
            for name, info in (report.get("platform") or {}).items()
            if isinstance(info, dict) and info.get("source_path")
        }
        return {
            "ok": True,
            "db": str(Path(args.db)),
            "index": report,
            "platform_layout": layouts,
            "assets_refresh": assets_refresh_payload(report.get("assets")),
        }
    finally:
        conn.close()


def _open(args: argparse.Namespace) -> sqlite3.Connection:
    return connect_db(Path(args.db))


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description="Local UEFN digest SQLite (client-side)")
    p.add_argument("--db", default=str(default_db_path()))
    p.add_argument("--project", default=derive_project_name())
    p.add_argument("--digest-dir", default=os.environ.get("UEFN_DIGEST_DIR", ""))
    p.add_argument("--platform-cache", dest="digest_cache", default=os.environ.get("UEFN_DIGEST_CACHE", ""))
    p.add_argument("--verse-project-dir", default=os.environ.get("UEFN_VERSE_PROJECT_DIR", ""))
    p.add_argument("--no-settle", action="store_true")
    sub = p.add_subparsers(dest="cmd", required=True)

    sub.add_parser("index")
    s = sub.add_parser("search")
    s.add_argument("query")
    s.add_argument("--digest", default=None)
    s.add_argument("--limit", type=int, default=10)
    s = sub.add_parser("get")
    s.add_argument("name")
    s.add_argument("--digest", default=None)
    s = sub.add_parser("members")
    s.add_argument("class_or_module")
    s = sub.add_parser("modules")
    s.add_argument("--digest", default=None)
    s = sub.add_parser("validate")
    s.add_argument("name")
    sub.add_parser("devices")
    sub.add_parser("discover")
    s = sub.add_parser("sql")
    s.add_argument("query")
    s.add_argument("--limit", type=int, default=50)

    args = p.parse_args(argv)

    if args.cmd == "discover":
        project = args.project or derive_project_name()
        roots = [Path(args.digest_dir)] if args.digest_dir else discover_roots()
        cache = Path(args.digest_cache) if args.digest_cache else None
        plat = {
            k: str(v)
            for k, v in discover_platform_digests(roots, prefer_project=project, cache_dir=cache).items()
        }
        assets = None
        if project:
            ap = discover_assets_digest(project, Path(args.verse_project_dir) if args.verse_project_dir else None)
            assets = str(ap) if ap else None
        layouts = {k: digest_layout_kind(v) for k, v in plat.items()}
        json.dump(
            {
                "platform": plat,
                "assets": assets,
                "db": args.db,
                "platform_layout": layouts,
                "assets_refresh": assets_refresh_payload(),
            },
            sys.stdout,
            indent=2,
        )
        sys.stdout.write("\n")
        return 0

    if args.cmd == "index":
        json.dump(_cmd_index(args), sys.stdout, indent=2)
        sys.stdout.write("\n")
        return 0

    conn = _open(args)
    try:
        ensure_index(
            conn,
            project=args.project or "",
            roots=[Path(args.digest_dir)] if args.digest_dir else None,
            verse_project_dir=Path(args.verse_project_dir) if args.verse_project_dir else None,
            settle=not args.no_settle,
            cache_dir=Path(args.digest_cache) if args.digest_cache else None,
        )
        if args.cmd == "search":
            out = search_digest(conn, args.query, args.digest, args.project or "", args.limit)
        elif args.cmd == "get":
            out = get_symbol(conn, args.name, args.digest, args.project or "")
        elif args.cmd == "members":
            out = list_members(conn, args.class_or_module, args.project or "")
        elif args.cmd == "modules":
            out = list_modules(conn, args.digest, args.project or "")
        elif args.cmd == "validate":
            out = validate_symbol(conn, args.name, args.project or "")
        elif args.cmd == "devices":
            out = list_devices(conn, args.project or "")
        elif args.cmd == "sql":
            try:
                out = run_readonly_sql(conn, args.query, args.limit)
            except ValueError as e:
                out = {"ok": False, "error": str(e)}
        else:
            out = {"error": f"unknown cmd {args.cmd}"}
        json.dump(out, sys.stdout, indent=2)
        sys.stdout.write("\n")
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
