// VISL-568 (final Worker contract): resolve first (playtest_run_create resolve_scope: true returns
// project_scope and creates nothing), freeze that pair, create with exactly it, and use it for every
// later run/evidence call; 400/403/404/409 surface as a clear refusal; Workers without resolve_scope
// keep working (their first call creates the run, which is used as is).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { runPlaytest, playtestStatus } from '../src/playtest-runner.js';
import { unwrapHostedResult } from '../src/playtest-hosted.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAARgAAAEYAQAAAACv9dQhAAAATklEQVR42u3ZoQ3AMAADwU8X6f47RkpJigqKI52pD5l6rH5zxTAMwzAMwzBMVWtnfpr7rWzIMAzDMAzDMAzDMMzpZvgQGYZhGIZhGKaqB4heFTaRz7VhAAAAAElFTkSuQmCC', 'base64');
let directory, previous;
before(async () => { directory = await mkdtemp(join(tmpdir(), 'identity-')); previous = process.env.UEFN_PLAYTEST_STATE_DIR; process.env.UEFN_PLAYTEST_STATE_DIR = directory; });
after(async () => { if (previous === undefined) delete process.env.UEFN_PLAYTEST_STATE_DIR; else process.env.UEFN_PLAYTEST_STATE_DIR = previous; await rm(directory, { recursive: true, force: true }); });

const GUID = '0F1E2D3C-4B5A-6978-8796-A5B4C3D2E1F0';
const frame = () => ({ image: png, mimeType: 'image/png', out: { ok: true, source: 'fortnite', captured_at: new Date().toISOString(), width: 280, height: 280, sha256: createHash('sha256').update(png).digest('hex'), shot: `w${randomUUID()}`, window: { hwnd: '42', pid: 99, process_started: 'fixture-start' } } });
const OBSERVE = { name: 'Look once', initial: 'look', states: { look: { questions: { q: { type: 'noul', instructions: 'Visible in @image:frame?' } }, rules: [{ when: { question: 'q', gte: 0 }, outcome: 'OBSERVED' }] } } };
const ARGS = extra => ({ scenario: OBSERVE, limits: { max_steps: 1, max_seconds: 10, settle_ms: 0 }, report: false, ...extra });

// A VISL-568 Worker: resolve_scope returns the pair; create requires exactly that pair.
function worker({ resolve, resolveError, createScope, getRun, legacy = false } = {}) {
  let revision = 0; const id = `fixture-${randomUUID()}`, calls = [], uploads = [];
  const hosted = {
    call: async (name, args) => {
      calls.push({ name, args });
      if (name === 'playtest_run_create') {
        if (!legacy && args.resolve_scope === true) { if (resolveError) throw resolveError; return { project_scope: resolve }; }
        const scope = createScope || resolve || { org_id: args.org_id, project_id: args.project_id };
        return { run: { run_id: id, lifecycle: 'queued', revision }, ...(legacy ? {} : { project_scope: scope, evidence_budget: { remaining_count: 50, remaining_bytes: 1 << 30 } }) };
      }
      if (name === 'playtest_run_get') return { run: { run_id: id, lifecycle: 'running', revision, ...(getRun || {}) } };
      if (name === 'playtest_run_update') return { run: { revision: ++revision } };
      if (name === 'visual_review') return { status: 'reviewed', model: 'jev-1.14.0', observations: [], answers: { q: { type: 'noul', noul: 0.9 } } };
      return { status: 'ok' };
    },
    upload: async (scope, value) => { uploads.push({ scope, value }); return { revision: ++revision, evidence: { id: `e${uploads.length}` } }; },
  };
  return { id, calls, uploads, deps: { env: {}, hosted, evidence: { resolve: () => null }, capture: async () => frame() } };
}
async function done(run_id) {
  for (let i = 0; i < 1000; i++) { const s = await playtestStatus({ run_id }); if (s.state !== 'running') return s; await new Promise(r => setTimeout(r, 5)); }
  throw new Error('run did not finish');
}
const creates = h => h.calls.filter(c => c.name === 'playtest_run_create');

test('resolve first with the raw GUID, freeze the returned pair, create with exactly it; every later call uses it', async () => {
  const h = worker({ resolve: { org_id: 'studio-bc', project_id: 'overruled', display_name: 'Overruled' } });
  const started = await runPlaytest(ARGS({ project_id: GUID }), h.deps);
  const result = await done(started.run_id);
  assert.equal(result.state, 'completed', result.reason);
  const [resolveCall, createCall] = creates(h).map(c => c.args);
  assert.equal(resolveCall.resolve_scope, true);
  assert.equal(resolveCall.project_id, GUID); assert.equal(resolveCall.uefn_project_id, '0f1e2d3c4b5a69788796a5b4c3d2e1f0');
  assert.equal(Object.hasOwn(resolveCall, 'org_id'), false, 'org omitted only for resolution with a native GUID');
  assert.equal(Object.hasOwn(createCall, 'resolve_scope'), false);
  assert.equal(createCall.org_id, 'studio-bc'); assert.equal(createCall.project_id, 'overruled');
  assert.equal(Object.hasOwn(createCall, 'uefn_project_id'), false);
  const later = h.calls.filter(c => ['playtest_run_get', 'playtest_run_update'].includes(c.name));
  assert.ok(later.length && later.every(c => c.args.org_id === 'studio-bc' && c.args.project_id === 'overruled'));
  assert.ok(h.uploads.length && h.uploads.every(u => u.scope.org_id === 'studio-bc' && u.scope.project_id === 'overruled'));
  assert.deepEqual(result.project_scope, { org_id: 'studio-bc', project_id: 'overruled', display_name: 'Overruled' });
  assert.equal(result.evidence_budget.initial.remaining_count, 50, 'evidence_budget beside the created run is used');
});

test('an explicit org is sent on resolution', async () => {
  const h = worker({ resolve: { org_id: 'studio-bc', project_id: 'legacy-7f3', display_name: 'Overruled (legacy)' } });
  const started = await runPlaytest(ARGS({ project_id: 'legacy-7f3', org_id: 'studio-bc' }), h.deps);
  await done(started.run_id);
  assert.equal(creates(h)[0].args.org_id, 'studio-bc');
  assert.equal(Object.hasOwn(creates(h)[0].args, 'uefn_project_id'), false, 'not a GUID');
});

for (const [status, code, pattern] of [
  [400, 'bad_request', /bad_request; pass project_id/],
  [403, 'forbidden', /forbidden; not a member/],
  [404, 'not_found', /not_found; no such project/],
  [409, 'conflict', /conflict; ambiguous; pass org_id and the exact project_id; candidates: Overruled \(project_id overruled, org_id studio-bc\)/],
]) {
  test(`resolution ${status} ${code}: refused with a clear reason; nothing is created or captured`, async () => {
    const error = Object.assign(new Error('hosted_tool_failed'), { hosted: { status, code, ...(code === 'conflict' ? { candidates: [{ org_id: 'studio-bc', project_id: 'overruled', display_name: 'Overruled' }] } : {}) } });
    const h = worker({ resolveError: error });
    let captured = 0; h.deps.capture = async () => { captured++; return frame(); };
    await assert.rejects(runPlaytest(ARGS({ project_id: 'overruled' }), h.deps), err => /^playtest_project_scope_unresolved: /.test(err.message) && pattern.test(err.message));
    assert.equal(creates(h).length, 1, 'only the resolve call'); assert.equal(captured, 0); assert.equal(h.uploads.length, 0);
  });
}

test('a create that answers with another pair is refused (no remapped scope)', async () => {
  const h = worker({ resolve: { org_id: 'studio-bc', project_id: 'overruled' }, createScope: { org_id: 'personal-u1', project_id: 'untitled' } });
  await assert.rejects(runPlaytest(ARGS({ project_id: 'overruled' }), h.deps), /playtest_run_scope_remapped/);
});

test('a later response naming another pair stops the run', async () => {
  const h = worker({ resolve: { org_id: 'studio-bc', project_id: 'overruled' }, getRun: { org_id: 'personal-u1', project_id: 'untitled' } });
  const started = await runPlaytest(ARGS({ project_id: 'overruled' }), h.deps);
  const result = await done(started.run_id);
  assert.equal(result.outcome, 'ERROR'); assert.match(result.reason || '', /run_identity_mismatch/);
});

test('a Worker without resolve_scope: its first call creates the run, which is used as is (no second create)', async () => {
  const h = worker({ legacy: true });
  const started = await runPlaytest(ARGS({ project_id: 'island-a', org_id: 'studio-bc' }), h.deps);
  const result = await done(started.run_id);
  assert.equal(result.state, 'completed');
  assert.equal(creates(h).length, 1);
  assert.equal(Object.hasOwn(result, 'project_scope'), false);
  assert.ok(h.uploads.every(u => u.scope.project_id === 'island-a' && u.scope.org_id === 'studio-bc'));
});

test('hosted tool errors keep their structured (redacted) error for callers', () => {
  assert.throws(() => unwrapHostedResult({ structuredContent: { error: { code: 'conflict', status: 409, candidates: [{ project_id: 'a' }] } } }),
    err => err.hosted?.code === 'conflict' && err.hosted.candidates[0].project_id === 'a' && /^hosted_tool_failed: /.test(err.message));
  assert.throws(() => unwrapHostedResult({ isError: true, content: [{ type: 'text', text: JSON.stringify({ error: { code: 'not_found', status: 404 } }) }] }),
    err => err.hosted?.code === 'not_found');
});
