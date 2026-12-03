---
name: uefn-python-scripting
description: "Choose Epic programmatic scripting or Execute Python, including the 10 second sleep limit and the pre-v43 def run() change. Playbook is hosted get_skill('uefn-python-scripting'). Aliases python-scripting, programmatic-scripting, execute-python, exec-python, programmatictoolset, pythonscriptingtools."
---

# Python scripting with UEFN MCP

**When to use:** batching editor actions in one script, Epic ProgrammaticToolset, or PythonScriptingTools.execute_python. Hosted aliases: python-scripting, programmatic-scripting, execute-python, exec-python, programmatictoolset, pythonscriptingtools.

Call hosted MCP tools `list_skills` / `get_skill('uefn-python-scripting')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill`. Do not add a second `mcpServers` entry for uefnmcp.com.

**CLIENT:** `route_python_script` (read-only) chooses one tool call, programmatic scripting, or Execute Python. `read_epic_skill` reads bundled editor AgentSkill assets such as `Skill_PCGGraphGeneration` and does not write them. `call_epic_mcp` stays on 127.0.0.1:8010. `RunPCGInstantGraph` is a direct call. PCG workflows stay on `get_skill('uefn-production-loops')`. LLM session practice stays on `get_skill('epic-valkyrie-mcp')`.
Upcoming (v44.00, expected 5 Dec 2026, not shipped; aliases unreal-assistant, v44-unreal-assistant): Unreal Assistant runs Claude Code, Codex, Cursor, or OpenCode inside UEFN, with more Python APIs. Watch only. Not live. Do not compare them to editor tools. No client tool change. Details: get_skill('uefn-python-scripting').
