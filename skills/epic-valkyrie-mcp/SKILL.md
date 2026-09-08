---
name: epic-valkyrie-mcp
description: Use Epic's built-in UEFN MCP server (the Valkyrie toolsets, shipped in Fortnite Ecosystem v42.00) alongside uefn-mcp — connecting it past the port trap, wiring Verse @editable references, editing UMG widget trees, and driving pushes/playtests. Use when an agent needs editor capabilities uefn-mcp does not provide, or when Epic's MCP returns 500s.
---

# Epic's built-in UEFN MCP (Valkyrie toolsets)

Epic shipped an MCP server **inside UEFN** in Fortnite Ecosystem **v42.00 (2026-08-20)**.
It is complementary to uefn-mcp, not a replacement — see "Which server for which job" below.

Everything here was measured on a live project (RinProject_16_VI, CL ++Fortnite+Release-42.00),
2026-08-24/26. Capability claims on an experimental surface are time-sensitive; re-verify
before relying on them.

---

## 1. Enabling and connecting

**Project Settings → Beta Access → UEFN MCP Toolset.** Built in; no plugin install. Writes
`toolsets: {bEnableToolsetsForProject: true}` into the `.uefnproject` `dataSets/experimental`
block. `client\setup.ps1 -ProjectPath` sets that same flag (and merge-writes `uefn-epic`
into the island `.mcp.json`). **Requires a full editor relaunch** — project settings are
read at load.

### THE PORT TRAP — budget a day if you miss this

The server defaults to **port 8000**, which is a popular port. On our box the Adobe
Illustrator MCP (`adobe_mcp.illustrator`) holds it from boot.

When the port is taken, the editor logs:

    LogModelContextProtocol: Starting MCP server on port 8000

...and **logs no bind failure**. The log looks healthy. Every request then returns
`500 Internal Server Error`, because you are talking to whatever else owns the port.

**Diagnose by ownership, never by the editor log:**

    netstat -ano | grep LISTENING | grep ":8000 "
    # then check the owning PID's command line - it should be the editor

**The `-ModelContextProtocolPort=N` command-line flag DOES NOT WORK.** Verified with the
flag present in the editor's own argv while the log still bound 8000. The editor **setting
overrides the command line.**

**The fix is the Editor Preferences INI, not the command line.** Setup and
`launch_editor` merge-write:

    %LOCALAPPDATA%\UnrealEditorFortnite\Saved\Config\WindowsEditor\EditorPerProjectUserSettings.ini

    [/Script/ModelContextProtocolEngine.ModelContextProtocolSettings]
    ServerUrlPath=/mcp
    ServerPortNumber=8010
    bAutoStartServer=False
    bEnableToolSearch=True

Those four keys match island `.mcp.json` `uefn-epic.url` (port + path). Other
keys in the section stay. Apply happens on `print-mcp-config --write` /
`setup.ps1 -ProjectPath`, and again in `relaunch_editor.ps1` **after kill and
before start** (a running editor's GConfig can overwrite a live write on exit).
The UI path is the same data: Editor Preferences → Plugins → Model Context
Protocol. Do not set it by hand unless you are overriding on purpose.

Relaunch, then verify with a real handshake:

    curl -sS -X POST http://127.0.0.1:8010/mcp \
      -H "Content-Type: application/json" \
      -H "Accept: application/json, text/event-stream" \
      -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1"}}}'

A JSON-RPC result plus an `Mcp-Session-Id` response header means the editor owns the port.

Register it alongside uefn-mcp. `install.ps1 -ProjectPath` / `setup.ps1 -ProjectPath`
merge-write this into `<island>/.mcp.json` and `<island>/.cursor/mcp.json`
(default URL below; override `-EpicMcpUrl`). Do not invent a bind — match the
editor preference. Port 8000 is the trap; **8010 is the documented default**.

    // .mcp.json  (also .cursor/mcp.json — same JSON)
    "uefn-epic": { "type": "http", "url": "http://127.0.0.1:8010/mcp" }

---

## 2. API shape: 3 meta-tools, not 200 flat tools

    list_toolsets       enumerate all toolsets (29 in v42.00)
    describe_toolset    tool names, descriptions and input schemas for ONE toolset
    call_tool           invoke; pass toolset_name for a toolset tool

A tool-search pattern. **`describe_toolset` responses are large** — UMGToolSet is ~60KB.
Budget for it or grep the persisted result rather than reading it inline.

Objects are passed everywhere as `{"refPath": "<soft path string>"}`, and returned pointers
feed straight back into other tools.

---

## 3. Wiring a Verse `@editable` — the big one

Setting a Verse `@editable` object reference was previously impossible from the editor
Python API. It is now scriptable, but **not** the obvious way.

`DeviceToolset.SetDeviceProperty` DOES see `@editable`s (camelCase, e.g. `surgeButton`), and
scalars work directly:

    SetDeviceProperty(device, "barMax", "400")     # ints/floats: fine

But passing an actor path to an object-typed `@editable` fails:

    "<actor path> is not valid button_device for property '__verse_0xHASH_SurgeButton'"

**Because the `@editable` is an INSTANCED SUBOBJECT, not a pointer.** Its only field is
`savedActor`. The working pattern:

    ObjectTools.set_properties
      instance: ".../VerseDevice_C_UAID_xxx.<verse_device>_0.__verse_0xHASH_<PropName>"
      values:   {"savedActor":{"refPath":".../Device_Button_V2_C_UAID_yyy"}}
      -> true

### How to find the mangled name

1. `DeviceToolset.ListDeviceProperties(device)` → every `@editable` in camelCase.
2. `DeviceToolset.GetDeviceProperties(device, ["surgeButton"])` → returns **the property's
   own refPath**, which contains the `__verse_0xHASH_Name` form. It does NOT return the
   target — that misleads at first read.
3. `ObjectTools.list_properties(<subobject>)` → confirms the single `savedActor` field.

**Read an ALREADY-WIRED `@editable` first and copy its shape.** That is what cracked this.

Verify independently through uefn-mcp's Python relay:

    inner = unreal.find_object(hud_actor, "<verse_device>_0")
    prop  = unreal.find_object(inner, "__verse_0xHASH_SurgeButton")
    prop.get_editor_property("savedActor").get_actor_label()

### Known limit

**Nested Verse structs inside an array do NOT read.** For `shop_entry_5` inside
`[]shop_entry`, `list_properties` reports `cost` but `get_properties` refuses it. Workaround:
add a `Print()` to the Verse and read the value at runtime from the editor log.

### Also in DeviceToolset

    PlaceDevice          place a device asset at a transform (returns its refPath)
    ListDeviceAssets     find asset paths by name filter (flags bIsVerseDevice)
    GetDeviceProperties / ListDeviceProperties
    AddEventBinding / RemoveEventBinding / ListEventBindings / GetBindingOptions

Prefer `PlaceDevice` over raw actor spawning — it goes through the device factory.

---

### CORRECTION (2026-09): the WRITE does not need Epic's MCP

`savedActor` can be set through uefn-mcp's plain Python relay:

    inner = unreal.find_object(None, f"{ACTOR_PATH}.{verse_class}_0")
    prop  = unreal.find_object(inner, "__verse_0x4E42AABD_StartButton")
    prop.set_editor_property("savedActor", target_actor)

Epic's MCP is needed only to **discover** the mangled `__verse_0xHASH_Name`. Seven `@editable`s
on a freshly placed device were wired this way in one pass, verified by reading each
`savedActor` back and checking its CLASS.

**Verse-device-typed properties behave differently again.** For a property typed as another Verse
device (`bank : ember_bank_device`), `GetDeviceProperties` returns the **target** object path, not
the property path — the opposite of actor-typed properties, and easy to misread as "already
wired" or "wired to the wrong thing". Assign the other device's inner object
(`ember_bank_device_0`) directly; there is no `savedActor` hop.

**A Verse device actor's internal class name is `Device_Volume_C_UAID_...`** because Verse devices
are built on a volume base. A path that appears to point into a volume device is really pointing
into your Verse device. Do not "fix" it.

## 4a. Driving Epic's MCP over raw HTTP when the client is disconnected

The MCP *client* dropping does not mean the server is gone. The editor keeps serving on its port,
and it is reachable with curl — which rescued a whole wiring session.

    # 1. handshake; keep the session id
    SID=$(curl -sS -D - -o /dev/null -X POST http://127.0.0.1:8010/mcp       -H "Content-Type: application/json"       -H "Accept: application/json, text/event-stream"       -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1"}}}'       | grep -i "^Mcp-Session-Id:" | tr -d '' | awk '{print $2}')

    # 2. REQUIRED - the server ignores tool calls until this arrives
    curl -sS -X POST http://127.0.0.1:8010/mcp -H "Content-Type: application/json"       -H "Accept: application/json, text/event-stream" -H "Mcp-Session-Id: $SID"       -d '{"jsonrpc":"2.0","method":"notifications/initialized"}'

    # 3. any toolset tool, wrapped in call_tool
    {"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"call_tool",
     "arguments":{"toolset_name":"ValkyrieToolset.DeviceToolset",
                  "tool_name":"GetDeviceProperties",
                  "arguments":{"device":{"refPath":"..."},"propertyNames":["startButton"]}}}}

Notes that cost time:

- **Send `notifications/initialized`** or tool calls are ignored.
- Responses are **double-escaped JSON in a text block**. For a mangled name, skip parsing:
  `grep -o "__verse_0x[0-9A-F]*_[A-Za-z]*"`.
- Write request bodies with `--data-binary @file` from a directory you own. Git Bash `/tmp` is
  **not** visible to Windows Python, so a file written there cannot be read back by a Python
  helper — a silent `FileNotFoundError` in an otherwise working pipeline.

## 4. UMGToolSet — the WidgetTree wall is gone

`WidgetTree` is a protected property in the editor Python API, so widgets could be inspected
but never created or rearranged. UMGToolSet removes that:

    GetWidgets              full tree: parent, slot, class, name, bIsVariable
    AddWidget / RemoveWidget / MoveWidget / RenameWidget / WrapWidgets
    ReplaceWidgetWithChild / ReplaceWidgetWithTemplate / ReplaceWidgetWithNamedSlot
    SetNamedSlotContent / GetNamedSlots
    CreateWidgetBlueprint / CompileWidgetBlueprint
    GetWidgetDescription / GetWidgetClassInfo / ListWidgetClasses / ListWidgetBlueprints

**Its documented workflow is not optional:** always `ObjectTools.list_properties(widget)`
FIRST, then `get_properties` / `set_properties` with those exact names. Property names vary
per widget class and cannot be guessed; skipping the list step makes `set_properties`
silently do nothing.

`CompileWidgetBlueprint` **saves the asset**, so a dirty-package check right afterwards
returns empty. Confirm by asset size/mtime on disk instead.

### READ THE TREE BEFORE THE BINDINGS

A widget showing a stale value was chased through the shop, the bank and the MVVM binding
system before `GetWidgets` revealed the actual cause: the card had **two** stacked currency
rows, and the visible one had no binding at all. A missing binding on a widget you did not
know existed looks exactly like a broken binding on the widget you did.

### MVVM gotcha

`SourcePath=(Paths=, Source=None)` **is normal** when a binding uses a conversion function —
the source is bound to the function's arguments, not to `SourcePath`. Do not read that as
"unbound". Compare against a binding you know works before concluding anything.

**Bindings bind PROPERTIES, not EVENTS.** No binding can play a UMG animation; there is no
"play animation" destination. Verse cannot play one either — a Verse widget class exposes
only its variables, and `/Fortnite.com/Animation/PlayAnimation` is for `fort_character`, not
UMG. Driving an animation from gameplay needs either a Blueprint-side conversion-function
side effect, or a plain property (opacity, transform angle) ramped from Verse.

---

## 5. SessionToolset — push, playtest, runtime logs

    GetSessionStatus     Disconnected | Connecting | Reconnecting | Connected | UpdatingContent
    GetGameState         CanStart | Running | Unconnected
    StartSession(location, rotation) / StopSession
    StartGame / StopGame
    PushChanges(bVerseOnly)
    GetClientLogEntries(pattern, maxResults, startLine)

`PushChanges` fails with *"No connected session to push to"* until `StartSession` succeeds.

**`PushChanges` returning `Completed` only means the REQUEST was accepted.** The server-side
cook runs afterwards and can still fail — see §6.

**`GetClientLogEntries` needs a LOCAL play-in-client.** If the player is on a console, there
is no local client log and it errors. Use the **editor log** instead: Verse `Print()` lands
there as `LogVerse: <module>: <message>` regardless of which machine the client is on.

---

## 6. Compile-clean is NOT cook-clean

A green Verse compile and green actor validation do **not** mean pushable. Epic's
server-side cook runs extra checks, and **a cook failure blocks EVERY subsequent push** until
the offending code is removed.

    PlatformCook: Error: Uninitialized property: 'Entity' (ObjectProperty)
      on Verse component: 'AbilityComponent'
    PlatformCook: Error: cook_failure

After any first push of new code:

    grep -a -E "cook_failure|PlatformCook: Error|Uninitialized property" <editor log>

**Design corollary:** when building on an experimental API, keep it UNDERNEATH the mechanic,
not inside it. A gameplay feature whose logic lived device-side kept working in full when its
experimental Ability System layer had to be ripped out for a cook failure.

---

## 7. Which server for which job

| Job | Use |
|---|---|
| Verse compile / build errors | **uefn-mcp** (`compile_project`, Verse Workflow Server :1962) |
| Arbitrary editor Python, bulk asset ops | **uefn-mcp** (`run_editor_python`, relay :8765) |
| Place a device | either — Epic's `PlaceDevice` goes through the device factory |
| **Wire a Verse `@editable`** | **uefn-mcp relay** for the write; **Epic** only to discover the mangled name (§3) |
| **UMG widget tree edits** | **Epic** (`UMGToolSet`) |
| **Start/stop a playtest** | **Epic** (`SessionToolset`) |
| Push changes | either |
| Full-res viewport capture with world-space annotations | **Epic** (`EditorAppToolset.CaptureViewport`) |
| Driving Slate editor chrome (menus, Details panel) | **uefn-mcp** (`cu_*` desktop bridge) |

Epic's `ValkyriePythonToolset` only exposes `IsPythonEnabledInUEFN` / `EnablePythonInUEFN` —
**there is no execute-Python tool**, so it does not replace uefn-mcp's relay.

---

## 8. Enabling the toolset BREAKS uefn-mcp's Python autorun

Since enabling the MCP Toolset, every editor launch logs:

    LogPython: Python disabled via CVar 'Engine.Python.IsEnabledByDefault'
    LogPython: Warning: Python enabled via IPythonScriptPlugin::ForceEnablePythonAtRuntime
    LogPython: Running start-up script .../Toolsets/EditorToolset/...

Python is **disabled at startup** and force-enabled later by the Toolsets plugin. That late
path runs only Epic's own plugin scripts, so the project's `Content/Python/init_unreal.py`
is **never executed** and uefn-mcp's relay never arms.

**Workaround, once per launch** — editor Output Log, `Cmd:` dropdown → **Python**:

    import runpy; runpy.run_path(r'<Project>\Content\Python\uefn_pyrelay.py')

Setting the CVar at runtime does not help retroactively and does not appear to persist.

**Diagnostic split worth knowing:** `compile_project` uses the Verse Workflow Server (:1962)
while `run_editor_python` uses the relay (:8765). **Compile works + relay dead = this bug**,
not a dead editor.

---

## 9. Fast triage

| Symptom | First thing to check |
|---|---|
| Every MCP request 500s | Port conflict — `netstat -ano`, check the owning PID |
| Relay ECONNREFUSED but compile works | Python autorun bug (§8) |
| Push "Completed" but nothing changed | Cook failure (§6), or unsaved packages |
| Push silently no-ops | Dirty packages — use `save_dirty_packages`, not a shallow save |
| "Validation failed" naming nothing | Dangling `@editable` after deleting a wired actor |
| No runtime output from a device | It has no `Print()` calls |
| Widget shows a stale value | Read the TREE first (§4) |
| `is not valid <type> for property` | Use the `savedActor` subobject route (§3) |
