import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, appendFile, readFile, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { reviewScene, runPlaytest, playtestStatus, stopPlaytest } from '../src/playtest-runner.js';
import { runWithCaller } from '../src/request-context.js';
import { encodeJpeg } from '../src/capture-image.js';
import { withProjectScope } from './fixtures/hosted-scope.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAARgAAAEYAQAAAACv9dQhAAAATklEQVR42u3ZoQ3AMAADwU8X6f47RkpJigqKI52pD5l6rH5zxTAMwzAMwzBMVWtnfpr7rWzIMAzDMAzDMAzDMMzpZvgQGYZhGIZhGKaqB4heFTaRz7VhAAAAAElFTkSuQmCC', 'base64');
let directory, previousDirectory;
before(async () => { directory = await mkdtemp(join(tmpdir(), 'jev-runner-')); previousDirectory = process.env.UEFN_PLAYTEST_STATE_DIR; process.env.UEFN_PLAYTEST_STATE_DIR = directory; });
after(async () => { if (previousDirectory === undefined) delete process.env.UEFN_PLAYTEST_STATE_DIR; else process.env.UEFN_PLAYTEST_STATE_DIR = previousDirectory; await rm(directory, { recursive: true, force: true }); });
const limits = { max_steps: 2, max_seconds: 2, settle_ms: 0 };
function frame(captured_at = new Date().toISOString()) {
  return { image: png, mimeType: 'image/png', out: { ok: true, source: 'fortnite', captured_at, width: 280, height: 280, sha256: createHash('sha256').update(png).digest('hex'), shot: 'fixture-shot', window: { hwnd: '42', pid: 99, process_started: 'fixture-start' } } };
}
test('review_scene sends a local image as the concept reference without its path', async () => {
  const jpeg = encodeJpeg(Buffer.alloc(280 * 280 * 3, 64), 280, 280);
  for (const [ext, format, bytes] of [['png', 'png', png], ['jpg', 'jpeg', jpeg]]) {
    const reference = join(directory, `private-concept.${ext}`);
    await writeFile(reference, bytes);
    let captures = 0;
    const concept_match = { advisory_only: true, dimensions: [], differences: [], next_action: { message: 'Example.' } };
    const result = await reviewScene({ project_id: 'project', reference_path: reference, kind: 'hud', request_id: `compare-${ext}` }, {
      capture: async ({ source }) => { captures++; assert.equal(source, 'uefn'); return frame(); },
      hosted: { call: async (name, args) => {
        assert.equal(name, 'visual_review');
        assert.equal(args.request_id, `compare-${ext}`);
        assert.deepEqual(args.checks, ['concept_match']);
        assert.equal(args.kind, 'hud');
        assert.deepEqual(args.images.map(({ id, role, format }) => ({ id, role, format })), [
          { id: 'frame', role: 'current', format: 'png' }, { id: 'reference', role: 'reference', format },
        ]);
        assert.deepEqual(Buffer.from(args.images[1].data_base64, 'base64'), bytes);
        assert.ok(!JSON.stringify(args).includes('private-concept'));
        return { status: 'reviewed', concept_match };
      } },
    });
    assert.equal(captures, 1);
    assert.deepEqual(result.concept_match, concept_match);
    assert.ok(!JSON.stringify(result).includes('private-concept'));
  }
});

test('review_scene refuses malformed, oversized, ambiguous, and remote local references before inference', async () => {
  const valid = join(directory, 'valid.png');
  const malformed = join(directory, 'bad.png');
  const mismatched = join(directory, 'png-masquerading-as-jpeg.jpg');
  const oversized = join(directory, 'oversized.png');
  await Promise.all([writeFile(valid, png), writeFile(malformed, png.subarray(0, 30)), writeFile(mismatched, png), writeFile(oversized, png)]);
  await truncate(oversized, 8 * 1024 * 1024 + 1);
  let captures = 0, calls = 0;
  const deps = { capture: async () => { captures++; return frame(); }, hosted: { call: async () => { calls++; return {}; } } };
  const input = { project_id: 'project' };
  await assert.rejects(reviewScene({ ...input, reference_path: malformed }, deps), /reference_image_invalid/);
  await assert.rejects(reviewScene({ ...input, reference_path: mismatched }, deps), /reference_image_invalid/);
  await assert.rejects(reviewScene({ ...input, reference_path: oversized }, deps), /reference_image_too_large/);
  await assert.rejects(reviewScene({ ...input, reference_path: 'https://example.com/concept.png' }, deps), /reference_path_invalid/);
  await assert.rejects(reviewScene({ ...input, reference_path: join(directory, 'missing.png') }, deps), error => {
    assert.equal(error.message, 'reference_file_unavailable');
    return true;
  });
  await assert.rejects(reviewScene({ ...input, reference_path: valid, reference_source: 'ref' }, deps), /reference_path_or_reference_source/);
  await assert.rejects(runWithCaller({ uid: 'remote' }, () => reviewScene({ ...input, reference_path: valid }, deps)), /reference_path_requires_local_stdio/);
  await assert.rejects(reviewScene({ ...input, reference_path: valid }, { ...deps, editorBinding: {} }), /reference_path_requires_local_stdio/);
  assert.deepEqual([captures, calls], [0, 0]);
});

test('review_scene keeps configured reference capture and its legacy default check', async () => {
  const sources = [];
  const deps = {
    capture: async ({ source }) => { sources.push(source); return frame(); },
    hosted: { call: async (_name, args) => {
      assert.deepEqual(args.checks, ['layout']);
      assert.deepEqual(args.images.map(i => i.role), ['current', 'reference']);
      assert.equal(args.kind, undefined);
      return {};
    } },
  };
  await reviewScene({ project_id: 'project', reference_source: 'configured-reference' }, deps);
  assert.deepEqual(sources, ['uefn', 'configured-reference']);
});

test('review_scene bounds the combined input bytes before hosted review', async () => {
  const reference = join(directory, 'small.png');
  await writeFile(reference, png);
  let calls = 0;
  await assert.rejects(reviewScene({ project_id: 'project', reference_path: reference }, {
    capture: async () => ({ ...frame(), image: Buffer.alloc(8 * 1024 * 1024) }),
    hosted: { call: async () => { calls++; } },
  }), /reference_images_exceed_review_limit/);
  assert.equal(calls, 0);
});

function harness({ present = true, beforeCapture, capturedAt, judge, id = `fixture-${randomUUID()}`, beforeStop, beforeUpload, replayed = false } = {}) {
  const calls = [], inputs = [], uploads = [], ordering = [];
  let revision = 0;
  const hosted = {
    call: async (name, args) => {
      calls.push({ name, args });
      if (name === 'playtest_run_create') return { run: { run_id: id, lifecycle: 'queued', revision }, replayed };
      if (name === 'playtest_run_get') return { run: { run_id: id, lifecycle: 'running', revision } };
      if (name === 'playtest_run_update') { assert.equal(args.expected_revision, revision, 'hosted optimistic revision'); return { run: { revision: ++revision } }; }
      if (name === 'playtest_run_stop') { const stoppedRevision = ++revision; await beforeStop?.(); return { run: { revision: stoppedRevision, stop_requested: true } }; }
      if (name === 'visual_review') {
        // Cross-boundary contract: TypeSafe Box has no `image` field and the
        // hosted reviewer requires a named companion Noul before inference.
        for (const [qid, q] of Object.entries(args.questions || {})) if (q.type === 'box') {
          assert.equal(Object.hasOwn(q, 'image'), false, 'Box must identify its image through instructions');
          assert.equal(args.questions[args.box_gates?.[qid]?.presence]?.type, 'noul', 'Box requires hosted companion gate');
        }
        if (judge) return judge(args);
        return { status: 'reviewed', model: 'jev-1.14.0', observations: [], answers: Object.fromEntries(Object.entries(args.questions || {}).map(([qid, q]) => [qid, q.type === 'box' ? { type: 'box', box: { top: .2, bottom: .4, left: .1, right: .3 }, confidence: null } : { type: 'noul', noul: qid.startsWith('runner_') ? .01 : present ? .95 : .05 }])) };
      }
      return { status: 'ok' };
    },
    upload: async (scope, upload) => { ordering.push('upload'); await beforeUpload?.(upload, scope); uploads.push(upload); return { revision: ++revision, evidence: { id: `evidence-${uploads.length}`, bytes: upload.bytes.length, kind: upload.kind } }; },
  };
  const deps = { hosted: withProjectScope(hosted), evidence: { resolve: () => null }, capture: async () => { await beforeCapture?.(); return frame(capturedAt); }, bridge: async request => {
    if (request.cmd === 'ping') return { capabilities: { window_input: true } };
    ordering.push('input'); inputs.push(request); return { ok: true, window: request.window };
  } };
  return { id, calls, inputs, uploads, ordering, deps };
}
async function completed(run_id) {
  for (let i = 0; i < 400; i++) {
    const state = await playtestStatus({ run_id });
    if (state.state !== 'running') return state;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  throw new Error('test runner did not terminate');
}

test('observation run records evidence and OBSERVED without touching input', async () => {
  const h = harness();
  await runPlaytest({ project_id: 'fixture-project', mode: 'observe', code: '0000-0000-0000', limits: { ...limits, max_steps: 1 }, report: false }, h.deps);
  const result = await completed(h.id);
  assert.equal(result.outcome, 'OBSERVED');
  assert.equal(h.inputs.length, 0);
  assert.equal(h.calls.filter(c => c.name === 'visual_review').length, 1);
  const { metadata } = h.calls.find(call => call.name === 'playtest_run_create').args;
  assert.equal(metadata.island_code, '0000-0000-0000');
  assert.equal(metadata.private_version_receipt, undefined);
  assert.ok(h.uploads.length >= 1);
});

const privateVersionReceipt = {
  project_id: 'fixture-project',
  epic_project_id: '12345678123456781234567812345678',
  private_version: 17,
  build_manifest_sha256: 'a'.repeat(64),
  masked_receipt_sha256: 'b'.repeat(64),
};

test('playtest stores the operator version receipt with the same scoped observation evidence', async () => {
  const files = [];
  const h = harness({ beforeUpload: (upload, scope) => files.push({ upload, scope }) });
  const maskedReceiptPath = join(directory, 'masked-private-version.jpg');
  const maskedReceipt = encodeJpeg(Buffer.alloc(280 * 280 * 3, 64), 280, 280);
  await writeFile(maskedReceiptPath, maskedReceipt);
  const versionReceipt = { ...privateVersionReceipt, masked_receipt_sha256: createHash('sha256').update(maskedReceipt).digest('hex') };
  const args = {
    org_id: 'fixture-org', project_id: 'fixture-project', client_id: 'fixture-client',
    private_version_receipt: versionReceipt,
    metadata: { private_version_receipt: { forged: true } },
    attachments: [{ path: maskedReceiptPath, kind: 'screenshot' }],
    limits: { ...limits, max_steps: 1 }, report: false,
  };
  await runPlaytest(args, h.deps);
  assert.equal((await completed(h.id)).outcome, 'OBSERVED');
  const create = h.calls.find(call => call.name === 'playtest_run_create').args;
  assert.deepEqual(create.metadata.private_version_receipt, { schema_version: 1, source: 'operator', ...versionReceipt });
  assert.equal(create.metadata.island_code, undefined);
  assert.ok(files.some(({ upload }) => upload.bytes.equals(maskedReceipt) && upload.kind === 'screenshot'));
  assert.ok(files.some(({ upload }) => upload.bytes.equals(png) && upload.kind === 'screenshot'));
  for (const { scope } of files) {
    assert.equal(scope.org_id, args.org_id);
    assert.equal(scope.project_id, args.project_id);
    assert.equal(scope.client_id, args.client_id);
    assert.equal(scope.run_id, h.id);
  }
});

test('playtest rejects mismatched, malformed, and code-bearing receipts before capture or hosted calls', async () => {
  const h = harness({ beforeCapture: () => assert.fail('capture must not start') });
  const args = { project_id: 'fixture-project', private_version_receipt: privateVersionReceipt };
  for (const [change, reason] of [
    [{ private_version_receipt: { ...privateVersionReceipt, project_id: 'wrong-project' } }, /private_version_receipt_project_mismatch/],
    [{ private_version_receipt: { ...privateVersionReceipt, build_manifest_sha256: 'bad' } }, /invalid_private_version_receipt/],
    [{ private_version_receipt: { ...privateVersionReceipt, code: '0000-0000-0000' } }, /invalid_private_version_receipt/],
    [{ scenario: 'join_published', code: '0000-0000-0000' }, /private_version_receipt_requires_observe_without_code/],
    [{ mode: 'control' }, /private_version_receipt_requires_observe_without_code/],
  ]) {
    await assert.rejects(runPlaytest({ ...args, ...change }, h.deps), reason);
  }
  assert.equal(h.calls.length, 0);
});

test('interaction crosses the hosted Box contract then emits one scoped input', async () => {
  const h = harness();
  await runPlaytest({ project_id: 'fixture-project', mode: 'control', scenario: 'interact', target: 'door control', limits, report: false }, h.deps);
  const result = await completed(h.id);
  assert.equal(result.outcome, 'OBSERVED');
  assert.equal(h.inputs.length, 1);
  assert.equal(h.inputs[0].cmd, 'window_input');
  assert.equal(h.inputs[0].shot, 'fixture-shot');
  assert.deepEqual(h.inputs[0].action, { type: 'click', x: 56, y: 84 });
});

test('missing target cannot trigger a click despite a returned Box', async () => {
  const h = harness({ present: false });
  await runPlaytest({ project_id: 'fixture-project', mode: 'control', scenario: 'interact', limits, report: false }, h.deps);
  const result = await completed(h.id);
  assert.equal(result.outcome, 'CONTROLLER_REVIEW');
  assert.equal(h.inputs.length, 0);
});

const actionScenario = action => ({ name: 'Bounded input', initial: 'act', states: {
  act: { questions: action.type === 'mouse_hold'
      ? { present: { type: 'noul' }, button: { type: 'box', instructions: 'Find the button in @image:frame.' } } : {},
    rules: [{ action, next: 'done' }] },
  done: { questions: {}, rules: [{ outcome: 'OBSERVED' }] },
} });

function slowJudgment(t, onRecapture = () => {}, { captureMs = 0, judgeMs = 4000 } = {}) {
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const h = harness({ judge: async () => {
    now += judgeMs;
    return { status: 'reviewed', answers: {} };
  } });
  const captures = [];
  h.deps.capture = async request => {
    captures.push(request);
    now += captureMs;
    const result = frame(new Date(now).toISOString());
    result.png = png;
    result.out.roi = result.out.window.rect = [0, 0, 280, 280];
    result.out.origin = [0, 0];
    result.out.scale = 1;
    if (captures.length === 2) {
      result.out.shot = 'refreshed-shot';
      await onRecapture(result, h.id, ms => { now += ms; });
    }
    return result;
  };
  return { ...h, captures };
}

const slowJudgmentArgs = { project_id: 'fixture-project', mode: 'control',
  scenario: actionScenario({ type: 'key', key: 'w' }), limits: { ...limits, max_steps: 1, max_seconds: 10 }, report: false };

test('slow judgment dispatches once from a fresh shot of the exact judged frame', async t => {
  const h = slowJudgment(t);
  await runPlaytest(slowJudgmentArgs, h.deps);
  const result = await completed(h.id);
  const window = { hwnd: '42', pid: 99, process_started: 'fixture-start' };
  assert.deepEqual(h.captures, [{ source: 'fortnite', window: undefined }, { source: 'fortnite', window }]);
  assert.equal(h.calls.filter(call => call.name === 'visual_review').length, 1);
  assert.deepEqual(h.inputs, [{ cmd: 'window_input', shot: 'refreshed-shot', window, action: { type: 'key', key: 'w' }, max_age_ms: 3000 }]);
  assert.equal(result.inputs, 1, result.reason);
  const events = h.calls.flatMap(call => call.args.event?.events || []);
  const observation = events.find(event => event.type === 'observation');
  const dispatch = events.find(event => event.type === 'input');
  assert.equal(dispatch.recapture.shot, 'refreshed-shot');
  assert.equal(dispatch.recapture.image_sha256, observation.image_sha256);
  assert.equal(Date.parse(dispatch.recapture.captured_at) - Date.parse(observation.captured_at), 4000);
});

for (const [change, mutate, reason] of [
  ['judged image bytes', f => { f.image = Buffer.from('changed'); }, 'input_recapture_image_changed'],
  ['native image bytes', f => { f.png = Buffer.from('changed'); }, 'input_recapture_image_changed'],
  ['HWND', f => { f.out.window.hwnd = '43'; }, 'input_recapture_window_changed'],
  ['PID', f => { f.out.window.pid++; }, 'input_recapture_window_changed'],
  ['process start', f => { f.out.window.process_started += '-new'; }, 'input_recapture_window_changed'],
  ['window rectangle', f => { f.out.window.rect = [1, 0, 280, 280]; }, 'input_recapture_geometry_changed'],
  ['capture dimensions', f => { f.out.width++; }, 'input_recapture_geometry_changed'],
  ['capture timestamp', f => { f.out.captured_at = new Date(Date.now() - 3001).toISOString(); }, 'fresh_window_required_for_input'],
  ['shot ID reused', f => { f.out.shot = 'fixture-shot'; }, 'fresh_window_required_for_input'],
]) {
  test(`slow judgment refuses to dispatch with changed ${change}`, async t => {
    const h = slowJudgment(t, mutate);
    await runPlaytest(slowJudgmentArgs, h.deps);
    const result = await completed(h.id);
    assert.equal(h.captures.length, 2);
    assert.equal(result.reason, reason);
    assert.deepEqual(h.inputs, []);
  });
}

test('local stop during exact-frame recapture prevents the pending input', async t => {
  const h = slowJudgment(t, (_frame, run_id) => stopPlaytest({ run_id }));
  await runPlaytest(slowJudgmentArgs, h.deps);
  assert.equal((await completed(h.id)).outcome, 'STOPPED');
  assert.equal(h.captures.length, 2);
  assert.deepEqual(h.inputs, []);
});

test('hosted stop during slow judgment prevents the exact-frame recapture', async t => {
  const h = slowJudgment(t);
  const call = h.deps.hosted.call;
  h.deps.hosted.call = async (name, args) => {
    const result = await call(name, args);
    if (name === 'playtest_run_get' && h.calls.some(entry => entry.name === 'visual_review')) result.run.stop_requested = true;
    return result;
  };
  await runPlaytest(slowJudgmentArgs, h.deps);
  const result = await completed(h.id);
  assert.equal(result.outcome, 'STOPPED');
  assert.equal(result.reason, 'hosted_stop');
  assert.equal(h.captures.length, 1);
  assert.deepEqual(h.inputs, []);
});

test('input freshness includes elapsed capture time before the bridge stamps the frame', async t => {
  const h = slowJudgment(t, undefined, { captureMs: 1200, judgeMs: 2000 });
  await runPlaytest(slowJudgmentArgs, h.deps);
  const result = await completed(h.id);
  assert.equal(h.captures.length, 2);
  assert.equal(result.inputs, 1, result.reason);
  assert.equal(h.inputs[0].shot, 'refreshed-shot');
});

test('run deadline during exact-frame recapture prevents the pending input', async t => {
  const h = slowJudgment(t, (_frame, _id, advance) => advance(6000));
  await runPlaytest(slowJudgmentArgs, h.deps);
  const result = await completed(h.id);
  assert.equal(result.reason, 'stopped_before_input');
  assert.equal(h.captures.length, 2);
  assert.deepEqual(h.inputs, []);
});

test('mouse holds use the same companion presence and window proof as clicks', async () => {
  const action = { type: 'mouse_hold', button: 'right', box: 'button', presence: 'present', ms: 250 };
  for (const present of [false, true]) {
    const h = harness({ present });
    const { bridge } = h.deps;
    h.deps.bridge = async request => request.cmd === 'ping'
      ? { capabilities: { window_input: true, mouse_hold: true } } : bridge(request);
    await runPlaytest({ project_id: 'fixture-project', mode: 'control', scenario: actionScenario(action), limits, report: false }, h.deps);
    const result = await completed(h.id);
    if (!present) {
      assert.match(result.reason, /target_presence_uncertain/);
      assert.deepEqual(h.inputs, []);
    } else {
      assert.equal(result.outcome, 'OBSERVED');
      assert.equal(h.inputs[0].shot, 'fixture-shot');
      assert.deepEqual(h.inputs[0].action, { type: 'mouse_hold', button: 'right', ms: 250, x: 56, y: 84 });
    }
  }
});

test('gamepad transport must be available before a control run can send input', async () => {
  const action = { type: 'gamepad', state: { buttons: ['dpad_right'] }, ms: 200 };
  for (const available of [false, true]) {
    const h = harness();
    const { bridge } = h.deps;
    h.deps.bridge = async request => request.cmd === 'ping' && request.probe_gamepad
      ? { capabilities: { window_input: true }, gamepad: { available, reason: 'vigem_bus_unavailable' } } : bridge(request);
    const run = runPlaytest({ project_id: 'fixture-project', mode: 'control', scenario: actionScenario(action), limits, report: false }, h.deps);
    if (!available) {
      await assert.rejects(run, /gamepad_unavailable: vigem_bus_unavailable/);
      assert.equal(h.calls.length, 0);
      assert.deepEqual(h.inputs, []);
    } else {
      await run;
      const result = await completed(h.id);
      assert.equal(result.outcome, 'OBSERVED', result.reason);
      assert.equal(h.inputs.length, 1);
      assert.equal(h.inputs[0].cmd, 'window_input');
      assert.deepEqual(h.inputs[0].action, action);
    }
  }
});

test('PASS requires a new deterministic log witness, not a historical matching line', async () => {
  const log = join(directory, 'mission.log');
  await writeFile(log, 'MISSION_DONE\n');
  const scenario = { name: 'Mission witness', initial: 'verify', states: { verify: {
    questions: { done: { type: 'noul', instructions: 'Is the mission complete in @image:frame?' } },
    rules: [{ when: { question: 'done', gte: .8 }, outcome: 'PASS', witness: { kind: 'log_contains', path: log, text: 'MISSION_DONE' } }],
  } } };
  const old = harness();
  await runPlaytest({ project_id: 'fixture-project', scenario, limits, report: false }, old.deps);
  assert.equal((await completed(old.id)).outcome, 'NOT_WITNESSED');
  const fresh = harness({ beforeCapture: () => appendFile(log, 'MISSION_DONE\n') });
  await runPlaytest({ project_id: 'fixture-project', scenario, limits, report: false }, fresh.deps);
  assert.equal((await completed(fresh.id)).outcome, 'PASS');
  const terminal = fresh.calls.filter(c => c.name === 'playtest_run_update').at(-1).args.event.events.find(e => e.type === 'terminal');
  assert.equal(terminal.witness.verified, true);
  assert.ok(terminal.witness.start_offset > 0);
});

test('stale capture stops before paid judgment or input', async () => {
  const h = harness({ capturedAt: new Date(Date.now() - 10_000).toISOString() });
  await runPlaytest({ project_id: 'fixture-project', mode: 'control', scenario: 'interact', limits, report: false }, h.deps);
  const result = await completed(h.id);
  assert.equal(result.outcome, 'ERROR');
  assert.match(result.reason, /stale_capture/);
  assert.equal(h.calls.filter(c => c.name === 'visual_review').length, 0);
  assert.equal(h.inputs.length, 0);
});

test('local stop during judgment prevents the pending action', async () => {
  let release, entered;
  const judging = new Promise(resolve => { entered = resolve; });
  const pending = new Promise(resolve => { release = resolve; });
  const h = harness({ judge: async () => { entered(); await pending; return { status: 'reviewed', answers: { available: { type: 'noul', noul: .99 }, button: { type: 'box', box: { top: .1, bottom: .3, left: .1, right: .3 } } } }; } });
  await runPlaytest({ project_id: 'fixture-project', mode: 'control', scenario: 'interact', limits, report: false }, h.deps);
  await Promise.race([judging, new Promise((_, reject) => setTimeout(() => reject(new Error('judgment not reached')), 1000))]);
  await stopPlaytest({ run_id: h.id }); release();
  assert.equal((await completed(h.id)).outcome, 'STOPPED');
  assert.equal(h.inputs.length, 0);
});

test('LAN member cannot read or stop another member run', async () => {
  const h = harness();
  await runWithCaller({ uid: 'member-a', token: 'inert-a' }, async () => {
    await runPlaytest({ project_id: 'fixture-project', limits: { ...limits, max_steps: 1 }, report: false }, h.deps);
    await completed(h.id);
  });
  await runWithCaller({ uid: 'member-b', token: 'inert-b' }, async () => {
    await assert.rejects(playtestStatus({ run_id: h.id }), /caller_mismatch/);
    await assert.rejects(stopPlaytest({ run_id: h.id }), /caller_mismatch/);
  });
  assert.equal(h.calls.filter(c => c.name === 'playtest_run_stop').length, 0);
});


test('slow stop reply is reconciled before the terminal update', async () => {
  let releaseJudge, enteredJudge, releaseStop, enteredStop;
  const judging = new Promise(resolve => { enteredJudge = resolve; });
  const judgePending = new Promise(resolve => { releaseJudge = resolve; });
  const stopping = new Promise(resolve => { enteredStop = resolve; });
  const stopPending = new Promise(resolve => { releaseStop = resolve; });
  const h = harness({ beforeStop: async () => { enteredStop(); await stopPending; }, judge: async () => {
    enteredJudge(); await judgePending; return { status: 'reviewed', answers: {} };
  } });
  await runPlaytest({ project_id: 'fixture-project', mode: 'control', scenario: 'interact', limits, collect_logs: false, report: false }, h.deps);
  await judging;
  const stop = stopPlaytest({ run_id: h.id }); await stopping; releaseJudge();
  await new Promise(resolve => setTimeout(resolve, 20)); releaseStop(); await stop;
  const result = await completed(h.id);
  assert.equal(result.outcome, 'STOPPED');
  assert.equal(result.sync_error, undefined);
  assert.equal(h.calls.filter(c => c.name === 'playtest_run_update').at(-1).args.lifecycle, 'stopped');
});

test('a queued hosted run with a persisted local execution cannot replay after restart', async () => {
  const h = harness();
  await mkdir(join(directory, h.id));
  await writeFile(join(directory, h.id, 'run.json'), JSON.stringify({ owner: 'local-stdio', run_id: h.id, state: 'running', scope: { project_id: 'fixture-project' } }));
  const result = await runPlaytest({ project_id: 'fixture-project', limits, collect_logs: false }, h.deps);
  assert.equal(result.local_execution, 'not_replayed');
  assert.equal(result.outcome, 'NOT_WITNESSED');
  assert.equal(h.calls.filter(c => c.name === 'visual_review').length, 0);
  assert.equal(h.calls.filter(c => c.name === 'playtest_run_update').length, 0);
});

test('hosted replay without local history never starts queued execution', async () => {
  const h = harness({ replayed: true });
  const result = await runPlaytest({ project_id: 'fixture-project', limits, collect_logs: false }, h.deps);
  assert.equal(result.local_execution, 'not_replayed');
  assert.equal(h.calls.filter(c => c.name === 'playtest_run_update').length, 0);
});

test('first screenshot upload happens after the frame action', async () => {
  const h = harness();
  await runPlaytest({ project_id: 'fixture-project', mode: 'control', scenario: 'interact', limits, collect_logs: false, report: false }, h.deps);
  await completed(h.id);
  assert.equal(h.ordering[0], 'input');
});

test('terminal error preserves its frame and error artifact before requesting report', async () => {
  const h = harness({ judge: async () => { throw new Error('judge unavailable Bearer inert-sensitive-value'); } });
  await runPlaytest({ project_id: 'fixture-project', limits, collect_logs: false }, h.deps);
  const result = await completed(h.id);
  assert.equal(result.outcome, 'ERROR');
  assert.ok(h.uploads.some(x => x.kind === 'screenshot'));
  const error = h.uploads.find(x => x.filename === 'runner-error.json');
  assert.ok(error);
  assert.doesNotMatch(error.bytes.toString(), /inert-sensitive-value/);
  assert.equal(h.calls.filter(c => c.name === 'playtest_report_generate').length, 1);
  assert.equal(JSON.parse(await readFile(join(directory, h.id, 'run.json'), 'utf8')).state, 'failed');
});

test('large judgments remain local while hosted batches and complete metadata stay bounded', async () => {
  const h = harness({ judge: async () => ({ status: 'reviewed', model: 'fixture', answers: { runner_login: { type: 'noul', noul: .01 }, runner_disconnect: { type: 'noul', noul: .01 } }, observations: [{ detail: 'x'.repeat(50000) }] }) });
  await runPlaytest({ project_id: 'fixture-project', limits: { max_steps: 60, max_seconds: 10, settle_ms: 0 }, collect_logs: false, report: false }, h.deps);
  const result = await completed(h.id);
  assert.equal(result.outcome, 'OBSERVED');
  const updates = h.calls.filter(c => c.name === 'playtest_run_update');
  for (const update of updates) assert.ok(Buffer.byteLength(JSON.stringify(update.args)) < 36000);
  assert.ok(Buffer.byteLength(JSON.stringify(updates)) < 90000);
  assert.ok((await readFile(join(directory, h.id, '0001-observation.json'), 'utf8')).length > 50000);
  assert.ok(result.evidence.length <= 40);
});

test('oversized definitions, metadata, attachments and step limits fail before hosted create', async () => {
  const scenario = { name: 'large', initial: 'check', states: { check: { questions: { q: { type: 'noul', instructions: 'x'.repeat(17000) } }, rules: [{ outcome: 'OBSERVED' }] } } };
  for (const args of [{ scenario }, { scenario: { ...scenario, name: 'n'.repeat(201) } }, { metadata: { huge: 'x'.repeat(25000) } }, { attachments: Array.from({ length: 17 }, () => ({ path: '/fixture.log' })) }, { limits: { max_steps: 501 } }]) {
    const h = harness();
    await assert.rejects(runPlaytest({ project_id: 'fixture-project', collect_logs: false, ...args }, h.deps));
    assert.equal(h.calls.length, 0);
  }
});

test('execution claim prevents replay even when process died before writing run.json', async () => {
  const h = harness();
  await mkdir(join(directory, h.id));
  await writeFile(join(directory, h.id, 'execution-claim.json'), JSON.stringify({ owner: 'local-stdio', scope: { project_id: 'fixture-project' } }));
  const result = await runPlaytest({ project_id: 'fixture-project', limits, collect_logs: false }, h.deps);
  assert.equal(result.local_execution, 'not_replayed');
  assert.equal(result.outcome, 'NOT_WITNESSED');
  assert.equal(h.calls.filter(c => c.name === 'playtest_run_update').length, 0);
});

test('error finalization collects fresh logs and attachments exactly once before report', async () => {
  const log = join(directory, `fresh-${randomUUID()}.log`), attachment = join(directory, `perf-${randomUUID()}.json`);
  await writeFile(log, 'historic\n'); await writeFile(attachment, '{"memory_mb":123}');
  const h = harness({ beforeCapture: () => appendFile(log, 'fresh\n'), judge: async () => { throw new Error('fixture judgment error'); } });
  h.deps.evidence.resolve = source => source === 'client' ? { path: log } : null;
  await runPlaytest({ project_id: 'fixture-project', limits, attachments: [{ path: attachment, kind: 'memory' }] }, h.deps);
  const result = await completed(h.id);
  const logs = h.uploads.filter(u => u.filename === 'client-run-log.json');
  assert.equal(logs.length, 1); assert.equal(JSON.parse(logs[0].bytes).text, 'fresh\n');
  assert.equal(h.uploads.filter(u => u.kind === 'memory').length, 1);
  assert.equal(new Set(result.evidence.map(e => e.id)).size, result.evidence.length);
  const terminal = h.calls.filter(c => c.name === 'playtest_run_update').at(-1);
  assert.equal(terminal.args.lifecycle, 'failed');
  assert.equal(terminal.args.event.evidence_manifest.find(e => e.source === 'client').status, 'COLLECTED');
  assert.equal(h.calls.at(-1).name, 'playtest_report_generate');
});

test('attachments cannot override the run scope through direct calls', async () => {
  const h = harness();
  await assert.rejects(runPlaytest({ project_id: 'fixture-project', attachments: [{ path: '/fixture.log', project_id: 'other-project' }] }, h.deps), /invalid_playtest_attachments/);
  assert.equal(h.calls.length, 0);
});

test('simultaneous control starts cannot both acquire the local input lane', async () => {
  let entered, release;
  const pinging = new Promise(resolve => { entered = resolve; });
  const pending = new Promise(resolve => { release = resolve; });
  const first = harness(), second = harness();
  const bridge = first.deps.bridge;
  first.deps.bridge = async request => { if (request.cmd === 'ping') { entered(); await pending; } return bridge(request); };
  const start = runPlaytest({ project_id: 'fixture-project', mode: 'control', scenario: 'interact', limits, collect_logs: false, report: false }, first.deps);
  await pinging;
  try { await assert.rejects(runPlaytest({ project_id: 'fixture-project', mode: 'control', scenario: 'interact', limits, collect_logs: false, report: false }, second.deps), /local_input_runner_already_active/); }
  finally { release(); await start; await completed(first.id); }
  assert.equal(second.calls.length, 0);
});
