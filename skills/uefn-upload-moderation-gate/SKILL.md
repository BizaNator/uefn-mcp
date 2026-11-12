---
name: uefn-upload-moderation-gate
description: Stop re-uploading a UEFN project while Epic moderation has rejected assets in it. Use before every Launch Session, Push Changes, Upload Private Version (private code) or Launch Memory Calculation, after reading the Epic sanctions page, when an asset or upload is rejected (Alcohol & Drug, All Bets Are Off, Violence & Gore, Keep It on the Island ...), and when fixing flagged art. Local client skill; the moderation_gate tool is always on and the uploading tools call it first.
---

# Upload moderation gate

## Why

Epic moderates **every** upload of a UEFN project, private ones included: Launch Session, Push Changes, Upload
Private Version (private code), Launch Memory Calculation. Moderation is asynchronous. A rejection can arrive hours or
a day after the upload, and it appears only on the sanctions page
(https://safety.epicgames.com/sanctions-and-appeals/my-sanctions-and-appeals) and briefly in the editor of the
account that uploaded. Nothing stops the next upload: **every later upload that still contains the rejected asset
logs another sanction.** Agents that run memory tests and playtests many times a day can stack dozens of sanctions
on one texture in a week. Repeated sanctions can suspend an account's publishing and monetization agreements and
withhold payouts, even when the project was never published.

## Workflow

1. **Before any upload**: `moderation_gate` `action=check` must say PASS. The uploading tools run it for you (below).
2. **After uploading, and at least every 24 h while you upload**: open the sanctions page signed in as the
   uploading account, scroll to the bottom (rows load as you scroll), copy the page text, and run
   `moderation_gate` `action=sync` with `page_text` (or `page_path`). Rows for other projects are ignored; the
   project's module id is detected (or pass `module`). New rejections become `open`.
3. **On a rejection**: stop uploading (the gate already blocks), fix the art (change the pixels; renaming a flagged
   asset does not fix it), then `action=resolve` with `asset` and a `note` saying what changed. Resolve refuses
   while the file still has the rejected bytes.
4. `action=status` lists the ledger: `<island>/.uefn-mcp/moderation-ledger.json`.

**BLOCK when:** a rejection is open; a fixed asset (or its `renamed_to`) is back to the rejected MD5 (a revert, an old
sync, a re-copy); or the ledger was never synced or is older than `max_sync_age_hours` (24).
The rejected MD5 is the local file's when it is not newer than the verdict. If it changed since, pass the uploaded
bytes' digest with `rejected_md5`; `drop_digest` on resolve removes a wrongly recorded one (say why in `note`).

## Enforcement and what it cannot see

Gated in this client: `session_control` launch_session / push_changes / refresh_session, `push_verse_changes`
with `verseOnly=false`, `run_editor_python` code and `call_epic_mcp` calls that start a session, push changes,
upload a private version, run a memory calculation or publish (SessionToolset StartSession / PushChanges).
**Not hookable:** editor UI clicks (Launch Session button, Project > Launch Memory Calculation > Upload Private
Version), `cu_click` / `cu_hotkey`, and other tools. Run `action=check` by hand before those.
No ledger = gate not adopted: uploads pass with a note. `UEFN_MODERATION_GATE=strict` blocks without a ledger;
`UEFN_MODERATION_GATE=0` disables the gate (logged on stderr every time).
