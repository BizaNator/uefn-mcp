# UEFN-593 source integration adapter plan

Source-only, owner brain-chat. Runtime candidate reviewed at796bfa4d; no installation, request, editor, credential or service mutation. Source pins and snapshot-vs-remote ancestry remain as README.md records. The lifecycle code defaults to denial; it must not replace the live client until these adapters and consumer migrations are accepted together.

## Trusted identity, project and lane retrieval

Current BrainMon source exposes authenticated GET `/api/v1/agent-comms/lanes` through `require_operator`, returning `id`, `resource`, `owner_roster_id`, owner name/host, `claimed_at`, `expires_at`. `claimed_at` changes on claim/reclaim; heartbeat changes expiry. It has NO dedicated mutation-admission capability or atomic dispatch fence endpoint. A service credential alone is not proof of the individual editor caller. Bound caller identity must be verified by an authenticated trusted gateway, not by request `agent`, project or claim fields. Do not widen permissions or mint/rotate credentials in this work.

Proposed trusted gateway issues a request-specific admission record bound to authenticated owner roster ID, exact operation/assets digest, lane IDs/resources/owner/claimed_at fence, expiry, editor process nonce and project identity/generation. This is a missing adapter/service contract, NOT an existing endpoint. Check each required configured lane, finite future expiry and owner equality against authoritative records. Never infer generation from a seat name or accept a caller's claim as authority. Reacquisition even by the same owner changes the claimed_at fence. Missing/ambiguous records, auth errors, stale cache or clock uncertainty deny mutation.

Project context must be produced on Unreal's game thread by a maintained native reader: canonical actual project path, editor-instance nonce, loaded world identity where relevant, and generation changed on project/world transition. The exact maintained native getter/callback remains to be pinned and tested; none is invented as accepted API. Enqueue uses only a thread-safe snapshot of this server-owned context; execution reads current native context and checks nonce/generation before each write. Two editors on one host must never share authority simply because their project filenames match.

Cache entries retain fetched-at monotonic time, issuer absolute expiry with bounded skew, owner/fence and operation digest. Effective deadline is min(request deadline, authority expiry, cache freshness cutoff); no renewal after enqueue. Refresh happens outside the game thread. A stale/unavailable cache denies mutation, never falls back to hostname/owner fields. Cache invalidation alone cannot make cross-system revocation atomic: mutation requires an admission/lease primitive that excludes lane reassignment for its bounded operation, plus exact revalidation. That primitive is absent today and remains an implementation blocker. Ordinary lane polling/precheck must not be advertised as an atomic save guard.

## Typed save dispatcher

No arbitrary Python or `save_all_dirty_packages` route participates. A server-owned `save_assets` handler resolves exact normalized Unreal package paths to an accepted request-specific allowlist and loaded assets. Reject map/world/external-actor packages, transient packages, path traversal/aliases/duplicates, unlisted peers, project-generation mismatch, and ambiguous object/package resolution. Confirm the current required admission before every save and report per-package terminal results, never claim a multi-save rollback. The precise maintained Unreal save API, P4 ownership/preimage adapter and exact package-class exclusions still need native-source pinning and offline/native acceptance. This plan does not claim they are implemented by the lifecycle module.

Native reads cannot be made safe by labeling arbitrary exec `read_state`. Define allowlisted structured operations with server code and bounded arguments, e.g. current project/dirty manifest, asset metadata and actor properties. Reject unsafe getters/property paths until audited; no compile, load-map, GC, placement or save side effects. Only the metadata needed for these operations is returned, with explicit UNKNOWN.

## Actual source consumer inventory at remote15e9c0b0

| Existing caller | Verified call sites | Migration/disposition |
|---|---|---|
| `index.js` | 46 and228 `runEditorPython` | Central generated-code runner and raw Python endpoint: raw endpoint deprecated/denied; generated routes require individual typed operation mapping. |
| `src/device-icons.js` | 393 enumeration,430 render/build | Structured enumeration first; render/build/save is separate mutating scope and stays unavailable until its own authority/typed operation review. |
| `src/device-panels.js` | 140 enumeration,166 placement,194 deletion | Enumeration is a candidate typed read; placement/deletion are not save-assets permissions and remain disabled pending separate review. |
| `src/screenshot.js` | 34 | Capture is its own audited typed operation, not generic exec or scoped save; no capture accepted by this plan. |
| `src/asset-tools.js` | exported `buildListAssets`, `buildGetActorProperties`; `buildPlaceProp`, `buildSetActorProperty`, `buildDuplicateActor`, `buildSetActorFolder`, `buildSaveEditor` at366 | Split reads from mutations; `buildSaveEditor` defaults map/content save to true and MUST NOT silently translate into scoped saving. Require an explicit exact asset list and authority. Other mutations require distinct scopes. |

Inventory is source-level, not a census of external CLI/tool consumers. Caller/tool schemas, watchdog consumers, installers and tests must be read at the same pin before deployment approval. No production default-deny surprise: migrate typed read/write consumers and adapter jointly in a versioned installation candidate, with clear errors for deprecated calls. Preserve current running service until the whole compatibility gate passes; no legacy exec fallback inside V2. Legacy tick/queue transition is a separate reviewed maintenance operation with no automatic job replay.

## Current-main compatibility delta at 2e9fbba9

The table above is explicitly a historical live-15e9c inventory, not current-main completeness. Current main moved tool registration to `src/server.js`; that file imports `runEditorPython`, has raw/generated Python calls and still builds broad `buildSaveEditor` operations. Current `src/asset-tools.js` defaults both map/content flags to true. Current direct client consumers also include `src/editor-tools.js`, `device-panels.js`, `launch-editor.js`, `screenshot.js`, `device-icons.js` and `verse-editable-tools.js`. Current client screenshot timeout recovery is preserved unchanged.

Publication therefore stages V2 separately under `client/relay-v2/`; none of those consumers is redirected. The `runEditorPython` denial belongs to the candidate only. No installer/default-client change, production default-deny rollout or legacy fallback is introduced. The migration inventory above and this delta are not a proof of external consumer completeness; full versioned migration and adapter acceptance remain prerequisites.

## Offline acceptance cases for the adapter slice

| Case | Required result |
|---|---|
| Caller forges another owner or only supplies claim/project fields | Deny before enqueue, no writes. |
| Project path same but editor nonce/generation changed | Deny at enqueue/start/write. |
| Lane reassigned or same owner reclaims | Old fence denied; queued request never retargeted. |
| Heartbeat only extends expiry | Preserve fence, never extend original request budget. |
| Authority expired/stale/unavailable or clock skew excessive | Deny mutation; audited typed reads follow explicit read policy. |
| Lane changes between start validation and write | Admission primitive rejects/protects operation; polling-only adapter cannot pass this case. |
| Peer/map/external-actor asset mixed with allowed asset | Reject entire admission before any save. |
| Save one succeeds, next fails/cancel occurs while running | Honest per-package/outcome-unknown response, no rollback/retry claim. |
| Legacy raw exec, SaveEditor/save-all, or unsupported consumer | Explicit unsupported error, zero dispatch. |
| Typed read consumer compatibility | Exact returned schema/error propagation and no mutating call. |

Next ownership: brain-chat retains source plan/code integration coordination; lead must name the authority gateway/native reader/typed dispatcher implementation owner before a production candidate can be assembled. The process-owner Git recovery and City canary are separate active assignments. No shared NAS Git writes performed.
