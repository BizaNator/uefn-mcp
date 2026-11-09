---
name: uefn-epic-update-troubleshooting
description: "Find why a Fortnite or UEFN update will not install before closing or reinstalling anything. Use when the Epic Games Launcher says an app is still running, an update fails or loops, UEFN will not update, a Verse path is `_` after a Creative 1.0 to UEFN conversion (FORT-1179564; no tool, do not rewrite the path), or a portrait thumbnail must be 3:4 (1440×1920) before upload, or publish is blocked by in-island transaction errors or a module that exceeded the expected processing time (FORT-1181959), or UEFN fails with Failed to open descriptor file FortniteGame.uproject because Fortnite_Studio installed with no components (FORT-1152398; doctor check fortnite-studio-components; get_skill('fortnite-studio-components')). Playbook is hosted get_skill('uefn-epic-update-troubleshooting'). CLIENT tool epic_update_state."
---

# Fortnite / UEFN update troubleshooting
**When to use:** the Epic Games Launcher says Fortnite or UEFN is still running, an update fails or loops, or UEFN will not update while Fortnite looks fine, a Verse path is `_` after a Creative 1.0 to UEFN conversion (FORT-1179564; no tool, do not rewrite the path), or a portrait thumbnail must be 3:4 (1440×1920) before upload, or publish is blocked by in-island transaction errors or a module that exceeded the expected processing time (FORT-1181959), or UEFN fails with Failed to open descriptor file FortniteGame.uproject because Fortnite_Studio installed with no components (FORT-1152398; doctor check `fortnite-studio-components`; `get_skill('fortnite-studio-components')`). Publish this island (Creator Portal, IARC; aliases creator-portal, publish-island, iarc) → `get_skill('uefn-creator-publishing')`.

**What it does:** `epic_update_state` reads launcher processes, self-update state, install records, alerts, and the newest install-helper verification. Doctor check `fortnite-studio-components` reads the launcher log and the Fortnite_Studio manifest .item and writes nothing. The hosted playbook maps that snapshot to the smallest fix. Empty Fortnite_Studio components (FORT-1152398): `get_skill('fortnite-studio-components')`.

**Scope:** the snapshot stops no process and writes no file. Closing processes and finishing both installs stays in [docs/UEFN-EPIC-UPDATE-RECOVERY.md](../../docs/UEFN-EPIC-UPDATE-RECOVERY.md). This file is a pointer. Signatures and fixes are hosted.

Call hosted MCP tools `list_skills` / `get_skill('uefn-epic-update-troubleshooting')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**CLIENT tool:** `enable_toolset('epic-update')` then `epic_update_state`. It runs `skills/uefn-epic-update-troubleshooting/scripts/Get-EpicUpdateState.ps1` and returns the text. Optional `userProfile` is the desktop user's profile when this process is session 0. The same script from a shell:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File skills\uefn-epic-update-troubleshooting\scripts\Get-EpicUpdateState.ps1
```

**42.40 session launch or publish fails:** a session launch stuck at the versioning stage, or redirector validation errors on publish, were marked resolved by Epic on Oct 22, 2026. Only if a symptom returns: close UEFN, delete `%LOCALAPPDATA%\UnrealEditorFortnite\Intermediate\ValkyrieUploadTemp`, restart UEFN. **UEFN exits silently on launch, `tbb12.dll` missing (FORT-1179005, Unconfirmed):** no workaround yet; run Verify, never copy in a DLL from elsewhere. Details: `get_skill('uefn-epic-update-troubleshooting')`.
**Pak error after the new Epic Games Launcher (FORT-1175043, Unconfirmed):** session launch shows a pak error, or UEFN crashes with `Corrupt pak index … pakChunkEarly-WindowsClient.pak`. Community workarounds: start Fortnite first, then launch the session; or uninstall the new launcher, use the old one and Verify. Never edit pak files. Details: `get_skill('uefn-epic-update-troubleshooting')`.
**42.40 publish requirement (from Oct 22, 2026):** portrait thumbnails at 3:4 (1440×1920), landscape thumbnails and a transparent logo are required to publish or update an island. The Creator Portal best-practices flag on a landscape thumbnail can change on re-upload or refresh of the same image (one report, no ticket), so one flag is not proof the art is wrong. Details: `get_skill('uefn-epic-update-troubleshooting')`.
**FORT-1179564 (Unconfirmed):** Verse path `_` is a Creative 1.0 to UEFN conversion sync failure. No tool; do not rewrite the path. Details: `get_skill('uefn-epic-update-troubleshooting')`.
**In-Island Transactions (FORT-1181959):** Stuck In-Island Transactions check (Epic FORT-1181959): upload a new private version and rerun the memory check; versions uploaded during the outage are not reprocessed. Do not delete transactions or change Verse. Details: `get_skill('uefn-epic-update-troubleshooting')`.
**linux-server-vm cook / product discovery pending:** a published or private version whose log contains `linux-server-vm` together with `errors.com.epicgames.content-service.cook_failure`, `errors.com.epicgames.cookplugin.cookfailure`, or `ContentBeaconV2.FailedToBuildManifestServer` (Matchmaking Error 1.7 alone is not this), or `publishing_with_product_discovery_pending` together with "Module has exceeded the expected processing time" when the in-island transaction string is absent. Details: `get_skill('uefn-epic-update-troubleshooting')`.
