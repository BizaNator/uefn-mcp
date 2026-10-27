---
name: uefn-p4
description: Epic/Perforce (P4) workflows for UEFN — depot paths, workspace sync, checkout/edit, submit hygiene, stream/branch notes, a missing .uefnproject (lore.exe revision sync/restore), 43.00 failed-open safety, and the 42.40 lore check-in crash (0xc0000006). Use before depot/sync/checkout work. Submit stays human-gated.
---

# UEFN Perforce (P4)

**When to use:** depot paths, workspace sync, checkout/edit, or P4 status on a UEFN island, or the `.uefnproject` is missing (`lore.exe` revision sync/restore, including 43.00 failed-open safety). Do not submit from the agent.

Call hosted MCP tools `list_skills` / `get_skill('uefn-p4')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

Read-only local wrappers: `p4` (`info`, `opened`, `where`, `sync-preview` = `p4 sync -n`, `status`). Submit stays human-gated.

**Missing `.uefnproject`:** revision sync/restore is `lore.exe`, including 43.00 failed-open safety. Local `p4` stays read-only (`info`, `opened`, `where`, `sync-preview`, `status`) and leaves `lore.exe` to `get_skill('uefn-p4')`.

**Unreal Revision Control check-in fails with "rehashing commit: The system cannot find the file specified"** (missing `__ExternalActors__` files; unconfirmed community fix): close UEFN, back up the project, **move** the `.lore` (or `.urc`) folder out of the project as a backup (never delete it), reopen and retry. Also reported with "Multiple nodes have identical name" folders; the fix is unconfirmed there too. Details: `get_skill('uefn-p4')`.

**42.40 Lore check-in crash (0xc0000006 in lore):** no Epic ticket and no confirmed fix. Reinstall, cache clear, deleting `.lore`/`.urc`, and `lores://`→`grpcs://` did not help — do not delete the revision folder. Zip Logs/Crashes and share with Epic on the thread. Details: `get_skill('uefn-p4')`.
