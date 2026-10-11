# Timing Insights capture and export

Maintained in the island-performance-audit pack with `../scripts/export_timing_insights.py`. Updated 2026-10-10.
This guide distinguishes collecting a trace, exporting recorded data, and measuring a change. An offline export does
not start a game, recook, run a memory calculation, or acquire live editor control.

## Choose the route from the actual artifact

| Available input | Route | What can be claimed |
|---|---|---|
| Closed, stable `.utrace` readable by the selected Unreal Insights build | Headless exporter below | Exported recorded events and statistics, with receipt |
| Current UEFN Timing Insights capture open in the editor | UI export from that capture under its controller | Data actually captured by that UEFN session |
| `Profile(...).csv` or a timer summary CSV | Preserve as its actual format; use the UEFN UI route if capture remains available | Not a proven standalone `.utrace`; never rename it to force the headless route |
| Old `.utrace` used to validate the exporter | Offline tool smoke test | Tool validation only, not current City performance |

Timer tables alone do not contain all individual events. A capture attached late in loading cannot establish the
earlier startup path. Zero recorded Verse functions means no function attribution in that recording, not zero Verse
work. A still-growing or locked client Profile CSV is not a finalized capture. Preserve these limitations explicitly.

## Headless response-file exports

Use an installed Unreal Insights build compatible with the trace. Python 3.10+ and the standard library are sufficient
for the wrapper; its executable/trace/output paths are explicit, with no dependence on a personal cache or mapped drive.
Only a stable saved trace is an input; do not stop an active capture or copy a changing file to satisfy this prerequisite.

Epic documents this invocation (PowerShell example; paths are examples):

```powershell
& 'C:/Program Files/Epic Games/UE_5.8/Engine/Binaries/Win64/UnrealInsights.exe' `
  '-OpenTraceFile=D:/Captures/city.utrace' -AutoQuit -NoUI `
  '-ExecOnAnalysisCompleteCmd=@=D:/Captures/export.rsp'
```

The response file supplies four distinct exports, one command per line:

```text
TimingInsights.ExportThreads "D:/Captures/threads.csv"
TimingInsights.ExportTimers "D:/Captures/timers.csv"
TimingInsights.ExportTimingEvents "D:/Captures/events.csv"
TimingInsights.ExportTimerStatistics "D:/Captures/statistics.csv"
```

**Correct spelling: `ExportTimers`.** The overview table's `ExporTimers` omits a `t`. Epic's engineering release notes,
issue UE-357913, and the installed UE 5.8 `UnrealInsights-TraceInsights.dll` contain the correctly spelled command.
Do not propagate the typo into automation.

Run `python export_timing_insights.py --help` for the wrapper's exact options. A normal invocation plans the export and
writes a response file and manifest without launching the executable. `--execute` performs the export in a new output
directory, hidden on Windows, with a bounded timeout. It never attaches to or kills an existing editor/client. On a
timeout it ends only the offline process it created and preserves its evidence; there is no automatic retry.

```powershell
python export_timing_insights.py `
  'D:/Captures/city.utrace' `
  --insights 'C:/Program Files/Epic Games/UE_5.8/Engine/Binaries/Win64/UnrealInsights.exe' `
  --output 'D:/Captures/city-export-plan'

python export_timing_insights.py `
  'D:/Captures/city.utrace' `
  --insights 'C:/Program Files/Epic Games/UE_5.8/Engine/Binaries/Win64/UnrealInsights.exe' `
  --output 'D:/Captures/city-export-run01' --execute
```

Retain the response file, full argv, input/executable hashes, timestamps, exit status, stdout/stderr, Insights log and
each output's columns/row count/bytes/hash. Files merely existing or process exit zero do not prove successful export:
check unknown-command/analysis errors, missing output and empty results. An empty capture may be valid but cannot
answer a cost question. The wrapper's status is a tool result, not a claim of complete startup/Verse instrumentation.
Native `+inf` event endings indicate unclosed scopes: the wrapper retains and counts them as warnings, without
inventing durations. Analyzer transport warnings likewise remain visible even when every export is written successfully.

Unfiltered event exports can be large. For a targeted investigation, Epic documents event-only switches
`-threads=`, `-timers=`, `-columns=`, `-startTime=` and `-endTime=`; record filters and native trace-relative time bounds
and label that export partial. Do not compare filtered event counts to whole-trace statistics. The installed UE 5.8
`TimingExporter.h` explicitly says statistics does not support `-timers` or `-columns` selection: do not copy all event
filters onto `ExportTimerStatistics`. This wrapper keeps statistics unfiltered. Region/wildcard exports are not part
of its default four-file workflow; if used directly, inventory every expanded output (Epic documents export limits).

## UEFN UI capture and complete export

For a new capture, pin engine/client build, project/module/private version, source revisions, local PC client, whether
Monitor Performance is enabled, capture start/stop, edit versus started gameplay, location/actions, and cook method.
Start before the phase being diagnosed if the client connection allows it. If capture attaches late, record the gap;
client timing cannot attribute work that occurred earlier on the server. Preserve a running memory calculation.

From Timing Insights, retain these separately:

1. Timer statistics for the recorded range, with aggregation mode and visible/exported columns. `Export...` is this
   table, not the individual event stream. Instance, Game Frame and Rendering Frame aggregate differently.
2. **More Export Options -> Export Timing Events (All)**, plus **Export Threads** and **Export Timers**. Thread/timer
   IDs join the dictionaries to events. A Selection export is partial: record selected timer/thread/range filters.
3. The native saved capture if UEFN exposes one. If no compatible `.utrace` is available, say so and keep the complete
   UI exports; do not imply the standalone command can recover the missing source or unrecorded events.
4. Aligned editor/client log excerpts and analyzer errors. Redact credentials and connection secrets before publication.

For one hitch, select the slow frame, select an event and press Enter to bound the interval; inspect Callers/Callees.
For recurring cost, select many frames and use Game Frame aggregation. Inclusive time includes nested children;
exclusive time excludes them. Thread totals overlap in wall time. `EventWait (988.4 us)` is 0.9884 ms of waiting, not
proof of CPU-heavy Verse. Look for the work delaying progress and repeated/long waits, without inventing a cause from
a generic scope name. Clicking cannot add function scopes or call stacks absent from the recording.

## Pair timing with memory evidence

| Question | Evidence to retain | Interpretation limit |
|---|---|---|
| Can this version publish within memory budget? | Completed publish result, peak coordinates/cells, top-resource and type CSVs, exact version | Ready/loading logs and sessionless estimates are not this result |
| What is loaded at this point? | Local PC Detailed Memory Snapshot; complete hierarchy, relevant filters disabled, reference chains | Estimates; inclusive trees overlap; one snapshot is not the island peak |
| What increases download? | Project Size panel and package CSV for that cook | Raw item sums may differ from panel; don't silently reconcile or equate to RAM |
| What stalls startup? | Full recorded timing events plus timestamps from editor/client logs | Loading-only capture does not measure gameplay OnBegin; missing server/Verse scopes remain unknown |
| Does unused code/reflection contribute? | Matched source-present/absent A/B with same assets/adapters/placements and fresh comparable cooks | Aggregate `_Verse`/`Assets` rows are not per-file costs; source/digest bytes are not runtime bytes |

`Fortnite Asset` is Epic's label for resources not authored in the project. `Verse` is the resource type. `# Package
Refs` is the number of referencing cooked packages and often grows with WP cells; it is not the number of Verse
source files or proof of that many resident copies. Native object names/reference chains may help identify a resource
in a Detailed Snapshot, but the top-100 summary alone does not expose every anonymous resource's identity.

For Jousting/other source-profile tests, hold shared adapters identical where possible. A bundle that changes adapters
and excludes code measures both. Pin A, B and a restored/repeated A as needed; compare the same cells as well as the
peak, which can move. A Full Recook is a separate variable: first establish the current fully recooked baseline. Do
not infer a proven saving from a generated digest count, a Content Browser unused filter, or an unchanged stale cook.

## Sources and validation

- [Epic: Timers and Counters, response files and exports](https://dev.epicgames.com/documentation/en-us/unreal-engine/using-the-timers-and-counters-tabs-in-unreal-insights-for-unreal-engine)
- [Epic: UE 5.1 release notes, Insights engineering command definitions](https://dev.epicgames.com/documentation/en-us/unreal-engine/unreal-engine-5.1-release-notes?application_version=5.1)
- [Epic issue UE-357913, ExportTimers spelling](https://issues.unrealengine.com/issue/UE-357913)
- [Epic: UEFN Timing Insights](https://dev.epicgames.com/documentation/fortnite/timing-insights-in-fortnite)
- [Epic: Memory Management](https://dev.epicgames.com/documentation/en-us/fortnite/memory-management-in-unreal-editor-for-fortnite)
- [Epic: Memory Snapshot](https://dev.epicgames.com/documentation/fortnite/memory-snapshot-in-unreal-editor-for-fortnite)
- Installed UE 5.8 source: `Engine/Source/Developer/TraceInsights/Private/Insights/TimingProfiler/ViewModels/TimingExporter.h`,
  especially exporter declarations and the statistics-filter limitation. The installed distribution omits the `.cpp`
  command parser; header fields alone do not prove command-line option syntax.

The paired validation receipt records what was actually exercised. A native test against a historical trace is not
validation of the current UEFN CSV capture's compatibility, current City performance, or current publish eligibility.
