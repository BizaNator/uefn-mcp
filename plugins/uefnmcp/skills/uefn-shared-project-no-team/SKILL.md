---
name: uefn-shared-project-no-team
description: Several agent PCs on one island when the seats are not in a Creator Portal team (Perforce crew, jam crew, contractors). Set one shared UEFN_EPIC_TEAM label on every seat, have the Studio owner invite each seat's account, share the project through Perforce while each machine keeps its own local project binding, open with "Open and Leave as is", and fix the known breakages. Read before asking for a Creator Portal team invite as a fix.
---

# Several agent PCs on one island without a UEFN team

**When to use:** several machines work one island and UEFN logs `in team [None]` for it, because the seats are not in a Creator Portal team.

Call hosted MCP tools `list_skills` / `get_skill('uefn-shared-project-no-team')` for the full playbook (aliases `no-team`, `hot-set`, `uefn_epic_team`). Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

In short:

- Group the seats (recommended; the HOT SET crew had no group, which made organizing harder). Use a Creator Portal team where the seats can join one. Otherwise set `UEFN_EPIC_TEAM` (and optionally `UEFN_EPIC_TEAM_NAME`) to one shared label on every seat. The label groups projects inside a Studio the seat's account already owns or edits. It never adds an account to a Studio. The Studio owner invites each seat's account. Check with `project_identify` (`team.status`).
- Share through Perforce, one workspace per machine. Ignore `Saved/`, `Intermediate/`, `DerivedDataCache/`, `Binaries/`, `.urc/`, `.lore/` and `.p4config`. Submit `__ExternalActors__` and `__ExternalObjects__`. One `.uefnproject` in the depot, binary with an exclusive lock. Each machine keeps its own local project binding and never submits it.
- Cold-start UEFN, Browse, pick the synced `.uefnproject`, choose **Open and Leave as is**, and press **Cancel** on a "Verse path already in use" prompt.
- Run `init_unreal.py` on every launch when the relay does not arm. Submit stays human-gated (`get_skill('uefn-p4')`).
