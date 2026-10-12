# Minimal uefn-mcp smoke device. Dropping this into <project>/Content/Verse/scripts/
# and running compile_project should return SUCCESS — confirms the Verse compiler is live.
using { /Fortnite.com/Devices }
using { /Verse.org/Simulation }
using { /UnrealEngine.com/Temporary/Diagnostics }

hello_uefnmcp := class(creative_device):
    OnBegin<override>()<suspends>:void=
        Print("uefn-mcp")
