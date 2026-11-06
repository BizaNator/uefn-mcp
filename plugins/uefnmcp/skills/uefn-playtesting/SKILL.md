---
name: uefn-playtesting
description: Use when reviewing UEFN or Fortnite captures with typed visual review, comparing approved references, running a bounded authorized playtest, or inspecting private run evidence and reports.
---

# Typed scene review and bounded playtesting

Read the hosted playbook through `call_hosted_mcp`:

```json
{"tool":"get_skill","arguments":{"id":"uefn-playtesting"}}
```

Call `list_skills` / `get_skill('uefn-playtesting')` if this pointer looks stale. Do not invent parallel flows.

Use `enable_toolset` with `id:"playtest"` for the local capture/review/runner tools.
The review service supplies typed observations; code selects inputs. Source and native/runtime
evidence stay separate from visual judgments. Existing owner authorization and
the current input-lane owner determine whether control mode is in scope.

Runnable client contracts: [PLAYTESTING-SUITE.md](../../../../docs/PLAYTESTING-SUITE.md).
The hosted playbook is authoritative for workflow; this file is only a pointer.
Use the existing login. Do not install a second hosted MCP entry or copy provider
keys onto this machine.
