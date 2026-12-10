// VISL-553: the runner reads the hosted run's evidence_budget, reserves logs, the report record and
// receipts first, selects frames within what is left, and treats a 413 budget refusal as "evidence
// budget exhausted" instead of a failed run. Older Workers (no field): unchanged.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { runPlaytest, playtestStatus } from '../src/playtest-runner.js';
import { PlaytestHostedClient, uploadPlaytestEvidence } from '../src/playtest-hosted.js';
import { withProjectScope } from './fixtures/hosted-scope.js';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAARgAAAEYAQAAAACv9dQhAAAATklEQVR42u3ZoQ3AMAADwU8X6f47RkpJigqKI52pD5l6rH5zxTAMwzAMwzBMVWtnfpr7rWzIMAzDMAzDMAzDMMzpZvgQGYZhGIZhGKaqB4heFTaRz7VhAAAAAElFTkSuQmCC', 'base64');
let directory, previous;
before(async () => { directory = await mkdtemp(join(tmpdir(), 'budget-')); previous = process.env.UEFN_PLAYTEST_STATE_DIR; process.env.UEFN_PLAYTEST_STATE_DIR = directory; });
after(async () => { if (previous === undefined) delete process.env.UEFN_PLAYTEST_STATE_DIR; else process.env.UEFN_PLAYTEST_STATE_DIR = previous; await rm(directory, { recursive: true, force: true }); });

// Each step reaches a new state, so every step saves a transition frame (up to the runner's frame cap).
const LOOP = { name: 'Walk the rooms', initial: 's0', states: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`s${i}`, { questions: {}, rules: [{ action: { type: 'wait', ms: 0 }, next: `s${(i + 1) % 8}` }] }])) };
const frame = () => ({ image: png, mimeType: 'image/png', out: { ok: true, source: 'fortnite', captured_at: new Date().toISOString(), width: 280, height: 280, sha256: createHash('sha256').update(png).digest('hex'), shot: `w${randomUUID()}`, window: { hwnd: '42', pid: 99, process_started: 'fixture-start' } } });

function harness({ budget, refuseAt } = {}) {
  let revision = 0; const id = `fixture-${randomUUID()}`, calls = [], uploads = [], attempts = [];
  const hosted = {
    call: async (name, args) => {
      calls.push({ name, args });
      if (name === 'playtest_run_create') return { run: { run_id: id, lifecycle: 'queued', revision } };
      if (name === 'playtest_run_get') return { run: { run_id: id, lifecycle: 'running', revision }, ...(budget ? { evidence_budget: { remaining_count: budget.count - uploads.length, remaining_bytes: budget.bytes - uploads.reduce((n, u) => n + u.bytes.length, 0) } } : {}) };
      if (name === 'playtest_run_update') return { run: { revision: ++revision } };
      if (name === 'visual_review') return { status: 'reviewed', model: 'jev-1.14.0', observations: [], answers: {} };
      return { status: 'ok' };
    },
    upload: async (_scope, value) => {
      attempts.push(value);
      if (refuseAt && value.kind === 'screenshot' && attempts.filter(a => a.kind === 'screenshot').length >= refuseAt) {
        throw Object.assign(new Error('evidence_upload_http_413: Run evidence limit reached (2000 items per run).'), { status: 413, reason: 'run_evidence_count_limit', code: 'payload_too_large', limit: 2000 });
      }
      if (budget && uploads.length >= budget.count) throw Object.assign(new Error('evidence_upload_http_413:run_evidence_count_limit'), { status: 413, reason: 'run_evidence_count_limit' });
      uploads.push(value);
      return { revision: ++revision, evidence: { id: `e${uploads.length}`, kind: value.kind, bytes: value.bytes.length } };
    },
  };
  return { id, calls, uploads, attempts, deps: { env: {}, hosted: withProjectScope(hosted), evidence: { resolve: () => null }, capture: async () => frame(), bridge: async req => (req.cmd === 'ping' ? { capabilities: { window_input: 1 } } : { ok: true }) } };
}
async function done(run_id) {
  for (let i = 0; i < 1000; i++) { const s = await playtestStatus({ run_id }); if (s.state !== 'running') return s; await new Promise(r => setTimeout(r, 5)); }
  throw new Error('run did not finish');
}
const ARGS = extra => ({ project_id: 'p', mode: 'control', scenario: LOOP, limits: { max_steps: 8, max_seconds: 20, settle_ms: 0, no_progress_steps: 100 }, report: false, ...extra });

test('tight budget: logs, the report record and receipts are reserved first; frames use what is left; the final frame keeps its slot', async () => {
  const report = join(directory, 'report-record.json'); await writeFile(report, JSON.stringify({ authored: true }));
  // 3 run logs + 1 attachment (report record) + 1 runner-error reserve = 5; 1 final; 2 transition frames fit.
  const h = harness({ budget: { count: 8, bytes: 64 * 1024 * 1024 } });
  await runPlaytest(ARGS({ attachments: [{ path: report, kind: 'other' }] }), h.deps);
  const result = await done(h.id);
  assert.equal(result.state, 'completed', result.reason);
  const shots = h.uploads.filter(u => u.kind === 'screenshot').map(u => u.filename);
  assert.equal(shots.length, 3, JSON.stringify(shots));
  assert.ok(shots.at(-1).endsWith('-final.png'), 'the final frame is kept');
  const pngs = (await readdir(join(directory, h.id))).filter(f => f.endsWith('.png'));
  assert.ok(pngs.length > shots.length, 'skipped frames are saved locally too');
  assert.deepEqual(h.uploads.filter(u => u.kind !== 'screenshot').map(u => u.filename).sort(), ['client-run-log.json', 'editor-run-log.json', 'report-record.json', 'server-run-log.json']);
  assert.ok(h.uploads.length <= 8);
  assert.equal(h.attempts.length, h.uploads.length, 'no upload was refused: frames were selected within the budget');
  assert.equal(result.evidence_budget.frames_skipped > 0, true);
  assert.deepEqual(result.evidence_budget.reserved.count, 5);
});

test('a nearly spent budget (100 slots, 95 used): the run logs and the report record still fit; frames give way', async () => {
  const report = join(directory, 'report-record-2.json'); await writeFile(report, '{"authored":true}');
  const h = harness({ budget: { count: 5, bytes: 64 * 1024 * 1024 } });   // 100 - 95 committed: room for logs + report only
  await runPlaytest(ARGS({ attachments: [{ path: report, kind: 'other' }], collect_logs: true }), h.deps);
  const result = await done(h.id);
  assert.equal(result.state, 'completed');
  assert.equal(h.uploads.filter(u => u.kind === 'screenshot').length, 0);
  assert.ok(h.uploads.some(u => u.filename === 'report-record-2.json'), JSON.stringify({ up: h.uploads.map(u => u.filename), man: result.evidence_manifest, w: result.evidence_warnings }));
  assert.equal(h.uploads.filter(u => u.filename.endsWith('-run-log.json')).length, 3);
  // Frames skipped for the hosted budget are still saved locally, the final frame included.
  const pngs = (await readdir(join(directory, h.id))).filter(f => f.endsWith('.png'));
  assert.ok(pngs.length >= 8, JSON.stringify(pngs));
  assert.ok(pngs.some(f => f.endsWith('-final.png')), 'the final frame is kept locally');
});

test('a 413 run_evidence_count_limit on a frame stops frame uploads gracefully; the run completes and says so', async () => {
  const h = harness({ refuseAt: 2 });
  await runPlaytest(ARGS(), h.deps);
  const result = await done(h.id);
  assert.equal(result.state, 'completed', result.reason);
  assert.equal(result.outcome !== 'ERROR', true);
  assert.equal(h.attempts.filter(a => a.kind === 'screenshot').length, 2, 'no frame attempts after the refusal');
  assert.ok(result.evidence_warnings.includes('evidence budget exhausted: run_evidence_count_limit (limit 2000)'));
  assert.equal(result.evidence_budget, undefined, 'no budget field from this Worker');
  assert.equal(h.uploads.filter(u => u.filename.endsWith('-run-log.json')).length, 3, 'logs still go');
  const finished = h.calls.filter(c => c.name === 'playtest_run_update').at(-1).args.event;
  assert.ok(finished.evidence_warnings.includes('evidence budget exhausted: run_evidence_count_limit (limit 2000)'));
});

test('older Workers (no evidence_budget): unchanged; frames up to the runner cap', async () => {
  const h = harness();
  await runPlaytest(ARGS(), h.deps);
  const result = await done(h.id);
  assert.equal(result.state, 'completed');
  assert.equal(h.uploads.filter(u => u.kind === 'screenshot').length, 8, 'one per step; nothing skipped');
  assert.equal(Object.hasOwn(result, 'evidence_budget'), false);
});

test('hosted client keeps the 413 reason; JSONL attachments upload as text/plain', async () => {
  const seen = [];
  const hosted = new PlaytestHostedClient({
    url: 'https://example.test/mcp', auth: async () => ({ ok: true, token: 'fixture' }),
    async fetchImpl(input, init) {
      const url = new URL(input);
      if (url.pathname === '/mcp') { const req = JSON.parse(init.body); return req.id ? Response.json({ jsonrpc: '2.0', id: req.id, result: {} }) : new Response(null, { status: 202 }); }
      seen.push({ kind: url.searchParams.get('kind'), type: new Headers(init.headers).get('content-type'), filename: url.searchParams.get('filename') });
      const name = url.searchParams.get('filename');
      if (name === 'full.jsonl') return Response.json({ error: { code: 'payload_too_large', reason: 'run_evidence_byte_limit', limit: 536870912 } }, { status: 413 });
      if (name === 'count.jsonl') return Response.json({ error: { code: 'payload_too_large', reason: 'run_evidence_count_limit', limit: 2000 } }, { status: 413 });
      if (name === 'nocode.jsonl') return Response.json({ error: { reason: 'run_evidence_count_limit', limit: 2000 } }, { status: 413 });
      if (name === 'nolimit.jsonl') return Response.json({ error: { code: 'payload_too_large', reason: 'run_evidence_count_limit' } }, { status: 413 });
      if (name === 'marker.jsonl') return Response.json({ error: { code: 'internal-fixture-code', reason: 'internal-fixture-marker', message: 'internal-fixture-text' } }, { status: 413 });
      if (name === 'legacy.jsonl') return Response.json({ error: { code: 'payload_too_large', message: 'Run evidence limit reached.' } }, { status: 413 });
      if (name === 'html.jsonl') return new Response('<html>internal-fixture-marker</html>', { status: 413, headers: { 'content-type': 'text/html' } });
      if (name === 'big.jsonl') return Response.json({ error: { reason: 'run_evidence_count_limit', pad: 'x'.repeat(5000) } }, { status: 413 });
      if (name === 'other.jsonl') return Response.json({ error: { reason: 'internal-fixture-marker' } }, { status: 500 });
      return Response.json({ revision: 2, evidence: { id: 'ev-1', sha256: createHash('sha256').update(init.body).digest('hex'), kind: url.searchParams.get('kind') } });
    },
  });
  const jsonl = join(directory, 'session.jsonl'); await writeFile(jsonl, '{"t":1}\n{"t":2}\n');
  const receipt = await uploadPlaytestEvidence({ project_id: 'p', run_id: 'r', client_id: 'c', path: jsonl, kind: 'client_log' }, { hosted });
  assert.equal(receipt.evidence.id, 'ev-1');
  assert.equal(seen[0].type, 'text/plain');
  await assert.rejects(hosted.upload({ project_id: 'p', run_id: 'r' }, { bytes: Buffer.from('x'), filename: 'full.jsonl', kind: 'client_log', contentType: 'text/plain' }),
    error => error.status === 413 && error.reason === 'run_evidence_byte_limit' && error.code === 'payload_too_large' && error.limit === 536870912
      && error.message === 'evidence_upload_http_413: Run evidence byte budget reached (536870912 bytes per run).');
  const up = filename => hosted.upload({ project_id: 'p', run_id: 'r' }, { bytes: Buffer.from('x'), filename, kind: 'client_log', contentType: 'text/plain' });
  // Unknown reasons/codes/messages never appear: generic message, no reason, no code.
  // Structured receipts carry the server's limit (count or bytes); no hard-coded cap.
  await assert.rejects(up('count.jsonl'), error => error.limit === 2000 && error.reason === 'run_evidence_count_limit' && error.message === 'evidence_upload_http_413: Run evidence limit reached (2000 items per run).');
  await assert.rejects(up('nolimit.jsonl'), error => error.limit === undefined && error.message === 'evidence_upload_http_413: Run evidence limit reached.');
  // A structured receipt needs the allowlisted code AND reason together.
  for (const name of ['marker.jsonl', 'html.jsonl', 'big.jsonl', 'nocode.jsonl']) {
    await assert.rejects(up(name), error => {
      assert.equal(error.message, 'evidence_upload_http_413: Hosted evidence admission limit unavailable.', name);
      assert.equal(JSON.stringify({ ...error, message: error.message }).includes('internal-fixture'), false, name);
      assert.equal(error.reason, undefined, name); assert.equal(error.code, undefined, name);
      return true;
    });
  }
  // A legacy Studio count receipt maps to the count reason and is rendered without a numeric cap.
  await assert.rejects(up('legacy.jsonl'), error => error.message === 'evidence_upload_http_413: Run evidence limit reached.' && error.reason === 'run_evidence_count_limit' && error.limit === undefined && !/\d/.test(error.message.slice(26)));
  // Other statuses: status only, the body is not surfaced.
  await assert.rejects(up('other.jsonl'), error => error.message === 'evidence_upload_http_500' && error.reason === undefined);
});
