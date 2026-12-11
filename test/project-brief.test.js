import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { syncProjectBrief } from '../src/project-brief.js';

test('startup refreshes the brief once using a noninteractive scope and keeps an unchanged version', async t => {
  const root = await mkdtemp(join(tmpdir(), 'uefn-brief-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, '.uefn-mcp', 'brief.json');
  const payload = { status: 'ok', scope: 'org_1/project', version: 3, digest: 'Current brief' };
  const calls = [];
  const args = {
    env: { UEFN_PROJECT_PATH: root, UEFN_HOSTED_ORG_ID: 'org_1', UEFN_HOSTED_PROJECT_ID: 'project' },
    identity: () => null,
    call: async (...input) => {
      calls.push(input);
      return { ok: true, result: { structuredContent: calls.length === 1 ? payload : { ...payload, status: 'unchanged' } } };
    },
  };
  assert.deepEqual(await syncProjectBrief(args), { status: 'updated' });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {
    scope: payload.scope, version: 3, digest: payload.digest, content_trust: 'untrusted_user_context', authority: 'none',
  });
  assert.deepEqual(await syncProjectBrief(args), { status: 'unchanged' });
  assert.deepEqual(calls[0], ['studio_brief_get', { project_id: 'project', org_id: 'org_1' },
    { oauth: { interactive: false }, timeoutMs: 5000 }]);
  assert.equal(calls[1][1].if_version, 3);
  assert.equal(calls[1][1].if_scope, payload.scope);
});

test('startup leaves symlinked caches outside the project alone', { skip: process.platform === 'win32' }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'uefn-brief-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const outside = await mkdtemp(join(tmpdir(), 'uefn-brief-external-'));
  t.after(() => rm(outside, { recursive: true, force: true }));
  await writeFile(join(outside, 'brief.json'), 'private');
  await symlink(outside, join(root, '.uefn-mcp'));
  const status = await syncProjectBrief({
    env: { UEFN_PROJECT_PATH: root, UEFN_HOSTED_PROJECT_ID: 'project' },
    identity: () => null,
    call: () => assert.fail('a symlinked cache must not fetch'),
  });
  assert.deepEqual(status, { status: 'unavailable' });
  assert.equal(await readFile(join(outside, 'brief.json'), 'utf8'), 'private');
});

test('startup adds the user-context marker to an existing brief when hosted refresh is unavailable', async t => {
  const root = await mkdtemp(join(tmpdir(), 'uefn-brief-legacy-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, '.uefn-mcp');
  const file = join(dir, 'brief.json');
  const prior = { scope: 'org_1/project', version: 3, digest: 'Prior digest' };
  await mkdir(dir);
  await writeFile(file, JSON.stringify(prior));
  const status = await syncProjectBrief({
    env: { UEFN_PROJECT_PATH: root, UEFN_HOSTED_PROJECT_ID: 'project' },
    identity: () => null,
    call: async () => ({ ok: false }),
  });
  assert.deepEqual(status, { status: 'unavailable' });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), {
    ...prior, content_trust: 'untrusted_user_context', authority: 'none',
  });
});

test('an older gateway without studio_brief_get does not create a local cache', async t => {
  const root = await mkdtemp(join(tmpdir(), 'uefn-brief-unsupported-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const result = await syncProjectBrief({
    env: { UEFN_PROJECT_PATH: root, UEFN_HOSTED_PROJECT_ID: 'project' },
    identity: () => null,
    call: async () => ({ ok: false, error: 'unknown tool studio_brief_get' }),
  });
  assert.deepEqual(result, { status: 'unavailable' });
  await assert.rejects(readFile(join(root, '.uefn-mcp', 'brief.json')), { code: 'ENOENT' });
});
