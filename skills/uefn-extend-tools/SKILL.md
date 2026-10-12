---
name: uefn-extend-tools
description: Add or change a CLIENT MCP tool in uefn-mcp (stdio server). Use when extending editor/compile/digest tools, registering a new server.tool, or deciding whether work belongs in this repo vs hosted VerseIsland.
---

# Extending client tools

This package is the **on-machine** MCP. New capabilities that need the live
UEFN editor, local logs, or local digest SQLite belong here. Knowledge /
corpus / metering / Vectorize belong in BiloxiStudios/VerseIsland and are
reached with `search_hosted_kb` / `call_hosted_mcp` — do not reimplement them.

## Decide CLIENT vs SERVER

| Put it here (CLIENT) | Do not put it here (SERVER) |
|----------------------|-----------------------------|
| Editor Python, CU bridge, compile `:1962` | Vectorize / hosted KB internals |
| Log parse, session diagnostics | Discord OpenAuth issuer, D1 metering |
| Local digest SQL | New hosted skill packs |
| Thin HTTP *client* to `/mcp` | A second MCP listen port (HTTP/SSE) |

If the tool would expose proprietary hosted prompts or corpus, stop. Document
the hosted tool name and call it remotely after OAuth.

## Recipe (one tool)

1. **Implement** a focused module under `src/` (see existing
   `src/get-project-info.js`, `src/digest-db.js`). Keep I/O injectable for tests.
2. **Register** in `src/server.js` with `server.tool(name, description, zod, handler)`.
   Description must say CLIENT vs REMOTE CLIENT.
3. **Classify** the name in [src/toolsets.js](../../src/toolsets.js) (`CORE_TOOLS`
   or a named group). Default connect only lists the always-on core.
4. **List** the name in `EXPECTED_TOOLS` in `scripts/smoke.js`.
5. **Test** — `test/<name>.test.js` or extend an existing file. Run
   `npm run test:unit` and `npm run smoke:offline`.
6. **Document** one row in [README.md](../../README.md) “MCP tools” and, if
   agents need a procedure, a skill under `skills/` (client-only).
7. **Do not** change `index.js` off `StdioServerTransport` unless a ticket
   explicitly adds opt-in Streamable HTTP server mode (VISL-440 gap).

Checklist script (prints the files to touch; optional `--check <toolName>`):

```bash
node skills/uefn-extend-tools/scripts/new-tool-checklist.mjs
node skills/uefn-extend-tools/scripts/new-tool-checklist.mjs --check query_digest_sql
```

## Patterns already in the tree

- Editor inject: build a Python snippet, `runEditorTool` / `run_editor_python`.
- Digest: spawn `client/local_digest_db.py` via `src/digest-db.js` — do not
  parse `*.digest.verse` in Node.
- Hosted: `callHostedMcp(tool, args)` only. No Vectorize import.
- Setup verification: extend `src/client-status.js` rather than a new daemon.

## Skills security

Client skills teach public editor tools. Do not vendor VerseIsland server
skills, Worker bind secrets, or Vectorize index names into this repo. Point
at `docs/UEFNMCP-SPLIT.md` on the hosted repo and at `search_hosted_kb`.

## References

- [AGENTS.md](../../AGENTS.md), [src/server.js](../../src/server.js)
- [scripts/smoke.js](../../scripts/smoke.js), [index.js](../../index.js)
- Hosted client: [src/hosted-mcp-client.js](../../src/hosted-mcp-client.js)
