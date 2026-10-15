---
name: uefn-digest-search
description: Search the local unified UEFN digest SQLite (Fortnite / Verse / UnrealEngine / Assets) with SQL exact lookup, and know that embedding/vector search over that same DB is not implemented here — semantic "how do I" goes to search_hosted_kb after OAuth. Use when an agent needs to verify a Verse symbol exists on THIS editor, run read-only SQL against digest.sqlite, or explain local vs hosted search.
---

# Local digest search (client)

Exact existence against **this machine’s** live `*.digest.verse` files. Built
on first use into one SQLite. Never packed. Never Vectorize.

**LOOKUP ORDER:** how-to / guides / pitfalls / UI / scene recipes / “find verse
example” / semantic questions → `search_hosted_kb` and/or `call_hosted_mcp`
(`list_skills` / `get_skill`) FIRST. This skill is the second hop: exact
existence / signature on THIS editor → `search_digest` / `get_symbol` / SQL.
Mutating editor / place / bind / compile → local tools. Concept / theme / GDD
→ hosted skill uefn-concept-mode then list_agent_types / write_design_doc via
call_hosted_mcp; persist with write_project_doc. Do not invent Verse
APIs or playbooks from training data when hosted tools exist.

Canon in every response: *the digest says what EXISTS; the compiler says how
to SPELL it.* A miss is not proof of absence.

## Same DB, two search kinds

| Kind | Status in this repo | How |
|------|---------------------|-----|
| SQL / substring | **Implemented** | `search_digest`, `get_symbol`, `query_digest_sql`, `client/local_digest_db.py` |
| Embedding / vector over that SQLite | **Not implemented** | No embedding column, no vec0/FTS table. Do not invent one in a hurry. |
| Semantic “how do I” | **Hosted** | `search_hosted_kb` → VerseIsland Vectorize. OAuth once. |

Intended later (gap, not a promise): if local vectors land, they belong in
**this same** `digest.sqlite` (or a sidecar next to it), rebuilt from the
same four digests — not a second corpus and not a packed model.

## Digests (unified Epic / Unreal / Fortnite / Assets)

| Digest | Clock | Typical path |
|--------|--------|----------------|
| `Fortnite.digest.verse` | UEFN update (cold) | Prefer `…\VerseProject\<P>\Digests\BuiltIn\Fortnite\Fortnite.digest.verse`. Legacy `…\<P>\Fortnite\…` can lag a release. |
| `Verse.digest.verse` | UEFN update (cold) | same BuiltIn tree |
| `UnrealEngine.digest.verse` | UEFN update (cold) | same BuiltIn tree |
| `Assets.digest.verse` | asset import / Scene Graph (hot, **per project**) | `…\VerseProject\<P>\<P>-Assets\Assets.digest.verse` |

Never read `<P>-Published-Assets` (permanent blank). Hash-settle before parse.

Fortnite / Verse / UnrealEngine also refresh from `GET /digest/latest` in the background. The check does not block startup. A bad download keeps the previous files. `client_status.digestSync.health_check` and `digestSync.get_snapshot` report the applied version, sha256, size, and `published_at`. Assets stay on this machine. Opt out: `UEFN_DIGEST_SYNC=0`.

A Verse-only `compile_project` does **not** regenerate `Assets.digest.verse`. `reindex_digests` re-ingests whatever file is on disk; `assets.unchanged` after compile is expected.

Env: `UEFN_DIGEST_DIR`, `UEFN_PROJECT_NAME`, `UEFN_DIGEST_DB` (default
`%LOCALAPPDATA%\uefn-mcp\digest.sqlite`), `UEFN_DIGEST_PYTHON`.

Schema (authoritative in `client/local_digest_db.py`):

```sql
-- members: digest, project, fqn, name, kind, parent, signature, source_path, build_label
-- meta:    digest, project, source_path, build_label, content_hash, member_count, indexed_at
```

## MCP tools (this stdio server)

- `search_digest` — LIKE on name / fqn / signature
- `get_symbol` / `list_members` / `list_modules` / `validate_symbol` / `list_devices`
- `query_digest_sql` — one read-only `SELECT` / `WITH` / `EXPLAIN` / limited `PRAGMA`
- `reindex_digests` — rebuild `digest.sqlite` from the live files (hash no-op when unchanged). Also runs after a successful `compile_project` / `watch_build`. Read tools lazy-index when a source hash has drifted.

## Scripts

From repo root (Node wrapper → the same Python):

```bash
node skills/uefn-digest-search/scripts/digest.mjs search button_device --limit 10
node skills/uefn-digest-search/scripts/digest.mjs get button_device
node skills/uefn-digest-search/scripts/digest.mjs sql "SELECT digest, name, kind FROM members WHERE name LIKE '%button%' LIMIT 10"
node skills/uefn-digest-search/scripts/digest.mjs discover
```

Direct:

```bash
python client/local_digest_db.py --project MyIsland search button_device
python client/local_digest_db.py sql "SELECT COUNT(*) AS n FROM members"
```

Writes (`DELETE`, `INSERT`, `UPDATE`) are refused by the `sql` command.

## Hosted vector (not this DB) — DEFAULT first hop for how-to

After Connect/OAuth ([uefn-mcp-setup](../uefn-mcp-setup/SKILL.md)):

- `search_hosted_kb` — DEFAULT first hop for how-to / examples / skills
- `call_hosted_mcp` — `list_skills` / `get_skill` and other hosted tools

Do not implement Vectorize, do not ship hosted skills, do not add a second
`mcpServers` remote entry. See VerseIsland `docs/UEFNMCP-SPLIT.md`.

## References

- `client/local_digest_db.py`, `src/digest-db.js`, `src/server.js` (digest tools)
- [AGENTS.md](../../AGENTS.md), [README.md](../../README.md) (Local digest search)
- Tests: `test/digest-db.test.js`
