# UEFN performance audit export contract

`build_performance_audit` and
`skills/uefn-performance-audit/scripts/build_performance_history.py` create a
portable local report from an existing evidence directory. They do not start a
capture, control UEFN, change island content, or send a network request.

## Output files

| File | Schema / purpose |
|---|---|
| `normalized_run.json` | `uefn.performance-audit.run.v1`: one evidence set and its parsed measurements |
| `history.json` | `uefn.performance-audit.history.v1`: ordered runs plus same-unit A/B deltas |
| `report.html` | Self-contained interactive report; it links to raw evidence beside the source bundle |
| `upload-plan.json` | `uefn.performance-audit.upload-plan.v1`: hashed, deterministic future-hosted hand-off; no upload is performed |

An unfamiliar bundle should first be inspected with MCP `dryRun: true` or CLI
`--dry-run`. A real build requires a new or empty output directory, so existing
reports and foreign files are never overwritten.

If one directory contains before and after exports, select exactly one run with
repeatable CLI `--include` globs or MCP `includePatterns`; store the resulting
`normalized_run.json`, then build the next cohort with that file in `--history`
or `historyPaths`. The chosen patterns remain in run metadata.

## `run.v1`

Top-level keys:

- `run`: ID, project, private/module version, source revision, engine build,
  platform, scenario, capture time and the hash of the evidence set. Metadata
  that cannot be established remains `UNKNOWN`. A time derived from filesystem
  metadata is labeled `latest_evidence_mtime`. `source_root` is stored relative
  to the report directory, never as an absolute local path.
- `availability`: explicit `available`, `partial`, or `missing` state for
  publish memory, Project Size, Timing Insights, Spatial Profiler, Memory
  Snapshot, Primitive Stats, and logs.
- `measurements`: normalized summaries. Publish memory uses
  `publish_memory_units`; Project Size uses `bytes`. The remaining exported
  tables retain their source columns because Epic's exports vary by build.
- `evidence`: relative path, kind, group, SHA-256, byte count, mtime, and parse
  state for every discovered file.
- `limitations`: interpretation boundaries carried with the run.

The normalizer recognizes current `MemoryTestResults-TopResourcesBySize` and
`MemoryTestResults-TopResourcesBreakdownByType` CSVs, older
`MemoryTestResults-*` actor tables, `project_size*` CSVs, Timing Insights
CSV/TSV and `.utrace`, Spatial Profiler and Memory Snapshot names/exports,
Primitive Stats, and `.log` evidence. Unknown files are still preserved in the
evidence index with kind `other`.

## `history.v1`

`runs` are ordered by pinned/derived capture time and run ID. `comparisons`
contains consecutive-run deltas for:

- terminal publish memory in `publish_memory_units`;
- cooked download in `bytes`;
- upload/staging size in `bytes`;
- same-name, same-type publish-memory resource rows.

Missing values produce `null` deltas. The renderer never converts or adds unlike
units.

## `upload-plan.v1`

The plan records:

- `network_performed: false`;
- the project and run IDs;
- the normalized run, history, and report filenames, content types, byte counts,
  and SHA-256 hashes;
- a deterministic idempotency key over those hashes;
- the proposed hosted behavior: authenticated bundle POST followed by immutable
  audit and project-history links.

The client deliberately contains no endpoint and no credential lookup. A future
hosted adapter should verify every file hash, reject schema versions it does not
support, use the idempotency key for retry safety, and return both an immutable
run URL and a project-history URL. Raw local evidence should be uploaded only
when the human/account policy permits it; logs may contain project paths or user
identifiers.

## MCP example

```json
{
  "sourcePath": "<AUDIT_ROOT>/evidence/run-b",
  "outputPath": "<AUDIT_ROOT>/reports/run-b",
  "historyPaths": ["<AUDIT_ROOT>/reports/run-a/normalized_run.json"],
  "project": "ExampleProject",
  "runId": "run-b",
  "moduleVersion": "<MODULE_VERSION>",
  "sourceRevision": "revision-123",
  "scenario": "bounded actor cohort removed",
  "dryRun": false
}
```

Enable the `performance` toolset before calling `build_performance_audit`.
