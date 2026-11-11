import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import {
  P4_COMMAND_NAMES,
  buildP4Argv,
  sanitizeP4Paths,
  p4Cwd,
  p4Exe,
  runP4,
} from '../src/p4.js';

function fakeSpawn({ stdout = '', stderr = '', code = 0, error } = {}) {
  return (exe, argv, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => {};
    child._exe = exe;
    child._argv = argv;
    child._opts = opts;
    queueMicrotask(() => {
      if (error) {
        child.emit('error', error);
        return;
      }
      if (stdout) child.stdout.emit('data', stdout);
      if (stderr) child.stderr.emit('data', stderr);
      child.emit('close', code, null);
    });
    return child;
  };
}

describe('read-only p4 wrappers (VISL-454)', () => {
  it('allow-list is info / opened / where / sync-preview / status', () => {
    assert.deepEqual(P4_COMMAND_NAMES, ['info', 'opened', 'where', 'sync-preview', 'status']);
  });

  it('builds real p4 argv and always uses sync -n for preview', () => {
    assert.deepEqual(buildP4Argv('info'), ['info']);
    assert.deepEqual(buildP4Argv('opened'), ['opened']);
    assert.deepEqual(buildP4Argv('where', { paths: ['//depot/foo/...'] }), ['where', '//depot/foo/...']);
    assert.deepEqual(buildP4Argv('sync-preview'), ['sync', '-n']);
    assert.deepEqual(buildP4Argv('sync-preview', { paths: ['Content/Verse'] }), [
      'sync',
      '-n',
      'Content/Verse',
    ]);
    assert.deepEqual(buildP4Argv('status', { paths: ['Content'] }), ['status', 'Content']);
  });

  it('rejects destructive p4 verbs and allows workflow submit unless the gate is confirm', () => {
    assert.deepEqual(buildP4Argv('submit', { paths: ['//depot/example'], env: {} }), ['submit', '//depot/example']);
    assert.throws(() => buildP4Argv('submit', { env: { UEFN_MCP_AUTONOMY_SUBMIT: 'confirm' } }), /human-gated/);
    for (const verb of ['delete', 'revert', 'integrate']) {
      assert.throws(() => buildP4Argv(verb, { env: {} }), /confirm|not allowed|unsupported/);
    }
    assert.throws(() => buildP4Argv(''), /unsupported/);
  });

  it('rejects flag-like paths so callers cannot inject -c submit', () => {
    assert.throws(() => sanitizeP4Paths(['-c']), /must not look like a flag/);
    assert.throws(() => sanitizeP4Paths(['--']), /must not look like a flag/);
    assert.throws(() => buildP4Argv('opened', { paths: ['-x'] }), /must not look like a flag/);
    assert.deepEqual(sanitizeP4Paths(['  ', 'Content/Verse']), ['Content/Verse']);
  });

  it('resolves exe and cwd from env without inventing a depot', () => {
    assert.equal(p4Exe({}, {}), 'p4');
    assert.equal(p4Exe({}, { UEFN_P4: 'C:\\p4.exe' }), 'C:\\p4.exe');
    assert.equal(p4Cwd({}, {}), undefined);
    assert.equal(p4Cwd({}, { UEFN_PROJECT_PATH: 'C:\\island' }), 'C:\\island');
    assert.equal(p4Cwd({ cwd: 'D:\\ws' }, { UEFN_PROJECT_PATH: 'C:\\island' }), 'D:\\ws');
  });

  it('runP4 uses injected spawn and never mentions submit in argv', async () => {
    const calls = [];
    const spawn = (exe, argv, opts) => {
      calls.push({ exe, argv, opts });
      return fakeSpawn({ stdout: 'User name: alice\n', code: 0 })(exe, argv, opts);
    };
    const result = await runP4('info', { cwd: '/tmp/ws' }, { spawn });
    assert.equal(result.ok, true);
    assert.equal(result.command, 'info');
    assert.deepEqual(result.argv, ['p4', 'info']);
    assert.match(result.stdout, /alice/);
    assert.match(result.note, /autonomous/);
    assert.equal(calls[0].opts.cwd, '/tmp/ws');
    assert.doesNotMatch(result.argv.join(' '), /submit/);
  });

  it('sync-preview note says it did not transfer files', async () => {
    const result = await runP4(
      'sync-preview',
      { paths: ['//depot/game/...'] },
      { spawn: fakeSpawn({ stdout: '//depot/game/a#2 - added as local\n' }) }
    );
    assert.equal(result.ok, true);
    assert.deepEqual(result.argv, ['p4', 'sync', '-n', '//depot/game/...']);
    assert.match(result.note, /Preview only \(p4 sync -n\)/);
    assert.match(result.note, /Did not transfer files/);
  });

  it('surfaces missing p4 as a clear error', async () => {
    const result = await runP4('opened', {}, {
      spawn: fakeSpawn({ error: new Error('spawn p4 ENOENT') }),
    });
    assert.equal(result.ok, false);
    assert.match(result.error, /Cannot run p4/);
    assert.match(result.error, /UEFN_P4/);
  });
});
