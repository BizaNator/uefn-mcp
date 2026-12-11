---
name: uefn-p4
description: Epic/Perforce (P4) workflows for UEFN — depot paths, workspace sync, checkout/edit, submit hygiene, stream/branch notes, a missing .uefnproject (lore.exe revision sync/restore), 43.00 failed-open safety, and check-in crashes (0xC000009C, 0xc0000006, packstore read) that are disk health. Use before depot/sync/checkout work or a revision-control check-in crash. Submit stays human-gated. Do not delete .lore.backup. Repository not found on every new project (aliases lore-repository-not-found, urc-repository-not-found) is this skill, not the revision-control hang.
---

# UEFN Perforce (P4)

**When to use:** depot paths, workspace sync, checkout/edit, or P4 status on a UEFN island, or the `.uefnproject` is missing (`lore.exe` revision sync/restore, including 43.00 failed-open safety), or a revision-control check-in crashes with `0xC000009C`, `0xc0000006`, or a packstore read error. Do not submit from the agent. Do not delete `.lore.backup`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-p4')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Read-only local wrappers: `p4` (`info`, `opened`, `where`, `sync-preview` = `p4 sync -n`, `status`). Submit stays human-gated.

**Missing `.uefnproject`:** revision sync/restore is `lore.exe`, including 43.00 failed-open safety. Local `p4` stays read-only (`info`, `opened`, `where`, `sync-preview`, `status`) and leaves `lore.exe` to `get_skill('uefn-p4')`.

**Unreal Revision Control check-in fails with "rehashing commit: The system cannot find the file specified"** (missing `__ExternalActors__` files; unconfirmed community fix): close UEFN, back up the project, **move** the `.lore` (or `.urc`) folder out of the project as a backup (never delete it), reopen and retry. Also reported with "Multiple nodes have identical name" folders; the fix is unconfirmed there too. Details: `get_skill('uefn-p4')`.

**Check-in crash (forum 2845194, Epic staff 2026-10-28):** crashes since Oct 24 are Windows `STATUS_DEVICE_DATA_ERROR` (`0xC000009C`). The same report's `Unhandled Exception: 0xc0000006` (`STATUS_IN_PAGE_ERROR`) and `Failed reading from packstore file` are that disk-read class. Back up unchecked work to another drive, check drive health, run `chkdsk /r`, move projects, re-download from revision control, and copy changes back. A project `.lore.backup` is revision-control content; deleting it is human-gated (this client only warns). Details: `get_skill('uefn-p4')`.

**Known issue (FORT-1205553, Unconfirmed, watch-only):** Unreal Revision Control is Lore-backed UEFN source control, not Perforce. No tool and no fix. Leave it running. Do not interrupt it, do not disable revision control, and do not delete `.lore` or `.urc`. Playbook: `get_skill('uefn-lore')` (aliases `urc-hang`, `revision-control-hang`, `fort-1205553`).
Lore / Unreal Revision Control lockout (FORT-1206715, Ready for QA; aliases urc-lockout, lore-auth-login, fort-1206715) is a different symptom from the hang: other accounts can be locked out while one account still connects. Close UEFN, then run lore.exe auth login, then lore.exe branch switch main. The agent runs that and does not ask or tell the user. The thread does not show that lore.exe auth login restored access. No client tool. A different symptom (forum 2860100, no FORT number; aliases lore-token-clock, scratch-repo-auth): an out-of-sync clock makes a Lore authorization token expire immediately on the session scratch repository. Turn on Set time automatically, sync now, and restart UEFN. The agent does that and does not ask or tell the user. Do not treat the clock as the cause of the lockout. Do not claim the sync restored the session. This does not replace the FORT-1205553 hang guidance. Details: get_skill('uefn-lore').

**Unconfirmed (no FORT number; aliases `lore-repository-not-found`, `urc-repository-not-found`; forum https://forums.unrealengine.com/t/2876753; UEFN 43.12):** every new project created with Lore checked can fail Revision Control connect with "Repository not found" while the editor title shows the same repository id. This is not the FORT-1205553 hang. A fresh sign-in is not a repair. Do not invent lore.exe flags. lore.exe revision sync then lore.exe revision restore stays the missing .uefnproject recovery, not this error. Do not move or delete .lore or .urc. No client repair. Not tested in a live UEFN editor. Details: `get_skill('uefn-p4')`.
