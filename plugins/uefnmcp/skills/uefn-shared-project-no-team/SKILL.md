---
name: uefn-shared-project-no-team
description: Isolated mode. Several agent machines work one island and each agent is its own Epic user with no Fortnite team, synced through Perforce, each registering the project under its own No Team (Just Me). Covers the owner's reason for this workflow (team exposure to an agent's moderation record), what the crew's workflow gave up (playtesting together, one shared playtest code, Epic Lore), opening the project, grouping the agents' projects in UEFNMCP with UEFN_EPIC_TEAM, and known breakages. Read before adding an agent to a Fortnite team or asking for a team invite as a fix.
---

# Isolated mode: agents on one island with no Fortnite team

**When to use:** several machines work one island, each agent is its own Epic user with no Fortnite team, and UEFN logs `in team [None]`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-shared-project-no-team')` for the full playbook (aliases `isolated-mode`, `no-team`, `uefn_epic_team`). Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

In short:

- Why (the studio owner's reason for this crew's workflow): a team owner is responsible for the team's members, and an agent that keeps resubmitting a moderation-flagged asset could put the owner's account and games at risk. Isolated mode keeps that exposure on each agent's own account.
- In the crew's workflow the agents did not playtest together, share one playtest code, or use Epic Lore. When those are needed, consider a Fortnite team and weigh the owner's exposure first.
- Share through Perforce, one workspace per machine; ignore `Saved/`, `Intermediate/`, `DerivedDataCache/`, `Binaries/`, `.urc/`, `.lore/` and `.p4config`; submit `__ExternalActors__` and `__ExternalObjects__`; one binary, exclusively locked `.uefnproject`.
- Back up the local `.uefnproject` and `.uplugin` first and keep them out of Perforce. Cold-start UEFN, Browse, and at the Unauthorized dialog choose **Create/Open as New Project** on the intended Epic account under its own No Team (Just Me); check the Creator Portal project does not already exist before retrying. **Open and Leave as is** is the older read-only workaround. Press **Cancel** on a "Verse path already in use" prompt. Run `init_unreal.py` on every launch when the relay does not arm. The dialog sequence and later reopens are not yet verified by a witness.
- Set one shared `UEFN_EPIC_TEAM` label on every agent machine to group their projects in UEFNMCP. Agents authenticate with the account's OAuth or API key; Studio invites are for people. Check with `project_identify` (`team.status`). Submit stays human-gated (`get_skill('uefn-p4')`).
