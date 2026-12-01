---
name: uefn-mcp-connectivity
description: Load FIRST when anything is not connecting — install, setup, update, a dead Python relay or computer-use bridge, a relay game-thread timeout, the editor seems hung, a LAN or Tailscale agent refused, Epic's UEFN MCP not answering, a client sign-in, or panels not rendering. Playbook is hosted get_skill('uefn-mcp-connectivity') with children uefn-mcp-install, uefn-mcp-clients, uefn-mcp-network.
---

# uefn-mcp connectivity and troubleshooting

**When to use:** something does not connect, or an agent does not know which layer a tool lives in.

**What it covers:** the three layers — this client on the editor PC (Node MCP, Python relay `127.0.0.1:8765`, computer-use bridge `127.0.0.1:8766`, LAN endpoint `http://<editor-pc>:8767/mcp`), the hosted uefnmcp.com cloud, and Epic's UEFN MCP (loopback, setup uses `127.0.0.1:8010/mcp`, reached remotely through `call_epic_mcp`) — plus a symptom → check → fix tree for each.

Call hosted MCP tools `list_skills` / `get_skill('uefn-mcp-connectivity')` for the full playbook. Do not invent parallel flows. Children: `get_skill('uefn-mcp-install')`, `get_skill('uefn-mcp-clients')` (Claude, Codex, panels), `get_skill('uefn-mcp-network')` (LAN, Tailscale), and `get_skill('epic-valkyrie-mcp')` (Epic setup).

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill`. Do not add a second `mcpServers` entry for uefnmcp.com.

**If hosted is unreachable:** run `client_status`, then `npm run doctor` in the client checkout. Fix each `[FAIL]` line. The full local install notes are in [uefn-mcp-setup](../uefn-mcp-setup/SKILL.md).

**`:8765` dead but `:1962` alive on UEFN 42.x with UEFN MCP Toolsets on:** Epic FORT-1143572 skips the project's `init_unreal.py` (fix targeted for 43.00). doctor says `toolsets-startup`; the per-launch workaround is in [uefn-mcp-setup](../uefn-mcp-setup/SKILL.md) section 6.

**Which tool for which job:** `get_skill('uefn-tool-contracts')`.

**Relay game-thread timeout, or the editor seems hung:** `get_editor_dialogs` (ui), then `get_skill('uefn-editor-dialogs')`. Never Continue or save on Verse Build / Validation Errors.

**UEFN crashes ~1 s after a SUCCESS `BuildAll` sent through Epic's MCP:** Epic FORT-1174293 (Closed as Fixed Oct 21, 2026; update UEFN first), not a compile or connection failure. Details: `get_skill('epic-valkyrie-mcp')`.

**UEFN 43.12 crash during `VerseToolset.BuildAll` (FORT-1205554, Unconfirmed):** an `EXCEPTION_ACCESS_VIOLATION`, not a connection failure. `parse_editor_crash`, then perform the recovery. The agent never asks or tells the user. Details: `get_skill('epic-valkyrie-mcp')`.
