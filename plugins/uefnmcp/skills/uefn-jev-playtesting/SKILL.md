---
name: uefn-jev-playtesting
description: Compatibility pointer for callers using the former uefn-jev-playtesting skill name.
---

# Compatibility pointer: uefn-playtesting

Use the canonical [uefn-playtesting](../uefn-playtesting/SKILL.md) pointer and
`call_hosted_mcp({tool:"get_skill",arguments:{id:"uefn-playtesting"}})`.
The deprecated hosted ID resolves to `get_skill('uefn-playtesting')`, the same skill. This file defines no separate
workflow, provider choice or toolset. Use `playtest` for new run requests;
`run_playtest` remains a deprecated compatibility alias.
