# Playtesting and visual reviews

Provider credentials, routing and usage stay centralized in the hosted account;
changing its inference provider needs no new local keys or renamed tools.
The account OAuth bearer is refreshed silently before each new outbound call or
evidence upload. Only the first sign-in may be interactive. A missing or expired
LAN caller bearer requires that caller to authenticate and never falls back to
the editor owner. A failed dispatched operation is not replayed during refresh.
Reconnect the MCP process after a client update: pulling JavaScript does not reload
imported modules, and a client update alone needs no editor restart.


This describes the implemented client/hosted contract. The client captures and
performs bounded input. Hosted VerseIsland handles visual judgments, private run evidence and
report jobs through the caller's existing uefnmcp login. Provider keys stay hosted.

Start with `playtest` for a bounded run, `review_scene` / `review_placement` for
a visual question, or `project_preflight` / `triage_project` for source checks
and failure triage. Users choose the observable check; the backend manages the
provider. The former `run_playtest` name is a deprecated compatibility alias
for the same run path, not a backend option.

**Evidence status:** source implementation and local/mocked validation exist.
A direct adapter probe on saved images is separate from Cloudflare transport.
Hosted visual inference deployment remains **unverified**.
Deployment, installed-editor behavior and native gameplay acceptance are **NOT
WITNESSED by this document**. Record those receipts when they occur.

## Tools and scope

Call local `client_status`, then `enable_toolset({id:"playtest"})`.
`discover_editor_capabilities` and `project_preflight` are core; review, runner,
triage and placement tools are in `playtest`. Read the hosted playbooks through
`call_hosted_mcp`:

```json
{"tool":"get_skill","arguments":{"id":"uefn-playtesting"}}
```

```json
{"tool":"get_skill","arguments":{"id":"uefn-production-loops"}}
```

Examples below are MCP argument objects; replace paths, IDs, targets and request
IDs with actual values. Include `org_id` for a shared studio, otherwise the
personal organization is used. Membership is checked server-side. LAN calls use
the calling member's hosted identity. No second hosted MCP entry is needed.

Native CU capture is Windows-only and needs bridge v3+. Control needs v4 with
`ping.capabilities.window_input`. Source installation does not replace an already
running bridge. The suite does not silently restart bridges or editors.

### Private-version receipt

For an existing private version or playtest, an operator can record the Epic
project GUID and private version number from Creator Portal. Keep both codes in
Creator Portal. Before recording, join with an authorized tester account and
close any view showing the code or account details. A playtest-group code can
change when the group switches to another private version. [Epic's playtest guide](https://dev.epicgames.com/documentation/en-us/fortnite/adding-playtesters-in-fortnite-creative)

Pass `private_version_receipt` to local `playtest` in Observe mode after joining.
Use the same `project_id` as the run, `epic_project_id` as 32 lowercase hex
characters, and `private_version` as the positive version number. Supply the
lowercase SHA-256 of the retained build manifest in `build_manifest_sha256`.
Set `masked_receipt_sha256` to the SHA-256 of the exact code-masked screenshot
and include that screenshot in the run's `attachments`. Leave `code` empty.
Private gameplay video uses the existing scoped run upload
before the report freezes its evidence.

For review, read `playtest_run_get` with the same studio, project, and run. The
operator's claim is in `metadata.private_version_receipt` with `schema_version: 1`.
Match its masked receipt hash to a screenshot in that run's evidence, and use
only that run's evidence IDs for gameplay images and video. If the screenshot or
matching hash is missing, display the version as operator-reported. A matching
screenshot binds the receipt bytes. A separate native witness confirms which
version loaded and what the player saw.

For a native acceptance run, verify the already-issued version in Creator
Portal and join it as an authorized tester. Record a visible build marker that
matches the build manifest. Read the scoped run back and compare the receipt and
gameplay media hashes. Then open the run in the signed-in Portal and verify that
the receipt and gameplay evidence refer to that same run.

## Direct native tools and the outbound editor relay

The hosted default catalog exposes **826 captured Epic native tools across 56
toolsets**, with stable collision-safe `epic_<name>_<hash>` names and native
parameters directly in each schema. The source inventory was captured on
2026-11-06 from `6.0.0-59596594+++Fortnite+Release-43.00`; its source SHA-256 is
`8b52a68edb2a082adc37008add32dc30ed478da100c07fcb835513af8d3dfa9b`.
This is captured schema evidence, not proof of a caller's current installation.
The relay compares canonical sorted-key input-schema hashes with the registered
live catalog before queuing a call. A mismatched or offline machine refuses.

Local first-class `epic_` and `unreal_` tools are discovered asynchronously after
MCP initialization, so an offline editor does not block startup. The local
`refresh_editor_tools({engine:"all"})` removes old generated tools and discovers
the current endpoints; `uefn` and `unreal` can be refreshed individually. The
scan describes up to 64 sets, checks a 60-second admission budget, and reports
truncation/unsupported schemas. Calls recheck current identity and the selected
schema; stale/error catalogs are removed. No stale execution is automatically
retried. Hosts should refresh their tool list on `tools/list_changed`.

The client automatically starts a **project-scoped outbound connector** when
local project identity is available. It uses the existing own hosted OAuth/key,
registers the live catalog, polls authenticated commands and reports results.
Raw Epic, Python and CU endpoints remain loopback-only. No inbound firewall port
or copied TypeSafe/provider key is required.

| Local environment | Meaning |
|---|---|
| `UEFN_HOSTED_EDITOR_RELAY=0` | Disable automatic outbound registration. |
| `UEFN_HOSTED_PROJECT_ID` | Override the discovered project GUID/identity with the authorized hosted project. |
| `UEFN_HOSTED_ORG_ID` | Select the shared organization; otherwise personal scope. |
| `UEFN_HOSTED_MACHINE_ID` | Stable machine name; defaults to hostname. |

Inspect `editor_relay_status`; use `start_editor_relay({project_id,org_id?,machine_id?,engine?})`
for explicit registration and `stop_editor_relay({})` to stop claiming commands
after the current operation. A stopped request does not abort in-flight native
work. Registration needs a complete live catalog, not the captured 826 manifest.
It also requires the live Epic instance's process and project identity, resolved
to the matching hosted project/organization. Calls recheck that exact instance
and live schema; an endpoint alone or a project override cannot bypass this bind.

Hosted native tools require a reserved `_relay` object alongside native arguments:

```json
{"_relay":{"project_id":"city","org_id":"YOUR_STUDIO_ID","machine_id":"YOUR_EDITOR_MACHINE","request_id":"inspect-project-001","wait_ms":20000}}
```

Get the actual tool name and parameters from hosted `tools/list`. `_relay` is
removed before native invocation. It contains project/org/machine/request scope;
the request ID is required. No arbitrary endpoint is accepted. The default wait
is 20 seconds (0–20000 ms). A queued/running result keeps `call_id`, `status`,
`pending:true` and `result_tool:"editor_relay_result"`. Read that tool using the
same project scope and call ID; never equate queue acceptance with native success.
`error` and `uncertain` remain MCP errors. Reuse the request ID to reconcile
uncertain transport, rather than dispatching an operation again.

To add an already-staged editor screenshot to the private project frame
history, use the same running connector and its relay-bound Observe run. The
operator first approves the exact screenshot. In the workstation's local
stdio session, enable the `playtest` toolset and call `link_editor_frame` with
`run_id`, `evidence_id`, and `sha256` from the selected `playtest_status`
evidence row, plus `consent: true`. This reuses the staged bytes without taking
a new capture or sending editor input. Start a fresh eligible run if the
old screenshot lacks provenance from the current connector session.

The link requires hosted support for `editor_relay_frame_link`. If its
receipt is uncertain, reconcile the exact evidence through
`editor_relay_frame_list` with the same project and machine. A successful link
includes the existing private Portal evidence path.

Hosted `playtest`, `playtest_status`, `stop_playtest`, `review_scene`,
`placement_probe`, `review_placement`, `project_preflight` and `triage_project`
use the same queue under `UEFNMCP.Client`. Their native fields are flat, with
project/org supplied only in `_relay`. The connector injects its project scope.
These virtual calls must use the same hosted actor as the connector, because
follow-up hosted requests use that account; cross-actor calls return
`client_tool_requires_connector_account`. Native Epic tools remain callable by
all authorized project writers. Per-request account delegation is not implemented.
An Unreal connector does not advertise UEFN placement, capture, or playtest
callbacks. A UEFN connector runs those only after the Python relay reports the
registered process id and project directory, and after the captured UEFN window
pid matches that process. `fortnite` and stream sources are refused on this
path (`capture_not_bound_to_editor`); they are not that editor instance.
`project_preflight` accepts only the registered project directory.
For example, **hosted** `playtest` arguments differ from the local example:

```json
{"_relay":{"project_id":"city","machine_id":"YOUR_EDITOR_MACHINE","request_id":"remote-observe-001"},"scenario":"observe","mode":"observe","source":"uefn","limits":{"max_seconds":30,"max_steps":12},"report":true}
```

First reconcile the queue's result; once it contains the local runner's `run_id`,
call hosted `playtest_status` with that `run_id` and a new scoped read request ID.
The queue operation completing means the local asynchronous runner started; its
own lifecycle and outcome determine playtest completion.

## Grounded authoring and bounded Scene Graph building

Hosted `prepare_authoring_context` and `author_verse` automatically gather exact
version digest/API results, how-to knowledge, core/workflow/architecture skills,
active studio/project skills and rules. Scene Graph is the default architecture;
choose `architecture:"device"` for an intended device workflow. Context carries
source references/hashes; missing required grounding prevents generation.

Call local `author_verse` (a hosted wrapper), or hosted `author_verse`, with:

```json
{"project_id":"city","request_id":"shop-author-001","intent":"Create a Scene Graph component for the approved shop interaction using the project's current rules.","uefn_version":"43.10","architecture":"scene_graph","max_repairs":1}
```

Optional `files:[{path,source}]` supports at most 8 files and 64 KiB total source.
The hosted authoring loop generates source, verifies current digest/release rules and
runs cloud `compile_check`. Only concrete source/compiler failures trigger up
to 0–2 repairs (default 1). Provider/transport/compiler uncertainty is not retried.
The result includes files/hashes and the exact `frontEndOnly:true` verdict. It
does **not** write local files or prove native BuildAll, asset reflection,
placement, validator, navigation or runtime success.

Local `build_scene_graph` adds explicit bounded native authoring: project scope,
`request_id`, `intent`, `uefn_version`, and `spec` with 1–32 entities (64 KiB cap).
Read the existing [Scene Graph spec](../skills/scene-graph-author/SKILL.md).
Use `dry_run:true` to plan. It gathers context, discovers Entity tools and checks
supplied Verse files before calling the existing entity/component authoring path.
Supplied files are **checked but not installed**; component classes must already
be compiled and available in the editor. Native BuildAll and validation remain
separate delivery gates. A non-dry run mutates the level within the explicit spec.
Non-dry `build_scene_graph` refuses prefab and `$texture` steps with
`unsupported_cross_transport_operation` before mutation. Those steps require a
separately identity-bound native operation; this wrapper never forwards them to
the independent Python relay. Dry runs may inspect such specs.

## Review an observable scene question

`review_scene` captures once and calls hosted `visual_review`. It sends no input,
creates no durable run, and does not automatically upload source/reference files.
Returned `capture` metadata identifies source, shot/window where applicable,
dimensions, time and hash. Example local `review_scene` arguments:

```json
{
  "project_id":"city", "source":"uefn", "request_id":"shop-review-001",
  "checks":[],
  "questions":{
    "sign_present":{"type":"noul","instructions":"Is the shop entrance sign visible in @image:frame?"},
    "view_state":{"type":"choice","instructions":"Which visible state describes @image:frame?","criteria":{"world":"The editor world is visible without a modal.","modal":"A modal obscures the editor world.","loading":"A loading screen is visible."}},
    "readability":{"type":"score","instructions":"How readable is the shop entrance sign in @image:frame?","criteria":["The sign cannot be read.","Only part can be read.","The full sign can be read."]},
    "sign_box":{"type":"box","instructions":"The visible shop entrance sign in @image:frame."}
  },
  "box_gates":{"sign_box":{"presence":"sign_present"}},
  "thresholds":{"yes":0.8,"no":0.2}
}
```

| Primitive | Interpretation |
|---|---|
| Noul | `noul` is yes probability. Defaults classify >=0.7 as yes, <=0.3 as no, otherwise uncertain. Ask one concrete observation. |
| Choice | Preserve named option probabilities. Confidence is a different field from the selected option's probability. |
| Score | Probability-weighted ordered rubric score; preserve rubric and distribution. This is not a physical measurement. |
| Box | Normalized `left/top/right/bottom`, possibly absent confidence. Require companion presence Noul and valid geometry. A box is not an absence detector. |

Hosted policy selects the inference provider. The review capability accepts up to
8 PNG/JPEG images, 280–1568 px per side,
**8 MiB total decoded image bytes**, 64 questions and bounded metadata. Adapter
limits can be tighter than provider limits. Provider-specific transport flags
stay hosted. Pair visual acceptance
with deterministic evidence. An error has no successful answers/observations;
uncertainty is not a negative answer. There is no automatic provider retry.

Use a fresh `request_id` for a new frame. Reconcile an uncertain call using the
same request ID and arguments; changing the ID is not a retry-safety mechanism.
Hosted `judge_state` supports text-only Noul/Choice/Score with project scope,
request ID, context and questions. Local `triage_project` uses it to rank measured
preflight causes, without repair or promotion of model relevance into fact.

## Local judge (client config `UEFN_PLAYTEST_JUDGE=local`)

The local judge is selected **only** by client configuration. No tool argument
selects or overrides it; hosted `visual_review` stays the default.

| Local environment | Default |
|---|---|
| `UEFN_PLAYTEST_JUDGE` | `hosted` (`local` opts in) |
| `UEFN_PLAYTEST_LOCAL_JUDGE_PINNED_URL` | **required**; empty refuses local mode. Comma list of operator-verified direct-engine URLs |
| `UEFN_PLAYTEST_LOCAL_JUDGE_URL` | `http://127.0.0.1:8205/v1`: a **direct** inference server, not a routing gateway |
| `UEFN_PLAYTEST_LOCAL_JUDGE_MODEL` | `qwen3.8-27b` |
| `UEFN_PLAYTEST_LOCAL_JUDGE_HOSTS` | empty; extra allowed host names, comma-separated |
| `UEFN_PLAYTEST_LOCAL_JUDGE_BACKENDS` | empty; extra accepted `/models` `owned_by` values for direct servers |

**Route authorization: the operator pin.**
- The operator verifies that a URL is one direct engine with no off-box fallback, then pins it in client config with `UEFN_PLAYTEST_LOCAL_JUDGE_PINNED_URL`. Only a trailing slash is ignored.
- Local mode requires the judge URL (`UEFN_PLAYTEST_LOCAL_JUDGE_URL`, or the default) to **exactly** match a pinned entry. Otherwise it is refused with `local_judge_route_not_pinned:not_pinned` or `local_judge_route_not_pinned:pin_mismatch`.
- Nothing a server reports (its `/models` metadata, `owned_by`, or headers) can authorize a route.
- The URL host must also be loopback, RFC 1918, link-local or ULA, or be listed in `UEFN_PLAYTEST_LOCAL_JUDGE_HOSTS`. URLs with credentials, a query or a fragment are refused.

**Checked at the start of every run, with no cache.**
- `playtest` checks before capture and before `playtest_run_create`; `review_scene` checks before capture.
- Each check covers the pin and a **fresh** reachability probe of the pinned backend. A prior success is never reused, so a backend that went down after an earlier good run refuses the next run before any capture or hosted record.
- The same check runs again before every frame.

**Supplemental checks** (they can refuse, never authorize; errors are named `local_judge_supplemental_refused:<reason>`):
- **Listing check.** `GET /models` must not look like a routing gateway. It is refused when:
  - the listing carries gateway `x-sb-*` headers;
  - a card has routing fields (`routes_offbox`, `offbox_tiers`), or is a `provider-chain` or `alias`;
  - the model is not listed;
  - `owned_by` is not a direct server (`vllm*`, `llamacpp`/`llama.cpp`, `llama-server`, `sglang`, or a value in `UEFN_PLAYTEST_LOCAL_JUDGE_BACKENDS`).
  - An unreachable backend or a malformed listing refuses too (`local_judge_unreachable`, `local_judge_bad_response`).
- **Response provenance.** A reply is refused and discarded when:
  - it has no `model` id;
  - it names another model;
  - gateway headers show another backend or a fallback.

On a dedicated inference box, the verified direct engine for `qwen3.8-27b` is its vLLM container on port 8205 (`http://<judge-host>:8205/v1` from LAN clients). The StudioBrain model-manager gateway on :7077 is **refused** and must not be pinned: it can fall back to another provider after it has received the image, and the supplemental listing check refuses it anyway.

**Residual trust.** The client trusts the operator who pins the URL. The pin is the authorization. The client cannot inspect the process behind the port; the supplemental checks only catch a pinned endpoint that visibly behaves like a router or answers with another model.

**Inference stays local; the run's selected screenshots go to its private evidence** (VISL-560).
- Screenshot delivery is independent of the judge. A connected run with its project scope uploads its selected frames (start, transitions, final/error; at most 10 + 2) as `kind:"screenshot"` through the private run evidence path (`POST /mcp-api/playtests/evidence`) during the run, before the terminal update and the report, so the hosted report can show them.
- The frames sent to the local judge each step are not uploaded. Logs, preflight reports, runner-error receipts and attachments stay local.
- `UEFN_PLAYTEST_LOCAL_MEDIA_ONLY=1` (operator opt-out) keeps everything local, screenshots included. Malformed values are refused before capture or run creation. Run metadata records `screenshots:"run_evidence"` or `screenshots:"local"`.
- Everything kept local is written under `<run dir>/local-media/`, with a local receipt `{id:"local:<sha>", retained:"local", local_path, sha256, bytes, kind}`.
- A refused screenshot upload (for example `409` on a finished run) is not retried; the run ends with that reason, as for hosted runs.
- The explicit `upload_playtest_evidence` and `share_playtest_clip` tools are separate deliberate calls and are unchanged.

**What still leaves the client in local mode** (hosted run bookkeeping):
1. `playtest_run_create`:
   - project/org scope, `client_id`, `request_id`, scenario name, limits;
   - `metadata`: caller `metadata`, `scenario_definition` (including question text), mode, source, island code, hostname, agent name, client version, `judge:"local"`, `media:"retained_locally"`, `screenshots`, `judge_calibrated:false`, `judge_advisory:true`.
2. `playtest_run_update` (every 5 steps and at the end):
   - lifecycle and outcome, reason, metrics (steps, inputs, per-step ms);
   - observation events: step, state, frame SHA-256, capture time, model id, served backend, `calibrated`/`advisory`/status flags, answer values, invalid answer ids/reasons, `checks_run`/`checks_unsupported`;
   - the evidence manifest: source, status, `local:` ids;
   - evidence warnings and omitted counts.
3. `playtest_run_get` stop polls and `playtest_run_stop`, including the stop reason.
4. The selected screenshots as private run evidence, unless `UEFN_PLAYTEST_LOCAL_MEDIA_ONLY=1`.
5. `playtest_report_generate`, unless `report:false`. The report is built from the metadata above and the committed screenshots (none in local-only mode).

**Local answers are advisory.**
- `mode:"control"` is refused before capture or run creation.
- The runner records observations only. Local answers never drive rule transitions, `box` click targets, input, or the runner's login/disconnect stops.
- A run ends `OBSERVED`, or `CONTROLLER_REVIEW` when any answer is invalid. `PASS` stays tied to an independent native witness and cannot come from a local answer.
- Validation is strict. Missing, non-numeric or out-of-range values are rejected; so are a choice that does not cover exactly the declared options, does not sum to 1 (±0.02) or ties, a rubric of the wrong length, and a box without a presence value or with invalid geometry. Nothing is clamped or renormalised: a partial `{"world":0.6}` is rejected, not turned into confidence 1.
- Receipts carry `calibrated:false` and `advisory:true`.
- Requests use `temperature:0` and `chat_template_kwargs.enable_thinking:false`.

**Unsupported checks are explicit.**
- Local mode answers **typed questions only** (noul/choice/score/box; a box needs a presence noul).
- `playtest` needs a scenario object whose initial state has typed questions. Those questions are asked each step, and rules and transitions are not applied.
- The default observe flow (named `gameplay` pack) and `review_scene` with only named checks (`layout`, `concept_match`, ...) are refused **before capture** with `local_judge_requires_typed_questions: unsupported checks [...]`.
- Results and observation events report `checks_run` (typed question ids) and `checks_unsupported` (named packs that were not evaluated).

### Opt-in local control benchmark (`UEFN_PLAYTEST_LOCAL_CONTROL_BENCHMARK=1`)

Local mode stays advisory by default: `control` is refused while
`UEFN_PLAYTEST_JUDGE=local`. For an operator-run character-control
benchmark only, setting `UEFN_PLAYTEST_LOCAL_CONTROL_BENCHMARK=1` in the
client environment lets validated local answers drive a `control`
scenario. Before any route probe,
capture or run record, it requires:

- any caller: local stdio, or an authenticated LAN/HTTP caller (owner
  ruling);
- no editor-relay binding;
- `source:"fortnite"`.

All of these still apply:

- the operator pin (`UEFN_PLAYTEST_LOCAL_JUDGE_PINNED_URL` must match the
  judge URL) and the per-run reachability probe, before capture and run
  creation, plus the per-frame probe;
- strict answer validation: missing, out-of-range or incomplete answers end
  the run as CONTROLLER_REVIEW with no input;
- every control guard is unchanged: a fresh exact-window capture
  (HWND/PID/process start), geometry, foreground, the exact-frame recapture
  rule when an input frame-age limit is set (`UEFN_PLAYTEST_INPUT_MAX_AGE_MS`;
  off by default), bounded actions, input release, stop and deadline
  checks, and one control runner at a time;
- no separate benchmark action list (owner ruling): every action type and
  key that the normal control runner allows is accepted. The only
  exception is the `systemone` transport, which refuses box questions and
  point actions. A `stop` choice ends the run as STOPPED/`benchmark_stop`
  before any input. `stop` is benchmark-only: a hosted or advisory scenario
  containing it is refused before run creation;
- PASS still needs its deterministic witness. Media stays local;
  `calibrated:false`, and run metadata and events carry `judge:"local"` and
  `benchmark:true` (`judge_advisory:false`);
- per-step timings in the input events and in `playtest_status.step_timings`,
  including refused, timed-out and early-stopped steps such as `hosted_stop` (with `phase` and `reason` for the
  phase reached). The phases are disjoint:
  - `model_decision_ms`: the whole judge call. Within it, `probe_ms` is the
    route probe and `model_request_ms` the inference;
  - `pre_press_ms`: freshness and identity checks, excluding `recapture_ms`;
  - `recapture_ms`: the single exact-frame recapture, when one happens (measured even when that capture throws);
  - `input_ms`: bridge dispatch.

An unavailable or mismatched route, an invalid choice, a judge timeout or a
changed frame stops before input.

#### Local judge transports (`UEFN_PLAYTEST_LOCAL_JUDGE_TRANSPORT`)

- `openai` (default): `POST {url}/chat/completions` on a pinned direct
  engine (e.g. qwen3.8-27b on vLLM). The supplemental `GET {url}/models`
  check expects the OpenAI listing `{data:[{id, owned_by}]}`.
- `systemone`: `POST {url}/systemone` in TypeSafe System One format (e.g.
  Mapika decider-4b v3, FP8). The body is
  `{model, state:{frame:<ref>}, questions, assets:{<ref>:{type:"image",format:"png",data_base64}}, independent:false}`
  (joint mode). Only `noul`, `choice` and `score` are sent. The server has
  no `box` support (it answers 422), so a benchmark scenario that needs a
  box question or a point action is refused before run creation, with no
  stripping; a direct `review` with a box question is refused too. Answers
  are mapped into the existing shapes (`noul` to `p_yes`; `choice` and
  `score` probabilities, with score keys `"0".."n-1"`) and pass the same
  strict validation. The supplemental listing check accepts the decider's
  `GET {url}/models` shape, `{models:[{name, description, release_date}]}`,
  and requires the configured model name in it. Routers are still refused:
  `x-sb-*` headers, `routes_offbox`/`offbox_tiers` fields, or
  `provider-chain`/`alias` owners. Every response must name the configured
  model id (provenance).

The same operator pin applies to both: the judge URL must exactly match
`UEFN_PLAYTEST_LOCAL_JUDGE_PINNED_URL`. Advisory and hosted runs are
unchanged.

#### No extra benchmark gates (owner ruling)

The benchmark follows the existing crew setup and adds no gates beyond the
existing window-identity checks: HWND/PID/process start, geometry and the
foreground root, so a press never lands in the wrong window. There is no
second-frame agreement check, no start-of-run timing check, no engine-load
check and no per-judgment latency limit. A slow local judgment still
proceeds to a press when the frame identity matches (and, if one is set,
within the optional frame-age limit below).

#### Input frame-age limit (`UEFN_PLAYTEST_INPUT_MAX_AGE_MS`)

Optional and **off by default** (owner ruling; #261). Unset, a capable bridge
gets no age check: the judged frame's scoped shot is pressed with no recapture
and no `max_age_ms`. `UEFN_PLAYTEST_INPUT_MAX_AGE_MS` (positive integer ms) opts
in; an invalid value is refused before capture or run creation. It applies to
every control run, hosted or benchmark. Window identity, geometry and the
foreground root are checked on every press either way.

**Bridge negotiation** (from the bridge `ping`):

- `capabilities.input_max_age_optional: true` (bridges from #261 on): the
  configured value is used as is; unset means no age check. The bridge also
  advertises `input_max_age_ms` as the type bound (2^31-1) of an explicit value.
- Older bridges keep their guard. Unset means 3000. The press age is
  `min(configured or 3000, capabilities.input_max_age_ms or 3000)`. That
  covers the deployed Dec 1 bridge (1..3000, nothing advertised) and #260-era
  bridges that advertise a 60000 cap.

**Which frame is pressed** when a limit applies:
- A judged frame younger than the press age is pressed directly.
- A judged frame older than the press age but younger than the configured
  limit gets ONE fresh capture of the same window right before the press.
  That capture must have the same HWND/PID/process start and geometry; the
  bridge also re-checks the exe and the foreground root. Pixel changes are
  allowed here (owner ruling).
- A judged frame older than the configured limit falls under the exact-frame
  recapture rule, which refuses if pixels or identity changed.

**Records.** `step_timings` and the input event's `frame_ages` record
`judged_frame_age_ms`, `press_frame_age_ms`, `bridge_max_age_ms` (`null` when
off), and `press_refresh` when a fresh capture was taken.

#### Window pin (`window` argument)

The optional playtest argument `window: {hwnd, pid, process_started}` names
the instance from the operator's yield. It is control mode only and is
refused on the editor relay.

- The first control capture, taken before run creation, must match it
  exactly; otherwise the run is refused with `window_pin_mismatch` and no
  run is created.
- Every later capture, including press refreshes, must keep matching it.
  A mismatch stops the run before input.
- A malformed pin is refused with `invalid_window_pin`.

### Hosted-to-local judge fallback (owner-approved)

The hosted judge stays the default for control runs. Setting
`UEFN_PLAYTEST_JUDGE_FALLBACK=local` arms a single fallback to the
configured local judge. That judge uses the existing local env:
`UEFN_PLAYTEST_LOCAL_JUDGE_URL`, `_PINNED_URL`, `_TRANSPORT` and `_MODEL`
(for example decider-4b over `systemone`). With the variable unset,
behaviour is unchanged.

- **Trigger.** Two CONSECUTIVE hosted judgments each take longer than
  `UEFN_PLAYTEST_JUDGE_FALLBACK_SLOW_MS` (an integer, 500-60000, default
  3000). A fast judgment resets the count. The run then switches to the
  local judge for the rest of that run.
- **The triggering judgment counts.** Its answer is used if the frame-age
  and identity checks pass. The switch is attempted between steps, never
  between judging and the press, and local judging starts at the next step.
- **Same checks as local mode.** At switch time the runner checks typed
  questions in every state and the transport limits (no box under
  `systemone`). It then applies the operator pin and a fresh route probe.
- **Refusal keeps hosted.** If the local judge is unreachable or refused,
  that is recorded and the run continues on hosted; the switch is
  attempted once per run.
- **Scope.** Local control in this mode does not need
  `UEFN_PLAYTEST_LOCAL_CONTROL_BENCHMARK`, but it does need the pin and the
  #253 scope: no editor relay and the Fortnite source. LAN (authenticated)
  callers are allowed (owner ruling). Outside that scope the fallback is recorded as disabled
  (`metadata.judge_fallback = {enabled:false, reason}`) and the run stays
  hosted.
- **No other gates.** The existing window-identity checks still apply to every
  press, and the optional frame-age rule (`UEFN_PLAYTEST_INPUT_MAX_AGE_MS`)
  when it is set.
- **Records:**
  - `metadata.judge_fallback = {enabled:true, to:"local", slow_ms}` at
    run creation;
  - every step records which judge decided it, in `step_timings[]` as
    `{judge:"hosted"|"local", model, model_decision_ms}`;
  - each switch attempt is recorded as `judge_switch:{from:"hosted",
    to:"local", model, url, reason:"slow_x2", latencies_ms:[a,b], at_step,
    status:"switched"|"refused", error?}`, in `step_timings[]`, as a
    `judge_switch` event, in `playtest_status.judge_switches`, and in
    `judge_switches` on the finishing update. Run metadata is fixed when
    the run is created, so the switches are reported in these places
    rather than in metadata.

## Check packs, references and sampled frames

Call `call_hosted_mcp({tool:"list_visual_checks",arguments:{}})` for current
metadata. Packs: `preflight`, `layout`, `readability`, `reference`, `obstruction`,
`contact`, `navigation`, `animation_temporal`, `cinematic`, `ui`, `gameplay`,
`cause_relevance`. Required roles/native evidence are declared. Pack questions
have prefixes, e.g. `contact__floating`. The local review default is `layout`.

Reference example for local `review_scene`:

```json
{"project_id":"city","source":"uefn","reference_source":"shop-reference","checks":["reference","contact","readability"],"target":"the shop entrance","context":{"reference_revision":"approved-design-03"},"request_id":"shop-reference-review-001"}
```

Register that reference source locally first. Match camera, scale and target;
retain its hash. The pack compares design, silhouette and palette independently.
This compares the supplied images; it does not certify actual Fortnite gameplay
scale. Native bounds apply only to the selected objects and do not prove player
clearance, collision behavior or navigation.
The wrapper accepts one current and optional reference source. For before/after
images, use hosted `visual_review` with private uploaded evidence:

```json
{
  "tool":"visual_review",
  "arguments":{
    "project_id":"city", "request_id":"animation-review-001",
    "evidence_images":[
      {"id":"current","role":"current","run_id":"RUN_ID","evidence_id":"CURRENT_IMAGE_ID"},
      {"id":"before","role":"before","run_id":"RUN_ID","evidence_id":"BEFORE_IMAGE_ID"},
      {"id":"after","role":"after","run_id":"RUN_ID","evidence_id":"AFTER_IMAGE_ID"}
    ],
    "checks":["animation_temporal"], "target":"the companion character",
    "context":{"before_ms":0,"after_ms":200,"animation":"idle-to-follow"}
  }
}
```

Direct `images` use `{id,role,format:"png"|"jpg"|"jpeg",data_base64}`.
Each role occurs once; named images can be referenced with `@image:id`.
`animation_temporal` requires current/before/after. This is sampled comparison,
not raw video inference or proof of continuous contact, smoothness or timing.

## Window, USB, NDI, stream and frame-file sources

`list_playtest_sources` returns names/types without credential URLs.
`capture_playtest_frame({source,window?})` never focuses or falls back to a
desktop/monitor. `fortnite` and `uefn` are native scoped windows; `window` can pin
HWND/PID/process-start. Configure other sources in local `UEFN_PLAYTEST_SOURCES`:

```json
{
  "shop-reference":{"type":"image_file","path":"D:/Review/approved-shop.png","maxAgeMs":604800000,"label":"Approved reference"},
  "usb-card":{"type":"usb","inputFormat":"dshow","device":"video=USB Video"},
  "ndi-game":{"type":"ndi","name":"Studio PC (Game)"},
  "lan-game":{"type":"stream","url":"rtsp://192.0.2.20/game"},
  "latest-frame":{"type":"image_file","path":"D:/Capture/latest.png","maxAgeMs":3000}
}
```

Replace device/path/address with an existing configured source. File mtime must
fit `maxAgeMs`; files already need valid image dimensions. Give static references
an appropriate retention period, without loosening live producer freshness.
USB formats: `dshow`, `v4l2`, `avfoundation`. Streams use ffmpeg (override executable
with `UEFN_PLAYTEST_FFMPEG`), one bounded frame and a 12-second timeout. NDI needs
an ffmpeg build with `libndi_newtek`; the suite does not install that support.
Supported stream schemes: HTTP(S), RTSP(S), UDP and SRT.

External sources have `input_mapping:null`: observation/review only. Control
accepts only `fortnite`/`uefn`. A capture feed never grants another machine's
input mapping. Keep credential URLs local; ffmpeg stderr is not returned.

## Run, status, stop

Observation-only `playtest` example:

```json
{"project_id":"city","scenario":"observe","mode":"observe","source":"fortnite","checks":["ui","gameplay"],"limits":{"max_seconds":30,"max_steps":12},"metadata":{"source_revision":"ACTUAL_SHA","p4_cl":22217,"git_pr":"ACTUAL_PR"},"request_id":"city-observe-001","report":true}
```

The tool returns immediately with `run_id`. Use `playtest_status({run_id})` and
`stop_playtest({run_id,reason})`. Local evidence is under
`UEFN_PLAYTEST_STATE_DIR` or `<UEFN_PROJECT_PATH-or-home>/.uefn-mcp/playtests/`.
Saved running state after a process restart becomes interrupted/NOT_WITNESSED;
it is not resumed. Repeating a completed run's create request does not replay it.

For control, use the existing owner's scope and any required input-lane handover.
Have the intended client window foreground. Inspect `list_playtest_scenarios`
before executing; built-ins are `observe`, `interact`, `join_published`.

```json
{"project_id":"city","scenario":"interact","mode":"control","source":"fortnite","target":"the companion summon button","witness":{"kind":"log_contains","path":"D:/Logs/playtest.log","text":"PLAYTEST companion_summoned run=city-001"},"limits":{"max_seconds":30,"max_steps":15,"no_progress_steps":4},"request_id":"city-interact-001","report":false}
```

Use real instrumentation and a marker specific to the acceptance event. Only new
log bytes since run start count. Missing/rotated logs or absent markers downgrade
visual PASS to NOT_WITNESSED. Without a witness, `interact` completes as OBSERVED.
`join_published` requires `code:"1234-5678-9012"` and an already signed-in client.
It records intended code; actual joined-version identity needs independent proof.
There is no built-in party-management or universal recovery recipe.

Custom scenarios use `{name,initial,states:{state:{questions,rules,box_gates?}}}`.
Ordered rules choose the first match with `action`, `next` and/or `outcome`.
Conditions are `{question,gte?,lte?,choice?}`, `{all:[...]}` or `{any:[...]}`.
Missing answers cannot satisfy thresholds. No matching rule yields
CONTROLLER_REVIEW. PASS requires a `log_contains` witness. Arbitrary code and
model-selected tool names are not actions.

| Action | Exact fields beyond `type` |
|---|---|
| click | `box` question ID, `presence` Noul ID; code uses guarded box center. |
| key | One allowlisted `key`. |
| hold | `key`, integer `ms` (required; 1–1,800,000, a type bound equal to the run ceiling, no policy cap). The bridge attempts key-up in `finally` and rechecks focus during the hold. Stop and the run deadline release it. |
| ptt | The game's configured push-to-talk `key`, integer `ms` (required; same bound as `hold`). Uses the same guarded key hold. |
| voice | `source` (a `play_clip_to_virtual_mic` source: clip id, hosted /voice/ wav, or a workspace wav) and `device` (playback name of the virtual cable). Optional: `key` (default `UEFN_PLAYTEST_PTT_KEY`; no built-in default), `gain_db` (-12 to +6), `lead_ms`/`tail_ms` (default 300). Holds the PTT key through the guarded bridge `ptt` while the clip plays. Playback starts only after the bridge confirms the guarded key-down on the verified window (`input_status` = `held`), plus `lead_ms`; the key is released `tail_ms` after playback ends. The measured clip length plus `lead_ms` and `tail_ms` must fit the run deadline (`voice_exceeds_run_deadline`). Focus/identity loss ends the hold and stops playback; stop and the run deadline release the key and stop playback. Needs a bridge with `hold_max_ms`, `input_cancel` and `input_status`. |
| mouse_hold | `box`, `presence`, `button` (`left`, `right` or `middle`) and integer `ms` 1–2000. Uses the guarded box center and rechecks the hit target during the hold. |
| gamepad | Xbox 360 report `state` and integer `ms` 1–2000. Requires a working local ViGEm transport. |
| text | 1–128 printable characters in `text`; guard per character. |
| wait | Integer `ms` 0–2000. |
| close_client | None. Normal WM_CLOSE to Fortnite only. |

Scenario keys: the bridge's set, `a`–`z`, digits, `tab`, `escape`/`esc`, `enter`,
`space`, `backspace`, arrows and `shift`. Extra fields and Ctrl/Alt/Win chords are rejected.
Bridges advertise `ping.capabilities.hold_max_ms`, `input_cancel` (lock-free cancel of a hold by
its `input_id`; the key is released at the next 50 ms tick) and `input_status` (lock-free:
`pending`, `held` only after the guarded press re-passed identity and foreground, then `released`). A bridge without them (for example a
Dec 1 install) keeps `hold`/`ptt` at 2000 ms: longer holds and `voice` are refused before run
creation with `<type>_duration_bridge_cap_2000` / `voice_bridge_required`; refresh that seat's
capability receipt (`ping`) after updating its bridge.

Every input consumes a scoped capture shot (one use) with exact executable,
HWND/PID/process-start, unchanged geometry and matching foreground root.

**Input frame age is optional and off by default** (owner ruling). Set
`UEFN_PLAYTEST_INPUT_MAX_AGE_MS` (positive integer ms) to opt in: the runner then
recaptures the exact judged frame when it is older than the limit and sends the
limit as `window_input` `max_age_ms`, which the bridge and the gamepad worker
enforce. Unset, the judged shot is pressed with no age check and no `max_age_ms`.
Bridges that predate this (no `ping.capabilities.input_max_age_optional`) keep
their 3000 ms guard: the runner sends `max_age_ms` <= 3000 and applies the same
recapture rule. Clicks must be in capture bounds
and hit the same window. Mouse holds use the same point checks. Focus is never stolen. Windows lacks atomic
foreground-plus-input dispatch; repeated guards reduce the race, and an error
after dispatch can have a partial effect. Never retry on the consumed shot.

### Windows virtual gamepad

Use `playtest` in `control` mode on a physical Windows seat with an existing
ViGEmBus installation. The bridge uses the ViGEm client DLL from `vgamepad` if
that package is already present in the bridge Python environment. Set
`UEFN_VIGEM_CLIENT_DLL` in the bridge's environment to use a specific installed
DLL by absolute path. Project setup copies the Python adapter alongside the
bridge. Driver and DLL provisioning remain part of fleet setup.

A control scenario that declares `gamepad` checks the bus before opening a
hosted run. `gamepad_unavailable` includes the reason and leaves the caller free
to select an explicit keyboard/mouse scenario. The support check opens and
closes a bus connection without creating a controller. During an action, the
bridge attaches a temporary controller, rechecks window guards (and capture age when a limit is set),
then holds one report. Cleanup sends a neutral report, removes the target and
disconnects. The ViGEm worker has a six-second timeout and owns its bus handle.
The bridge reports a timed-out action as `partial_or_unknown` and refuses a
new gamepad request while worker termination is pending. XInput reports
are visible system-wide during the action. A local
receipt records transport dispatch, and the game's response needs its own witness.

For example, a D-pad right hold can open Talk on a game with that binding.

```json
{"type":"gamepad","state":{"buttons":["dpad_right"]},"ms":600}
```

`state` accepts `buttons` (`a`, `b`, `x`, `y`, `lb`, `rb`, `ls`, `rs`, `start`,
`back`, `dpad_up`, `dpad_down`, `dpad_left`, `dpad_right`), `left_stick` and
`right_stick` as signed integer `[x,y]` pairs (`-32768`–`32767`), and
`left_trigger` and `right_trigger` as integers (`0`–`255`). Omitted controls are
neutral. Opposite directions on one D-pad axis are rejected. For voice checks,
PTT dispatch and named-device clip playback need a receiving-client recording
to establish audible delivery.

| Limit | Default | Range |
|---|---:|---:|
| max_seconds | 60 | 1–1800 |
| max_steps | 100 | 1–1000 |
| no_progress_steps | 10 | 1–100 |
| settle_ms | 120 | 0–2000 |

Budgets are checked between operations; an in-flight capture/model/upload can
extend wall time. Local stop checks occur between capture/judge/action. Hosted
stop is polled every five steps. A request acknowledgement is not final stopped
proof. One local control runner is active at once. Login/disconnection, stale
capture, rejected input, no matching rule and no progress retain explicit reasons.
Outcomes: PASS, FAIL, OBSERVED, NOT_WITNESSED, CONTROLLER_REVIEW, ERROR, STOPPED.
Frontier models plan/review; typed observations and code drive each declared step.

### Console platforms (draft, gated off)

`playtest` takes `platform`: `pc` (default), `xbox` or `ps`. Console runs are a
DRAFT runner contract (BMON-1313). They are refused by default and stay refused
until console capture (BMON-1312) and the reviewed controller map (BMON-1311) are
proven. The shared contract that the runner, the 1312 bridge and the 1311 map
use is `src/data/console-route-contract.json`. It covers route IDs, capture
identity, the control input shape and the action-map binding.

| Route (`source`) | Platform | Bridge v7 (#257) status | Process image |
|---|---|---|---|
| `console:xbox` | xbox | capture supported, `capture_only:true`, every input refused | Gaming App package, directly owned or a verified child of Windows Application Frame Host |
| `console:ps_remote_play` | ps | reserved (refused) | `RemotePlay.exe` |
| `console:chiaki` | ps | reserved (refused) | `chiaki.exe` |

Dragoncrew captured Xbox Remote Play from its application frame. The bridge
checks the hosted Gaming App child independently of the frame host. If the
child identity changes during the run, observation stops.

The contract's `bridge_route_status` table records which routes each bridge
version positively supports. Bridge v7's ping lists no routes, so the runner
reads this pinned table for the reported version. A bridge version without a
table supports no console route, so v6 is refused. Generic `window_input` or
gamepad health from the bridge never counts as console evidence.

**All console control is off.** No bridge version supports control on any
route. Control stays off until BMON-1311 provides both a reviewed
route-specific transport and a reviewed action map.

A non-pc run must pass every check below before any capture, judge call or
hosted run record is made.

1. **Opt-in.** Client config must set `UEFN_PLAYTEST_CONSOLE=1`.
   - Otherwise: `console_playtest_disabled`.
2. **Source.** `source` must be a route from the table above for that platform.
   - Otherwise: `console_source_required`, `unknown_console_source` or `console_source_platform_mismatch`.
3. **Actions.** Only `controller` and `wait` actions are allowed.
   - Keyboard, mouse, text and raw `gamepad` actions return `console_requires_controller_choices`.
   - On a pc run, `controller` actions return `controller_choice_requires_console_platform`.
4. **Bridge route support.** The bridge's version must have a pinned table, and the route must be marked supported in it.
   - Otherwise: `console_capture_target_unverified: bridge_version_unsupported:<v>`, `route_reserved:<route>` or `route_not_supported:<route>`.
   - A control run on a capture-only route returns `console_control_transport_unverified: route_capture_only:<route>`.
5. **Reviewed action map.** Client config `UEFN_PLAYTEST_CONSOLE_ACTION_MAP` must name a `.json` file with these fields:
   - `schema:"uefn-console-action-map/2"` and a matching `platform`;
   - `review:{status:"reviewed",ticket:"BMON-1311",reviewer,reviewed_at,receipt}`;
   - `routes:{<route>:{capture:{status,receipt},control:{status,receipt}}}`, which binds the route;
   - `choices:{<choice>:<gamepad state>}`, covering every choice the scenario can send.

   Otherwise: `console_action_map_unverified: <reason>`. The route's `capture.status` must also be `verified` with a receipt; otherwise `console_capture_target_unverified: no_verified_capture_receipt`. Passing this step is enough for an observe run.
6. **Control (future).** A control run needs all of these:
   - a route whose bridge status supports control;
   - a verified `control` receipt in the binding;
   - a controller that can attach right now. This is required but never sufficient on its own.

   Otherwise: `console_control_transport_unverified: <reason>`.

Controller choices are:
- face buttons: `a_button b_button x_button y_button`
- d-pad: `dpad_up/down/left/right`
- sticks: `left_stick_up/down/left/right`, `right_stick_up/down/left/right`
- bumpers, triggers and stick clicks: `lb rb lt rt`, `ls_click rs_click`
- `menu view`

Choices are named by Xbox position. The PS labels are cross, circle, square,
triangle, L1/R1/L2/R2/L3/R3, options and touchpad press.

```json
{"type":"controller","choice":"x_button","ms":600}
{"type":"controller","from":"move","ms":400}
```

`ms` is required for every choice (1–2000), sticks included. With `from`, the
named question must be a `choice` question whose option keys are all controller
choices. Console runs also send the judge (hosted or local)
`context.input_vocabulary:"controller"` plus the platform's choice labels.

A judged choice is accepted only if all of these hold:
- the answer's probabilities cover exactly that question's declared options;
- each probability is within [0,1] and they sum to 1;
- exactly one option has the top probability, and it is the answered choice;
- its `choice_probability` is at least 0.6.

Otherwise the run ends as CONTROLLER_REVIEW with no input, and the reason is one
of `controller_choice_invalid: <why>`, `controller_choice_ambiguous` or
`controller_choice_uncertain`. The input receipt records
`confidence_measure:"choice_probability"` and its value.

The reviewed map turns each choice into an Xbox 360 report. That report is sent
as the plain bridge request
`{cmd:"window_input",shot,window,action:{type:"gamepad",state,ms},max_age_ms}`.
The bridge works out the console target from the shot.

All existing guards apply unchanged: frame freshness, exact-frame recapture,
window identity, local and hosted stop, budgets, and no-progress review. Each
console frame must also match the 1312 capture identity:
- `capture_version` 1, the route's target, backend `printwindow`, and `capture_only:true` on a capture-only route (a `capture_only` frame never feeds a control run: `console_capture_only`);
- an allow-listed process image;
- `cloaked:false`, an empty owner chain, and a window class that is not a shell
  class;
- the Xbox package family, for the xbox route.

The frame must also have the same HWND/PID/process start as the run's window.
Otherwise the run stops with `console_capture_identity_unverified` or
`console_window_lost`. A frame is kept as run evidence only after it passes
these checks. A rejected frame, or one captured while a stop was pending, never
becomes image evidence.

Unverified PC intent to controller reference (BMON-1311 reviews it):

| Intent | PC | Xbox | PS |
|---|---|---|---|
| interact (hold) / reload (tap) | E / R | X | square |
| jump, menu confirm | Space / Enter | A | cross |
| move | W A S D | left stick | left stick |
| sprint / crouch | Shift / C | left / right stick click | L3 / R3 |
| menu back / game menu | Esc | B / menu | circle / options |
| map | M | view | touchpad press |

Console windows reach a judge only through a `playtest` run that passed this
preflight. The shared capture helper serves a `console:*` source only with the
context that preflight admitted. `review_scene` and `review_placement` refuse a
console `source` or `reference_source` before any capture or upload, with
`console_source_requires_playtest_preflight`. `capture_playtest_frame` refuses
console sources for the same reason.

No live console claim is made. Each of these needs its own receipt on a
released build before it counts as supported:
- a two-agent shared party;
- Game Pass cloud play;
- PlayStation.

Browser-hosted Remote Play is not a 1312 capture target. An earlier Xbox recording used a shared
ApplicationFrameHost window, which #257 refuses; a witness from a native Xbox content window is still needed.

## Preflight, triage and native placement

See [EPIC-CAPABILITIES.md](EPIC-CAPABILITIES.md) for detailed scope/cache semantics.
`project_preflight` example:

```json
{"projectPath":"D:/Projects/City","files":["Content/Verse/shop_controller.verse","Content/Props/SM_Counter.uasset"],"references":[{"from":"Content/Verse/shop_controller.verse","to":"Content/Props/SM_Counter.uasset"}]}
```

Expected revisions: `{gitHead,files:{path:sha256},p4:{path:headRev}}`.
Build receipts: `{kind,status,projectPath,sourceRevision,sourceHashes,capturedAt}`.
HEAD matching is `revision_only`; selected-hash matching is
`matches_selected_files`; mismatches are stale and missing identity is unbound.
These do not authenticate a supplied receipt or cover unselected source.
Git dirty state covers selected tracked files; P4 head/have/delete are distinct.
Explicit edges are not a native dependency scan. Nothing builds, syncs or submits.
`triage_project` adds project scope and `failure_description` for evidence relevance
ranking; measured facts remain authoritative and no repair runs automatically.

For selected unique actor label `ShopCounter`, `placement_probe` example:

```json
{"actors":["ShopCounter"],"probes":[{"id":"support","kind":"support","actor":"ShopCounter","profile":"BlockAll","distance":150,"start_offset":5},{"id":"clearance","kind":"capsule","profile":"Pawn","start":[0,0,100],"end":[300,0,100],"radius":35,"half_height":90}]}
```

Replace coordinates/profile with the real question's geometry/policy. Units are
Unreal centimeters. Exact loaded object paths work; labels/names resolve only in
the current selection. At most 20 actors/20 probes; no full-level scan or loading.
Line probes require start/end/profile, support samples below an actor's AABB,
capsule adds radius/half-height. Missing native APIs remain unavailable.

`review_placement` combines those arguments with `review_scene` scope/source and
returns REVIEW_REQUIRED. Transforms, AABBs, component references, collision
settings and explicit trace hit/miss stay independent from visual judgments.
AABBs are not overlap proof, support is one sample, and a capsule sweep is not a
navigation path. Editor-world collision can differ from cooked sessions.
Navigation/runtime remain NOT_WITNESSED until appropriate actual witnesses exist.

## PCG, animation, cinematics, profiling, Blender and mobile preview

Start with `discover_editor_capabilities({engine:"uefn",query:"pcg",refresh:true})`.
Use `engine:"unreal"` for a separate UE editor. Search `retarget`, `sequenc`,
`profil`, `import`, `actor` as needed. Returned instructions/schemas are the
installed contract; workflow matches are hints. Raw relays are `call_epic_mcp`
(UEFN, loopback 8010 default) and `call_unreal_mcp` (UE, 8011). Generic Epic
default is 8000. Client tool groups are distinct from Epic toolsets.

| Loop | Iteration and evidence |
|---|---|
| PCG / level design | Read installed PCG skill/examples, change one graph/seed batch, inspect counts/bounds and contact/routes. Retain graph/seed/output identity and required native movement/trace evidence. Avoid parallel evaluation of actors sharing a graph. |
| Animation / IK | Reuse adopted project skeletons/mappings, discover retarget schemas, compare known poses. Retain skeleton/retarget identity, frame times and state/notify; sparse images do not prove smoothness. |
| Cinematics | Discover sequence/camera schema, change one binding/timing segment, review known sequence times. Retain framing images plus native subtitle/audio/timing cues. |
| Profiling | Capture the same scenario before/after through discovered native tools; use build_performance_audit and its skill for saved traces/results. Real FPS/memory/cooked-size measurements need native data, not visual estimates. |
| Blender / import | Version source/export manifests; iterate units/axes/pivots/materials/collision; discover receiving import schema. Retain hashes/paths, readback and validator. Blender Send to Unreal is separate tooling; UEFN support is not implied. |

43.00 adds PCG, IK Retargeter, Sequencer, native profiling and Exec Python.
43.10 adds the Fab Toolset. Exact installed names must come from discovery. See `epic-valkyrie-mcp`,
`epic-unreal-mcp`, `uefn-production-loops` and project-specific pipelines.
The retained 826-tool inventory contains PCG, Sequencer/ControlRig, profiling,
Scene Capture and Python schemas; it has no tool name containing Retarget or
Blender. Those workflows still require actual installed discovery or their
separate DCC/import pipeline.

For mobile, use Epic's [Mobile Preview Session](https://dev.epicgames.com/documentation/fortnite/mobile-preview-session-in-unreal-editor-for-fortnite?lang=en-US)
workflow and discover any installed native controls. Record preview mode/device
profile and compare UI/framing with matching reference captures. External video
capture sources are observe-only. Use a physical mobile-device witness for
mobile execution and performance.
Epic limits Mobile Preview to Live Edit; it cannot launch published/private
islands. Its cooked PC data does not establish physical-device memory/performance.
On a scoped PC window, use mouse clicks for on-screen touch buttons or WASD for
movement. The virtual gamepad requires that the scoped playtest window remain
in the foreground.

## Private evidence and report lifecycle

Hosted tools: `visual_review`, `judge_state`, `list_visual_checks`,
`playtest_run_create/get/list/update/stop`, `playtest_report_generate/get`.
Updates require `client_id`, `expected_revision`, `event_id`. Reconcile conflicts
or uncertain responses by reading the run, not changing IDs and replaying writes.

The client retains every completed observation and start/transition/final
captures; hosted events batch every five steps. Metadata records actual code,
Git/Lore PR, P4 CL, host, agent/client and source versions when supplied; it does
not independently verify them. Missing evidence stays missing.

Set `report:false` when additional evidence needs upload after the run. Local
`upload_playtest_evidence` example:

```json
{"project_id":"city","run_id":"RUN_ID","client_id":"CLIENT_ID_FROM_RUN","path":"D:/Review/native-validation.json","kind":"deterministic"}
```

Types: PNG/JPEG, JSON, log/text, CSV, `.utrace`; 16 MiB maximum, with redacted
text/JSON capped at 256 KiB. Local `upload_playtest_evidence` and run
`attachments` accept only `screenshot`, `editor_log`, `client_log`,
`server_log`, `performance`, `memory`, `code`, `lore`, `deterministic`, and
`other`. A native validation or build JSON receipt uses `deterministic` (or
`other`). Reference images are `UEFN_PLAYTEST_SOURCES` entries, not an upload
kind.
Credential paths are refused. Stored hashes cover uploaded bytes; redacted logs
are derived evidence, so retain original hashes separately if needed. Screenshots
are private but not OCR-redacted. Select appropriate evidence before uploading.

The binary route `/mcp-api/playtests/evidence` uses the existing authenticated
client. No public screenshot-sharing path is involved. The private dashboard
`/portal/playtests` provides studio/project selectors, captures/files, metadata,
metrics, separate native/visual checks, timeline, stop and report forms. Evidence
downloads remain authenticated and forms enforce same origin.

Then request a frozen report through `call_hosted_mcp`:

```json
{"tool":"playtest_report_generate","arguments":{"project_id":"city","run_id":"RUN_ID","request_id":"RUN_ID-report"}}
```

Poll `playtest_report_get` with project/run scope. The job freezes a manifest,
records its hash and internal service provenance; findings cite existing evidence IDs. It summarizes retained metadata/observations/receipts, not a fresh
multimodal inspection of image/trace bytes. It cannot overwrite native outcomes.
Pending/running/complete/failed/uncertain remain distinct; interrupted or uncertain
provider jobs are not automatically retried. Report failure cannot pass/fail a run.

Hosted PASS requires completed lifecycle, passing checks and a deterministic
check citing non-image native evidence. That enforces evidence structure, not
truth of an arbitrary uploaded claim; assess its actual scope.

## Concurrent edits and authorized recovery

No whole-editor playtest lock exists. Continue unrelated source/API work;
coordinate only conflicting input, assets, saves, compiles and pushes. Discovery
locking is process-local, not a cross-client ownership lease. Record current
source separately from the published-code version under test.

Existing owner authorization covers declared party/session changes and scoped
recovery without a repeated approval ritual. Another controller's input lane
still needs its scoped handover. Compose authorized UI flows as explicit states
or use the existing lifecycle tools. The runner does not sign in, force-kill,
restart editors, dismiss unsaved-work prompts or control a different window.
Normal Fortnite close is bounded; editor recovery retains its local-intent and
exact-identity contract. Never interrupt an Epic product installation.

On unknown outcomes, retain the frame/receipt, inspect current status/logs and
continue from the measured state. Source, build, placement, gameplay, report
completion and deployment remain separate claims.
