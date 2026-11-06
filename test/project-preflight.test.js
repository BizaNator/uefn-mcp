import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('preflight binds saved evidence to exact files and reports deleted dependencies', async () => {
  const { projectPreflight } = await import('../src/project-preflight.js');
  const dir = await mkdtemp(join(tmpdir(), 'preflight-'));
  try {
    await mkdir(join(dir, 'Content'));
    await writeFile(join(dir, 'Content/main.verse'), 'hello');
    const calls = [];
    const runCommand = async (exe, args) => {
      calls.push([exe, ...args]);
      if (exe === 'git' && args.includes('rev-parse')) return { stdout: 'abc123\n' };
      if (exe === 'git') return { stdout: ' M Content/main.verse\0' };
      return { stdout: `... clientFile ${join(dir, 'Content/main.verse')}\n... headRev 7\n... haveRev 6\n... headAction edit\n` };
    };
    const result = await projectPreflight({ projectPath: dir, files: ['Content/main.verse', 'Content/gone.uasset'],
      expectedRevisions: { gitHead: 'wrong', p4: { 'Content/main.verse': 7 } },
      references: [{ from: 'Content/main.verse', to: 'Content/gone.uasset' }],
      buildEvidence: [{ kind: 'build_all', status: 'passed', projectPath: dir, sourceRevision: 'old' }],
    }, { runCommand });
    assert.equal(result.files[0].sha256, '2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
    assert.equal(result.git.expectedMatch, false);
    assert.equal(result.p4.files[0].atHead, false);
    assert.equal(result.references[0].state, 'missing');
    assert.equal(result.buildEvidence[0].binding, 'stale');
    assert.equal(result.nativeReferences.state, 'unavailable');
    assert.equal(calls.some(c => c.some(v => /submit|sync|compile|build/.test(v))), false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('preflight refuses secrets, escapes, globs and symlinks without reading them', async () => {
  const { projectPreflight } = await import('../src/project-preflight.js');
  const dir = await mkdtemp(join(tmpdir(), 'preflight-'));
  try {
    for (const file of ['.env', '../leak.verse', 'Content/*.verse', 'token.verse']) {
      await assert.rejects(projectPreflight({ projectPath: dir, files: [file] }), /file|path|secret|scope/i);
    }
    await symlink('/etc/passwd', join(dir, 'linked.verse'));
    const result = await projectPreflight({ projectPath: dir, files: ['linked.verse'] }, { runCommand: async () => { throw new Error('unavailable'); } });
    assert.equal(result.files[0].state, 'refused');
    assert.equal(result.git.state, 'unavailable');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('partial P4 errors retain successful rows and absent receipt identity stays unbound', async () => {
  const { projectPreflight } = await import('../src/project-preflight.js');
  const dir = await mkdtemp(join(tmpdir(), 'preflight-'));
  try {
    await writeFile(join(dir, 'main.verse'), 'hello');
    const result = await projectPreflight({ projectPath: dir, files: ['main.verse'], buildEvidence: [{ kind: 'build_all', status: 'passed' }] }, {
      runCommand: async exe => {
        if (exe === 'git') throw new Error('no git');
        throw Object.assign(new Error('one unmatched file'), { code: 1, stdout: `... clientFile ${join(dir, 'main.verse')}\n... headRev 7\n... haveRev 7\n... headAction edit\n` });
      },
    });
    assert.equal(result.p4.state, 'partial');
    assert.equal(result.p4.files[0].atHead, true);
    assert.equal(result.buildEvidence[0].binding, 'unbound');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
