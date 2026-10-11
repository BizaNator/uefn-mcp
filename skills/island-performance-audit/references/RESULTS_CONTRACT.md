# Results, comparison and future history contract

Pack version 1.0.0; manifest `schema_version: 1`. JSON is UTF-8. UTC timestamps use ISO 8601 with Z or +00:00.
Raw data is immutable. Corrections produce a new run/receipt that identifies the superseded result; never overwrite
the old evidence to make it agree with a conclusion.

## Bundle layout

```text
<run-id>/
  manifest.json              Run, artifact inventory, checks, metrics, conclusions
  collection_receipt.json    Discovery/copy receipts, original paths, hashes and skip reasons
  artifacts/                 Raw copies; relative paths preserve portability
  derived/                   Derived tables, linked to raw artifact hashes
  report/                    audit.json + standalone report.html
```

The collector may use named subfolders rather than flattening filenames. Treat its emitted manifest as authoritative
for the concrete layout. No script needs a hardcoded Windows username. `%LOCALAPPDATA%` resolves on the executing
machine; project and additional export roots are explicit config. Missing environment variables are configuration
errors. Network/UNC sources require deliberate separately reviewed handling; the portable review bundle is local.

## Manifest fields

`run` records id, project, engine_build, module_version, source_revision, platform, client, scenario, cook_method and
captured_utc. Optional `baseline_run_id` names a different run. Put missing metadata as `UNKNOWN`, never fabricate it.

Each artifact has id, kind, bundle-relative path, SHA256, scope, capture_utc, reopen_status and reopen_evidence. The
collector's modification time is an observation, not an asserted capture time. Explicit run association/pins are
required before using an artifact as current readiness evidence. A mixed-version historical collection remains
unverified; make separate manifests for each verified run. Any per-artifact version/build/source pins must match.

Checks identify publish_memory, download_budget, validation, gameplay, spatial_capture_reopen, memory_snapshot_export
and timing_capture, with pass/fail/unknown, evidence IDs and notes. Retain exact measured limit/value/version and
operator scope in the cited receipt. A generic text file is not evidence of every check. Spatial reopening needs both
the native capture and a separate terminal reopen receipt. Report semantics and supported kinds are enforced by the
shipped tool; inspect the generated diagnostics rather than weakening a gate to get a green result.

Metrics have name, numeric value, explicit unit, source_artifact_id and scope. Keep `publish_units`, `download_MiB`,
`snapshot_base_MiB`, `editor_resource_KB`, `milliseconds`, actor count and source-file bytes distinct. Do not add rows
from different domains or overlapping hierarchy levels. Readiness is human-reviewed evidence, not automatic native
validation. The tool verifies schema, provenance and hashes; it cannot know whether a user played a scenario correctly.

## Comparison and diagrams

Link A/B runs by `baseline_run_id`, source revisions and an exact change manifest. Compare only measurements whose
metric, unit, platform, scenario, cell/location and method match. Report both values and their difference; don't merge
all files in a directory into one measurement. The offline HTML includes a capture/review workflow SVG plus searchable
evidence, checks and detail tables. Raw artifacts remain available for independent reanalysis.

## Distribution and future uefn-mcp upload

`package_skill.py` creates a versioned self-contained ZIP plus an internal file/hash manifest. It includes procedures,
references, scripts, tests and templates, not local captures, tokens, settings or personal paths. Transfer/install that
bundle through the actual uefn-mcp skill distribution mechanism when integrated; this version does not invent a tool
name or API endpoint and makes no network requests.

A future service should store project identity + run ID + schema/tool versions, immutable content-addressed artifacts,
SHA256/size, originating machine/agent, source/cook/build pins, permissions, receipt timestamps, baseline links and
terminal upload status. It should deduplicate by hash, make retries idempotent, return server verification receipts,
keep audit history and make artifact download/reopen possible. A local completed report is not a successful upload.
Authentication, retention policy, maximum artifact sizes and sensitive-log redaction must use the real service contract.
Keep raw local evidence; redact a separately hashed upload copy if required. Automatic upload is intentionally deferred.
