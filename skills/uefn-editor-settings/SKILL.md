---
name: uefn-editor-settings
description: Read and change UEFN editor preferences (periodic autosave, save on launch, automatically launch the client when testing) through typed, registry-gated tools instead of hand-editing the user INI or writing ad hoc Python. Use when someone asks to turn autosave off, stop or keep auto-launching the client, check what an editor preference is set to, or undo a preference change. Keeps the engine default, the running editor's value and the saved INI value apart. Local client skill; the editor-settings toolset is off by default.
---

# UEFN editor settings

**When to use:** "turn off autosave", "stop launching the client when I start a session", "what is save-on-launch set to?", "put my editor settings back", or before writing Python or editing `EditorPerProjectUserSettings.ini` by hand.

**What it does not do:** it does not save assets, levels or packages; it does not start or close an editor; it does not write any setting that is not registered; it does not push settings to other machines or users (studio profiles are planned, not built).

Enable the group first: `enable_toolset('editor-settings')`.

## Three values, never one

Every result keeps these apart:

| Value | Where it comes from |
|-------|---------------------|
| `engine_default` | What the engine ships, when known (`null` when undocumented) |
| `effective_live` | The running editor, read through the Python relay. `unavailable` when no editor is up; the tools never start one. |
| `persisted` | The user INI. Only the registered keys are read; nothing else in the file is returned. `not_set` means the editor falls back to its default. |

`drift` is set when live and persisted differ: either an unpersisted live change, or the INI was edited after the editor started.

## Registered settings (verified on UEFN 42.40)

| id | Section / class | Property | Live apply |
|----|-----------------|----------|------------|
| `autosave.periodic` | `/Script/UnrealEd.EditorLoadingSavingSettings` | `bAutoSaveEnable` | verified |
| `testing.save_on_launch` | `/Script/ValkyrieEditor.ValkyrieEditorConfig` | `bAutoSaveOnLaunch` | experimental |
| `testing.auto_launch_client` | `/Script/ValkyrieEditor.ValkyrieEditorConfig` | `bAutomaticallyLaunchClientWhenTesting` | experimental |

File observed on 42.40: `%LOCALAPPDATA%/UnrealEditorFortnite/Saved/Config/WindowsEditor/EditorPerProjectUserSettings.ini`. It is per user and shared by every project that user opens. Other UEFN versions or stock Unreal may use different files, sections or keys, so writes on an unverified version are refused unless `allow_unverified_version=true`.

Caveats to repeat to the user:

- **Autosave off** stops periodic autosave only. Packages can still be marked dirty when a level loads, and explicit saves still work.
- **Save on launch** is untested. Do not promise that turning it off skips saves the editor requires before a session can launch, or that unsaved changes reach the client.
- **Auto-launch client** is about launching the client only. A session that fails to connect or start is a different problem.

## Tools

- `editor_settings_list`: all registered settings, filtered by `query` / `category`. `discover=true` also lists reflected properties of the settings classes (names and types; values only for bool / int / float). Discovered properties are read-only until registered.
- `editor_settings_get`: one setting, with drift.
- `editor_settings_preview`: dry run. Writes nothing. Returns before/after, the exact INI diff, guard results, and `next.args` (with the preimage) for apply.
- `editor_settings_apply`: pass `next.args` from preview unchanged.
- `editor_settings_restore`: undo by `receipt_id`.

## Change a setting

1. `editor_settings_get` (or `list`) and report the three values, then continue.
2. Pick a mode:
   - `mode=ini` (default, persisted): the editor must be **closed**. A running editor can write its own copy of the INI when it exits and silently undo an external edit, so apply refuses while one is running. Pass `uefn_version` (for example `"42.40"`) because a closed editor cannot report it.
   - `mode=live` (running editor only, **not persisted**): needs the relay and the exact project open. Valkyrie settings need `allow_experimental_live=true` and are trusted only on readback.
3. `editor_settings_preview` with `project` and `patches: [{ setting, value }]`. Read `guards`; if `would_apply` is false, fix the blocker (close the editor, give the version, open the right project) instead of forcing it.
4. `editor_settings_apply` with `next.args`. It refuses a stale preimage (the INI changed after preview, or a value is not the expected one). It patches only the selected keys, keeps every other byte, writes a receipt and a full-file backup under `%LOCALAPPDATA%/uefn-mcp/editor-settings/receipts/`, reads the file back, and returns `rollback`.
5. INI changes take effect at the next editor start. After the user starts it, `editor_settings_get` should show the live value matching the persisted one.

## Undo

`editor_settings_restore` with the `receipt_id` and the same `project`. The default scoped restore puts back only the keys that receipt wrote, after checking they still hold the written values; `byte_identical_to_preimage` says whether the whole file matches its pre-apply hash. `use_full_backup=true` restores the full backup only if the INI has not changed since apply.

## Error codes

`unknown_setting`, `read_only`, `type_mismatch`, `project_required`, `project_mismatch`, `editor_running`, `editor_unreachable`, `version_mismatch`, `version_unknown`, `experimental_live`, `preimage_required`, `stale_preimage`, `duplicate_section`, `duplicate_key`, `unsupported_ini_syntax` (Unreal `+Key=` / `-Key=` array lines), `unsupported_encoding` (UTF-16 INI), `already_restored`.

## Adding a setting

Verify it on a real editor first: section, key, type, live read path, whether a live set sticks, and that the value survives an editor restart. Then add an entry to `src/editor-settings/registry.js` with the verified version and support levels, plus a test. Do not mark a setter `verified` from a readback alone.
