---
name: uefn-production-workflow
description: Build and continue authorized UEFN production with milestone-based tests, actual screenshot delivery and practical blocker recovery. Load once when starting or resuming island work; does not override owner pauses.
---

# UEFN production workflow

Call `call_hosted_mcp` with `tool=get_skill` and `arguments={"id":"uefn-production-workflow"}`
(hosted `get_skill('uefn-production-workflow')`) for the full maintained playbook.
Do not invent parallel flows. Discover it through `list_skills` on that same
hosted connection. Do not add a second MCP server or copy the hosted playbook here.

Read the relevant guidance once per work session; refresh it when instructions
change. Preserve explicit owner pauses and other people's work. Production
guidance does not enable an external recovery timer or authorize public island
publication.
