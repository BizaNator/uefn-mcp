---
name: uefn-creator-publishing
description: Publish this island from Creator Portal — private version through release, IARC, media specs, and tags. Hosted aliases creator-portal, publish-island, iarc. Child of uefn-production-workflow. Child skill: uefn-upload-moderation-gate. Pointer to the hosted playbook. No CLIENT publish or upload tool. 43.10: Enable Control Rigs in Verse may fail to launch; experimental Perception and Loot Pool cannot publish yet. 43.11: Creator Portal can block publish with Experimental editor setting(s) even when every Experimental Access option is off. 43.12: errors.com.epicgames.cookplugin.heartbeattimeout (FORT-1206359, Unconfirmed, escalated by Epic) is an Epic-side cook/validation backend failure.
---

# Creator publishing

**When to use:** "publish this island", or before a Creator Portal private version through release, IARC, media specs, or tags. Hosted aliases `creator-portal`, `publish-island`, `iarc`. Child of `get_skill('uefn-production-workflow')`. Upload moderation is the child `get_skill('uefn-upload-moderation-gate')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-creator-publishing')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** No CLIENT publish tool. Do not invent a release or compliance flow.

**Publish / Project Size cook failure:** `errors.com.epicgames.cookplugin.cookfailure` is server-side. File an Epic bug with the cook job IDs. Not a local fix. Details: `get_skill('uefn-creator-publishing')` and `get_skill('uefn-performance-audit')`.

Linux server cook failures (Epic FORT-1201205, since 21 Nov 2026) show as cook.timeout / cookplugin.cookfailure / versebuildscripterror on linux-server-vm / ServerReadyForClientsTimeout / FailedToBuildManifestServer / 'Content Download Error #2', while client cooks and edit sessions work. Treat it as a likely Epic server-side problem: don't edit Verse or re-push repeatedly. Details: `get_skill('uefn-creator-publishing')`.

**Private version (FORT-1206359, Unconfirmed, escalated by Epic):** Private-version publish fails Verse validation with `errors.com.epicgames.cookplugin.heartbeattimeout` every time, even with no Verse errors in the editor (FORT-1206359, Unconfirmed, escalated by Epic). Epic-side cook/validation backend failure. Not caused by Verse code. Retry once and record the evidence. Do not edit Verse. Details: `get_skill('uefn-creator-publishing')` and `get_skill('uefn-epic-update-troubleshooting')`.

**43.12 Create Release:** `errors.com.epicgames.content-service.verse_validation_build_info_resolve_error` is a transient Epic content-service backend error, not a Verse compile or validation failure. Retry Create Release after a short wait. Do not edit Verse. Details: `get_skill('uefn-creator-publishing')`.

**43.10:** experimental Enable Control Rigs in Verse may fail to launch. Experimental Perception (`get_skill('uefn-scene-graph-perception')`, child of `get_skill('uefn-scene-building')`) and Loot Pool (`get_skill('uefn-loot-pools')`, child of `get_skill('uefn-inventory')`) cannot publish yet. `project_preflight` and doctor warn and do not block. Details: `get_skill('uefn-creator-publishing')` and `get_skill('uefn-epic-update-troubleshooting')`. **Creator Portal (FORT-1194342, Needs Triage):** since 43.00 an `event(t)` passed to `awaitable()` or `awaitable(true)` compiles locally and fails published validation. Use `awaitable(any)` or a matching type. `get_skill('uefn-verse-pitfalls')` and `get_skill('uefn-creator-publishing')`.

**43.11 Creator Portal:** the release check can fail with "Experimental editor setting(s)" even when every Experimental Access option is off. The message does not name a setting. `project_preflight` adds a warning on the `.uefnproject` and does not change `ok`. Doctor notes it and does not fail. Leave the options unchanged. Details: `get_skill('uefn-creator-publishing')` and `get_skill('uefn-epic-update-troubleshooting')`.
