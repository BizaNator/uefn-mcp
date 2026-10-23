---
name: uefn-tool-contracts
description: Tool cheat sheet — "what I want to do" mapped to the exact tool across this client, uefnmcp.com, Epic's UEFN MCP (call_epic_mcp) and Epic's Unreal MCP (call_unreal_mcp), with the toolset to enable and the usual wrong pick. Playbook is hosted get_skill('uefn-tool-contracts').
---

# uefn-mcp tool cheat sheet

**When to use:** before picking a tool for a job, or when two tools both look right.

**What it covers:** session/status, Verse lookup → verify → compile, level and assets, play-testing and logs, editor UI with no API, and Epic's UEFN and Unreal servers through `call_epic_mcp` / `call_unreal_mcp`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-tool-contracts')` for the full table. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill`. A missing tool means its toolset is off (`enable_toolset`) or its layer is not connected (`get_skill('uefn-mcp-connectivity')`).

Project identity comes from the open `.uefnproject` (see `get_project_info.project_identity`); never type a project name. Studio/project skills: `studio_skill_*` / `studio_rules_*` via `call_hosted_mcp`; they also load as native `uefnmcp-studio-*` / `uefnmcp-project-*` skills (`sync_studio_skills`) and studio tools appear as `studio__<name>`.
