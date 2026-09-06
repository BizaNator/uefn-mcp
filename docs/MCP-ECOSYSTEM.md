# UEFN MCP Ecosystem — context, lineage & how they fit together

Written 2026-06-16 to settle "wait, how many Verse/UEFN MCPs do we have and why?"
so nobody has to reverse-engineer it again. If you're an agent assigned to work on
any of these, read this first.

**Current onboard:** [AGENTS.md](../AGENTS.md). This page is lineage. Hosted KB
is now VerseIsland (`https://uefnmcp.com/mcp`), not in-process verse-cortex.

## TL;DR
There is **one tool that became three**. The original `verse-mcp` (a monolith) was
**split** into:
- **`uefn-mcp`** — the **logs/build** half (this repo). *Active.*
- **`verse-cortex`** — the **knowledge/semantic-search** half (Qdrant vector DB). *Active.*
- **`verse-mcp`** — the original monolith. *Legacy / abandoned at the split (Feb 2026).*

Plus two supporting tools that are **not** MCPs: `verse-gen` (codegen CLI) and
`vscode-mcp` (third-party IDE bridge).

---

## The three MCPs

### 1. `uefn-mcp` — logs / build / runtime  *(ACTIVE)*
- **Repo:** https://github.com/BizaNator/uefn-mcp (private, `main`) — created 2026-06-16.
- **Local:** `C:\GameDev\tools\uefn-mcp`
- **Stack:** Node.js (ESM), `@modelcontextprotocol/sdk`, `zod`. stdio transport.
- **Registered in Claude Code as:** `uefn-mcp`
- **What it does:** on-machine build/compile/editor tool. Parses UEFN logs,
  compiles via `:1962`, injects editor Python, and **locally** indexes the
  install's `*.digest.verse` files into SQLite (VISL-277). Hosted KB/Vectorize
  is a remote HTTP client (`HOSTED_MCP_URL`, default `https://uefnmcp.com/mcp`), not in-process.
- **Tools:**
  - `get_verse_errors` — compile errors from the most recent Verse build.
  - `get_build_status` — pass/fail + counts.
  - `watch_build` — block until the next build finishes (tails the newest log).
  - `get_runtime_errors` — `LogVerse: Error/Warning` from newest editor **+** client log, deduped, source-attributed.
  - `get_session_diagnostics` — **concurrent multi-source playtest triage**: reads the newest file of every source (editor, client, launcher, revision-control, VSCode-plugin) and returns categorized `verse / crashes / disconnects / hitches` + a `likelyHang` flag (bad hitches + disconnect with no Verse error ⇒ probable server hang).
- **src:** `config.js` (sources + newest-file resolver), `log-parser.js`, `error-parser.js`, `build-watcher.js`.
- **Log path quirk:** UEFN rotates logs (`…/UnrealEditorFortnite.log` → `_2.log` → backups). Earlier versions hardcoded the first file and went stale; `config.js#resolveNewest` now picks newest by mtime.

### 2. `verse-cortex` — knowledge / semantic search  *(ACTIVE)*
- **Repo:** https://github.com/BizaNator/verse-cortex (private, `main`).
- **Local:** *not* under `C:\GameDev\tools` on this (Windows) box — it runs as a
  server; source/host is elsewhere (likely the Linux host). Confirm + record the
  path/host if you work on it.
- **Stack:** Python + **Qdrant** vector DB + a web crawler. Embeddings-based search.
- **Registered in Claude Code as:** `verse-cortex`
- **What it does:** indexes Verse source, the 3 API digests (Fortnite / Verse /
  UnrealEngine), and crawled Epic docs into Qdrant for semantic lookup.
- **Tools:** `search_verse_code`, `search_api_docs`, `search_epic_docs`,
  `search_all`, `get_verse_file`, `get_collection_stats`, `reindex_collection`,
  `crawl_epic_docs`, `crawl_status`, `update_epic_docs`, `fix_doc_links`, `health_check`.

### 3. `verse-mcp` — the original monolith  *(LEGACY)*
- **Repo:** https://github.com/BizaNator/verse-mcp (private, `main`). **Last push 2026-02-13** — untouched since the split.
- **Local:** no live working copy (a stale tree may exist; the active fork became `uefn-mcp`).
- **What it did:** BOTH halves in one — log/build parsing **and** API-digest
  reference + symbol validation, plus a `search_verse_cortex` bridge (the seam where
  the split was already happening).
- **Tools:** `get_verse_errors`, `get_build_status`, `watch_build`, `search_api`,
  `get_api_reference`, `validate_verse_symbol`, `list_api_modules`, `search_verse_cortex`.
- **src:** `config.js`, `digest-parser.js`.
- **Status:** superseded. Either **archive** it on GitHub or add a README banner
  pointing to `uefn-mcp` (logs) + `verse-cortex` (knowledge).

---

## Lineage — why it split
`verse-mcp` (Feb monolith) did everything and got unwieldy. It was refactored:
- the **knowledge** side (digests, symbol validation, doc/code search) outgrew an
  in-memory index → became **`verse-cortex`** (Qdrant, crawler, scalable). The
  monolith's `search_verse_cortex` tool is the visible hand-off.
- the **logs** side was rewritten into a focused tool → **`uefn-mcp`** (new `src/`
  layout, runtime-error + multi-source diagnostics), which simply **never got its
  own repo** until 2026-06-16 — the reason the local copy looked unrelated to the
  remote `verse-mcp`.

So: `verse-mcp` → `verse-cortex` + `uefn-mcp`. Your "there was only one" memory was
correct; it's now two maintained tools + one legacy.

---

## How they work together — the build-fix-rebuild loop
(See the project `Content/Verse/CLAUDE.md` for the canonical version.)
1. **RESEARCH** → `verse-cortex` (`search_api_docs` for "how do I call X", `search_verse_code` for "how did we do Y", `get_verse_file`).
2. **WRITE** → edit Verse; bulk/boilerplate via **`verse-gen`** (CLI).
3. **BUILD** → `uefn-mcp` `compile_project` (native Verse Workflow Server, no VS Code needed), or `Ctrl+Shift+B` in UEFN.
4. **CHECK** → `uefn-mcp` `get_build_status` / `get_verse_errors` (compile), then `get_runtime_errors` / `get_session_diagnostics` (runtime/playtest).
5. Loop until green + clean.

verse-cortex answers "what's correct," uefn-mcp answers "what broke," verse-gen
writes the repetitive parts. `compile_project` / `push_verse_changes` replace the
old vscode-mcp dependency — no VS Code required.

---

## Supporting tools (NOT MCPs)
- **`verse-gen`** — Python codegen CLI at `C:\GameDev\tools\verse-gen`. Generates
  Verse from JSON (tags, resources, wordlists, puppet clips, puppet rigs). Invoked
  via `python generate.py --type <type> --input … --output …`.
- **`vscode-mcp`** — *(legacy, optional)* third-party IDE bridge (LSP diagnostics,
  build trigger, symbol lookup). Build triggering is now replaced by `uefn-mcp`'s
  native `compile_project` / `push_verse_changes` tools. **Workspace path must use
  a lowercase drive letter** or the pipe won't connect if you still use it.

---

## Open items / for whoever's assigned
- **Archive or banner `verse-mcp`** (https://github.com/BizaNator/verse-mcp) on
  GitHub so it stops causing this confusion — add a README banner pointing to
  `uefn-mcp` (logs/build) + `verse-cortex` (knowledge). Ticket: UEFN-243.
- **verse-cortex** local path: `/opt/verse-cortex` on BRAINZ (Linux host). See
  that repo's `CLAUDE.md` for service management and crawler details.
- Decide whether `uefn-mcp` + `verse-cortex` (+ `verse-gen`) want a shared
  meta-README or a `BizaNator` org grouping.
