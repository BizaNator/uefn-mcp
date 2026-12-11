---
name: uefn-console-playtest
description: Use when a playtest has to see or drive Fortnite on an Xbox or a PlayStation from a Windows PC (console stream capture, Xbox Remote Play, PS Remote Play, chiaki-ng, the virtual controller, the reviewed console action map).
---

# Console playtest from a Windows PC

Read the hosted playbook through `call_hosted_mcp`:

```json
{"tool":"get_skill","arguments":{"id":"uefn-console-playtest"}}
```

Call `list_skills` / `get_skill('uefn-console-playtest')` if this pointer looks stale.
Do not invent parallel flows.

The Xbox route (console:xbox, the native Xbox app window) is released for
capture and for control: bridge v11 accepts controller, click, key and text
input on Xbox shots, and playtest platform xbox with mode control sends
controller choices. Bulkshit Dragon's dragoncamp crew verified Xbox console
control with input in real-world use. PlayStation routes
(console:ps_remote_play, console:chiaki) are reserved by the bridge. Report
each route with the status word the hosted playbook gives it.

How to run an Xbox playtest:

1. Launch the Xbox app on the Windows PC, sign in, and start the console
   stream in a window.
2. Connect: `cu_screenshot` with `target: "xbox"` captures the Xbox app
   window and returns its shot ID and window identity.
3. Send input on that shot: `window_input` with a gamepad state, click, key
   or text, or `cu_click` on the shot.
4. For a scripted run, call `playtest` with `platform: "xbox"`,
   `source: "console:xbox"` and `mode: "control"`, and give controller
   choices such as `{"type":"controller","choice":"a_button","ms":600}`
   in the scenario. The built-in action map turns each choice into a
   controller report.

PC playtests stay `get_skill('uefn-playtesting')`. The report is
`get_skill('uefn-reports')`.
The hosted playbook is authoritative for workflow; this file is only a pointer.
