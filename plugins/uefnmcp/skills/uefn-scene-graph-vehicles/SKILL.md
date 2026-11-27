---
name: uefn-scene-graph-vehicles
description: Use before designing a drivable or AI vehicle, street traffic, a road route, or a carnival-style ride as a Scene Graph runtime kit, and when a kit, horn, spacing, or far traffic ring misbehaves. Call hosted get_skill('uefn-scene-graph-vehicles') via the uefn-mcp client (call_hosted_mcp). Hosted aliases scene-graph-vehicles, sg-vehicles, ai-traffic. Playbook only.
---

# Scene Graph vehicles

**When to use:** custom-look vehicles, AI traffic, parked cars, and rides built as Scene Graph kits — assembly, drive logic, audio, wear and glass, far-mesh bakes, roads, and ride kits. Hosted aliases `scene-graph-vehicles`, `sg-vehicles`, and `ai-traffic`.

**What it does not do:** native Fortnite vehicle spawners stay `get_skill('uefn-level-scripting')` (aliases `sports-car-teleport`, `vehicle-spawner-teleport`, `assign-driver`). Parenting under `fort_vehicle`, and far meshes that vanish when a vehicle reaches them, stay `get_skill('uefn-scene-graph-kits')`. Prefabs, scene events, and LUF transforms stay `get_skill('uefn-scene-building')`. MetaSounds and attenuation stay `get_skill('uefn-audio')`. Drivers and riders stay `get_skill('uefn-characters')`.

Call hosted MCP tools `list_skills` / `get_skill('uefn-scene-graph-vehicles')` for the full playbook. Do not invent parallel flows.

**Known issue (no FORT number, Unconfirmed):** `TeleportTo` on a sports car or other vehicle spawner, or on the spawned `fort_vehicle`, then `AssignDriver` (Verse or a device binding) stays `get_skill('uefn-level-scripting')` (aliases `sports-car-teleport`, `vehicle-spawner-teleport`, `assign-driver`). `project_preflight` warns and does not change pass or fail.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.

**Playbook only.** No CLIENT tool. Scene writes stay the scene toolset (`author_scene_graph_entities`, `run_editor_python`). Confirm Verse with `search_digest` / `get_symbol` before writing code.
