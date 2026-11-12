---
name: uefn-scene-graph-perception
description: 43.10 experimental Scene Graph Perception (sight, hearing, touch). Cannot publish yet. Child of uefn-scene-building. Playbook only. Call get_skill('uefn-scene-graph-perception').
---

# Scene Graph Perception

**When to use:** before inventing 43.10 experimental Scene Graph Perception (sight, hearing, and touch). Child of `get_skill('uefn-scene-building')`. Islands that use it cannot publish yet.

Call hosted MCP tools `list_skills` / `get_skill('uefn-scene-graph-perception')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** The older `perception_trigger_device` is not this API. Parent context stays `get_skill('uefn-scene-building')`.
