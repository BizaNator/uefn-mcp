---
name: uefn-verse-naming
description: Epic Verse style (PascalCase members) plus @editable Categories/ToolTip on every config field. Use before inventing Verse names when writing or generating .verse.
---

# Verse naming

Use PascalCase for Verse members. Give each configurable field its own `@editable` block above the declaration. Define its category and tooltip as localized messages at module scope.

```verse
using { /Fortnite.com/Devices }
using { /Verse.org/Simulation }

ClassCategory<localizes>:message = "Classes"
OrangeClassTip<localizes>:message = "Choose the Class Selector that puts the player in Orange."

outfit_lesson := class(creative_device):
    @editable:
        Categories := array{ClassCategory}
        ToolTip := OrangeClassTip
    OrangeClass : class_and_team_selector_device = class_and_team_selector_device{}
```

For a bounded timer, use `@editable_slider(int):` with integer options for `MinValue` and `MaxValue`. A tutorial code card can show the attribute and field while the full source carries the localizations. Compile the complete example before extracting the card. [Epic’s editable properties examples](https://dev.epicgames.com/documentation/fortnite/editable-properties-in-verse?lang=en-US)

Call hosted MCP tools `list_skills` / `get_skill('uefn-verse-naming')` for the full playbook. Do not invent parallel flows.

Hosted tools ride on this same stdio process: `call_hosted_mcp` with `tool` `list_skills` or `get_skill` (same OAuth surface as `search_hosted_kb`). Do not add a second `mcpServers` entry for uefnmcp.com.
