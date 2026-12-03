# UEFN-593: staged relay lifecycle candidate

Queued Python work currently survives a caller timeout or disconnect and can execute later. This draft stages the reviewed protocol-2 cancellation/deadline design for integration review. It does not change the installed/default relay, client exports, tool registration, installers or consumer behavior.

## Publication lineage and scope

This candidate is staged on current main. The live relay in client/, screenshot recovery and client features are unchanged.

The independently reviewed runtime and plan are staged in client/relay-v2/ and this documentation directory. Tests only change source paths. Tests under test/relay-v2/ are explicitly invoked below and are not a substitute for integration tests.

Candidate uefn_pyrelay.py executes listener startup when explicitly loaded, as the old relay does. It is NOT referenced by the installer or production imports. Do not load it into an editor until the missing authority/dispatcher adapters and consumer migration pass separate review. This directory is a staged source candidate, not a repaired production relay.

## Validation

```sh
python -m unittest discover -s test/relay-v2 -q
node test/relay-v2/client_test.mjs
```

Protocol2 assigns server-monotonic bounded deadlines and queued/running/terminal states, protects duplicate IDs against changed payload, bounds record retention/capacity, cancels queued work on response timeout or disconnect, and reports running cancellation as outcome-unknown. Final pre-execution expiry/project/lane checks deny stale requests. State survives V2 rearm through one persistent engine; legacy active tick refuses transition rather than mixing old uncancellable requests. No implementation claims interrupting or rolling back running Unreal code, exactly-once beyond bounded dedupe retention, or a hard execution-time limit.

Trusted authority and typed dispatcher are explicit server-owned injected adapters. They are MISSING here: default denies all requests. Authority must resolve current project/generation plus lane/claim generation, thread-safely at enqueue, and on game-thread dispatch. Dispatcher must revalidate/hold authority through each mutation (not merely a caller field or a precheck that races), enforce exact owned asset allowlists and prohibit map/save-all operations. No real adapter or scoped-save acceptance claimed. Arbitrary exec is unsupported even with an adapter; the candidate runEditorPython rejects. The production client and all existing consumers remain unchanged; no default-deny rollout occurs in this PR. No silent v1 fallback. Typed API/client compatibility is intentionally breaking; installation requires adapter/consumer migration and a coordinated maintained transition, never rearm into a legacy active relay.

Validation: 17 offline unittest cases, including exact candidate handler extracted with fake sockets, both old red timeout/disconnect controls now green, queued/running cancellation race, expiry during authorization, ID/payload reuse, generation change, missing authority, payload snapshots and bounded retention. A local owned Node test socket verifies client matching cancellation ID and legacy denial. No live relay/editor/socket service targeted. Syntax and whitespace checks pass. No live replacement, restart, requests, save or deployment. Repository offline smoke: 141 passed, 3 connectivity checks intentionally skipped; existing Node unit suite: 287 passed, 0 skipped.

Scope: cancellation lifecycle source and interface; crash initiator/AV cause remains UNKNOWN. Independent source review required before any integration. Current state/queue tests do not establish engine project/lane adapter behavior, real asset scope, loading/rearm acceptance, or hostile loopback-client authentication.

Independent review flagged timeout renewal during enqueue authorization and listener failed-start/rearm sentinel. Corrected deadline anchors to submit entry and expires after enqueue authorization; listener binds/listens synchronously under a shared start lock and clears state on worker failure. New offline controls cover both cases. Installation still prohibited; adapter/consumer gaps unchanged.
