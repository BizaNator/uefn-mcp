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

The Xbox route (console:xbox) captures the app window. A client release with
the scoped bridge v10 update accepts controller, click, key and text from a
recent single-use shot with verified Xbox focus. Playtest mode control sends
typed controller choices only after identifying the Fortnite playtest screen.
DragonCamp witnessed Xbox input in field use. Report the installed version
and the evidence for the run. PlayStation routes remain reserved.

The `gamepad` action in `enable_toolset('playtest')` is a PC playtest input.
It plugs a virtual Xbox 360 controller in for each action, and it is not
evidence for a console route. A driver install or an administrator prompt
belongs to the host operator.

PC playtests stay `get_skill('uefn-playtesting')`. The report is
`get_skill('uefn-reports')`.
The hosted playbook is authoritative for workflow; this file is only a pointer.
