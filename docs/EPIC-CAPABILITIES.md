# Editor capability discovery and project preflight

Project binding resolves the local source layout before writing configuration.
Explicit `--verse-root` / `UEFN_PROJECT_ROOT` wins; an explicit `--content-root`
/ `UEFN_CONTENT_ROOT` supplies its `Verse` directory when no Verse override is set.
Otherwise an existing island `Content/Verse` wins. With no standard directory,
exactly one local `Plugins/<Plugin>/Content/Verse` whose plugin folder contains a
`.uplugin` is adopted, without requiring shallow project JSON ownership metadata.
For that owned-plugin layout, `UEFN_CONTENT_ROOT` is the same plugin's `Content`
folder, rather than the island's unused standard folder. Explicit roots still win.
Discovery inspects only that island and one plugin-directory level. Zero plugin
candidates retain the fresh-project `Content/Verse` fallback; multiple candidates
produce explicit diagnostics and refuse configuration writes. `client_status`
reports the same layout and candidates instead of guessing. `client/setup.ps1`
forwards `-VerseRoot` and `-ContentRoot`; it does not change an active editor.

`discover_editor_capabilities` is a CLIENT discovery tool. It initializes Epic's
configured loopback endpoint, retains server instructions and instance identity,
and reads the advertised catalog. It calls `list_toolsets` and
`describe_toolset` only if the server advertises their supported schemas. It
never executes a content, capture, session, Python or input tool.

Arguments: `engine` (`uefn` or `unreal`, default `uefn`), optional `query`,
`refresh`, `url` (loopback only), and `maxToolsets` (1–64, default 12).
Query terms filter catalog names/descriptions. The MCP response defaults to a
compact page of 25 tool summaries (`offset`, `limit` up to 100). `detail:"schemas"`
returns exact input/output schemas for that page; `detail:"full"` returns the full
captured receipt including instructions. A returned `evidence.id` can be supplied
as `evidence_id` to page or inspect that same immutable receipt without querying
the editor again. Such retrieval explicitly reports `availability_rechecked:false`.
The last 32 full receipts are retained in this MCP process, scoped to the caller;
reconnecting clears them. Refresh discovery when current availability matters.
This response projection never removes schemas from first-class native tools/list.
Workflow hints for PCG, animation, cinematics, profiling,
Blender imports and level design name only tools actually discovered. A hint
is not a ready-to-execute recipe; inspect its exact `inputSchema` first.

Descriptions are cached in memory by endpoint, server identity/version,
instance metadata (or session ID), and current top-level/toolset catalog.
Every request still initializes and reads `tools/list` to check reachability.
Refresh, identity changes, catalog changes and failed discovery invalidate
cached descriptions. No stale catalog is returned on failure. A successful
catalog read establishes transport/discovery only; native behavior remains
unwitnessed. Callers of the raw relay should use
`invalidateEditorCapabilities(endpoint)` after transport or tool-call errors.
`withEditorCapabilityLock(endpoint, operation)` serializes a discovery/relay
transaction for that endpoint inside this process; it does not provide an
editor ownership lease across other processes.

`project_preflight` reads explicit project files and runs fixed, bounded Git
and Perforce probes. It does not build, sync, edit, authenticate, or submit.
Arguments are `projectPath`, `files`, `expectedRevisions`, `references`, and
`buildEvidence`. Paths must be canonical and project-relative for files;
secrets, traversal, wildcards and symlinks are refused. Supported file types
are `.verse`, `.uasset`, `.umap`, `.uefnproject`, and `.uplugin`. Each file
is capped at 64 MiB and the scope at 128 files. Contents are never returned.

Expected revisions have the shape
`{gitHead, files: {"Content/main.verse": "sha256"}, p4: {"Content/main.verse": 7}}`.
P4 checks report both head and have revision, pending action and deletion at
head. Git dirty state covers the selected files only; it is not a claim about
the entire workspace. Missing tools/authentication produce unavailable
results, never a clean verdict. Explicit dependency edges use
`references: [{from: "Content/main.verse", to: "Content/Asset.uasset"}]`.
Binary native asset dependency discovery is unavailable unless a read-only
probe is injected by the integrating client; no binary scanner is invented.

Build receipts are inline caller-supplied data:
`{kind, status, projectPath, sourceRevision, sourceHashes, capturedAt}`.
Matching Git HEAD alone yields `revision_only`; matching all selected hashes
yields `matches_selected_files`. Neither authenticates the receipt or proves
the full project was built. Missing identity yields `unbound`; mismatches
yield `stale`. `nativeBuild: not_run` and `runtimeAcceptance: not_witnessed`
remain explicit. `ok` means no observed mismatch in this bounded scope,
not complete validation.

Epic's 43.00 release adds PCG, native profiling, Sequencer, IK Retargeter and
other workflows. 43.10 (12 November 2026) is the current editor and adds a Fab
Toolset. Their exact installed schemas must come from discovery,
not names guessed from release-note headings. See the hosted
`get_skill('epic-valkyrie-mcp')` and `get_skill('epic-unreal-mcp')` playbooks.
For PCG read the editor's `Skill_PCGGraphGeneration` and current example
graphs. For profiling retain captures, then use `build_performance_audit`.
The project-local character pipeline still owns the source skeletons.

First-class native exposure is implemented in `src/epic-native-tools.js`.
`refresh_editor_tools` discovers current local tools under stable `epic_` and
`unreal_` names; automatic startup discovery is asynchronous. The hosted catalog
contains the retained 43.00 inventory (826 tools / 56 sets), but each execution
requires a matching live schema from an authenticated project machine. Neither
catalog proves native success. The [suite guide](PLAYTESTING-SUITE.md) covers
outbound relay configuration, `_relay` scope and pending/uncertain result handling.
Discovery and pre-dispatch identity/schema checks use a 15-second request budget;
the one native dispatch uses the existing 120-second execution budget. A transport
failure after dispatch is `uncertain` with `automatic_retry_allowed:false` and
invalidates the generated registrations. Refreshing tools does not reconcile or
retry the operation.

Sources: [UEFN 43.10 notes](https://dev.epicgames.com/documentation/en-us/fortnite/43-10-fortnite-ecosystem-updates-and-release-notes),
[UEFN 43.00 notes](https://dev.epicgames.com/documentation/fortnite/43-00-fortnite-ecosystem-updates-and-release-notes),
[PCG workflow](https://dev.epicgames.com/documentation/fortnite/working-with-pcg-and-llms-using-uefn-mcp-for-fortnite),
[Epic MCP operations](https://github.com/EpicGames/unreal-engine-skills-for-claude-code-plugin/blob/0e27bde2b55c5d3f6948532f4296aaa3654d8f4b/skills/unreal-mcp/references/operations.md).
