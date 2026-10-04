---
name: uefn-audio
description: Set up and diagnose UEFN audio through uefn-mcp, routing MetaSound presets, distance attenuation, and Control Bus mixes to maintained audio subskills.
---

# UEFN audio

Use the existing uefn-mcp connection: client_status, hosted list_skills/search_hosted_kb for guidance, then list_toolsets and the relevant local tools. Inspect actual editor APIs before executing Python; do not create a parallel MCP server.

| Task | Workflow |
|---|---|
| Finite cues, loops, wave/pitch/volume overrides | [MetaSound presets](../uefn-metasounds/SKILL.md) |
| World sound near/far audibility and direction | [Distance attenuation](../uefn-audio-attenuation/SKILL.md) |
| Category volumes, ducking and listener mixes | [Control Buses and Audio Mixer](../uefn-audio-mixer/SKILL.md) |

Record source wave, duration/loop intent, actual plugin mount, playback transport, audience, spatial settings, modulation routing and exact affected packages. Resolve shared ownership before writes. Save affected packages and publish according to existing project authorization; these skills grant no additional session/publication authority. /Game in UEFN is shared Fortnite content, not the island mount.

Use run_editor_python for native work. A timeout can leave queued game-thread work alive: retain the receipt/job, inspect partial state and poll rather than replay creation. Preserve loaded edits and existing paths.

Keep evidence stages distinct: source, saved native defaults, Verse compile, registered validation, full cook/upload, audible client behavior and owner acceptance. Listen for gain, distance, completion, duck/release and privacy. Test two players independently for per-player audio/mixes; configuration is not listening proof.

UEFN-632 base (2026-10-04): existing-asset preset repair executed on UEFN 6.0; two Carnival assets passed registered Valkyrie validation. Other modes carry their own evidence levels in the child skills. This adds client-side recipes, not new MCP tools or hosted internals. Future agents can add tested native automation and import/music/troubleshooting children under this parent, retaining receipts and updating the relevant child rather than creating competing recipes.
