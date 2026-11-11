import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { spawnSync } from 'child_process';
import {
  parseAutoUpdateFlag,
  isSafeToFastForward,
  inspectCheckout,
  fetchOrigin,
  applyUpdate,
  shouldFetch,
  defaultUpdateStatePath,
  parseUpdateArgs,
  runUpdateCli,
  runBootUpdateCheck,
  setLastBootStatus,
  GH_SYNC_DOT_INVALID,
  DAILY_UPDATE_TASK,
  UPDATE_COMMANDS,
  SITE_UPDATE_ONLY,
  staleAgentAction,
  toPublicStatus,
} from '../src/client-update.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function haveGit() {
  const r = spawnSync('git', ['--version'], { encoding: 'utf8' });
  return r.status === 0;
}

function git(args, cwd) {
  const r = spawnSync('git', ['-c', 'init.defaultBranch=main', ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (r.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${r.stderr || r.stdout}`);
  }
  return (r.stdout || '').trim();
}

function write(dir, rel, body) {
  const p = join(dir, rel);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, body);
}

function seedCheckout(dir, msg = 'init') {
  mkdirSync(dir, { recursive: true });
  git(['init'], dir);
  git(['checkout', '-B', 'main'], dir);
  git(['config', 'user.email', 'visl444@example.com'], dir);
  git(['config', 'user.name', 'VISL-444'], dir);
  write(dir, 'index.js', 'export {}\n');
  write(dir, 'package.json', '{"name":"uefn-mcp","type":"module"}\n');
  write(dir, 'package-lock.json', '{"lockfileVersion":2,"name":"uefn-mcp"}\n');
  git(['add', '.'], dir);
  git(['commit', '-m', msg], dir);
}

function makeBehindPair({ remoteAhead = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'uefn-upd-'));
  const origin = join(root, 'origin.git');
  const local = join(root, 'local');
  mkdirSync(origin, { recursive: true });
  git(['init', '--bare'], origin);
  const seed = join(root, 'seed');
  seedCheckout(seed);
  git(['remote', 'add', 'origin', origin], seed);
  git(['push', '-u', 'origin', 'main'], seed);
  git(['clone', origin, local]);
  git(['config', 'user.email', 'visl444@example.com'], local);
  git(['config', 'user.name', 'VISL-444'], local);
  if (remoteAhead) {
    write(seed, 'later.txt', 'ahead\n');
    git(['add', 'later.txt'], seed);
    git(['commit', '-m', 'ahead on origin'], seed);
    git(['push', 'origin', 'main'], seed);
  }
  return { root, origin, local, seed };
}

function withPair(t, options, check) {
  if (!haveGit()) { t.skip('git not on PATH'); return; }
  const pair = makeBehindPair(options);
  try {
    write(pair.local, 'local-note.txt', 'keep this untracked note\n');
    check(pair);
  } finally {
    rmSync(pair.root, { recursive: true, force: true });
  }
}

function checkoutSnapshot(dir) {
  const paths = git(['ls-files', '--cached', '--others', '--exclude-standard', '-z'], dir)
    .split('\0').filter(Boolean).sort();
  return {
    head: git(['rev-parse', 'HEAD'], dir),
    branch: git(['rev-parse', '--abbrev-ref', 'HEAD'], dir),
    status: git(['status', '--porcelain=v1'], dir),
    staged: git(['diff', '--cached', '--binary'], dir),
    config: readFileSync(join(dir, '.git', 'config'), 'utf8'),
    files: Object.fromEntries(paths.map((path) => [path, readFileSync(join(dir, path)).toString('hex')])),
  };
}

function recordingGitRunner(calls, intercept) {
  return (bin, args, opts = {}) => {
    calls.push({ bin, args: [...args] });
    assert.equal(bin, 'git', 'refused updates must never run npm or gh');
    const override = intercept?.(args);
    if (override) return override;
    const r = spawnSync(bin, args, {
      cwd: opts.cwd,
      encoding: 'utf8',
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...(opts.env || {}) },
      timeout: 10_000,
    });
    return {
      ok: r.status === 0,
      status: r.status ?? 1,
      stdout: (r.stdout || '').trim(),
      stderr: (r.stderr || r.error?.message || '').trim(),
    };
  };
}

function assertRefusedAndPreserved(result, before, dir) {
  assert.equal(result.ok, false);
  assert.equal(result.applied, false);
  assert.equal(result.npmInstalled, false);
  assert.equal(result.restartHint, null);
  assert.equal(result.oldShaFull, before.head);
  assert.equal(result.newShaFull, before.head);
  assert.ok(result.error, 'a refusal must explain why the update failed');
  assert.doesNotMatch(result.error, /gh auth login/i);
  assert.deepEqual(checkoutSnapshot(dir), before, 'HEAD, branch, index, config and all working files must survive');
}

describe('VISL-444 client update helpers', () => {
  it('parseAutoUpdateFlag defaults ON; opt-out is 0/false/off/no', () => {
    assert.equal(parseAutoUpdateFlag(undefined), true);
    assert.equal(parseAutoUpdateFlag(null), true);
    assert.equal(parseAutoUpdateFlag(''), true);
    assert.equal(parseAutoUpdateFlag('  '), true);
    assert.equal(parseAutoUpdateFlag('0'), false);
    assert.equal(parseAutoUpdateFlag('false'), false);
    assert.equal(parseAutoUpdateFlag('OFF'), false);
    assert.equal(parseAutoUpdateFlag('no'), false);
    assert.equal(parseAutoUpdateFlag('1'), true);
    assert.equal(parseAutoUpdateFlag('TRUE'), true);
    assert.equal(parseAutoUpdateFlag('yes'), true);
    assert.equal(parseAutoUpdateFlag('on'), true);
  });

  it('isSafeToFastForward requires clean main, behind, not ahead', () => {
    const base = {
      git: true,
      detached: false,
      dirtyTracked: false,
      ahead: 0,
      behind: 2,
      origin: 'abc',
      branch: 'main',
      wantedBranch: 'main',
    };
    assert.equal(isSafeToFastForward(base), true);
    assert.equal(isSafeToFastForward({ ...base, dirtyTracked: true }), false);
    assert.equal(isSafeToFastForward({ ...base, ahead: 1 }), false);
    assert.equal(isSafeToFastForward({ ...base, behind: 0 }), false);
    assert.equal(isSafeToFastForward({ ...base, branch: 'feature' }), false);
    assert.equal(isSafeToFastForward({ ...base, detached: true }), false);
    assert.equal(isSafeToFastForward({ ...base, git: false }), false);
  });

  it('shouldFetch honors debounce', () => {
    const now = 1_000_000;
    assert.equal(shouldFetch(null, now, 1000), true);
    assert.equal(shouldFetch({ checkedAt: now - 500 }, now, 1000), false);
    assert.equal(shouldFetch({ checkedAt: now - 2000 }, now, 1000), true);
  });

  it('defaultUpdateStatePath is outside the git checkout name', () => {
    const win = defaultUpdateStatePath({ LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' }, 'win32');
    assert.match(win, /uefn-mcp-state/);
    assert.doesNotMatch(win.replace(/\\/g, '/'), /\/uefn-mcp\/update-check\.json$/);
    const nix = defaultUpdateStatePath({ XDG_STATE_HOME: '/tmp/state' }, 'linux');
    assert.equal(nix.replace(/\\/g, '/'), '/tmp/state/uefn-mcp/update-check.json');
  });

  it('parseUpdateArgs reads dry-run / json / no-fetch', () => {
    const a = parseUpdateArgs(['--dry-run', '--json', '--no-fetch', '--dir', '/tmp/x', '--branch', 'main']);
    assert.equal(a.dryRun, true);
    assert.equal(a.json, true);
    assert.equal(a.fetch, false);
    assert.equal(a.dir, '/tmp/x');
    assert.equal(a.branch, 'main');
  });

  it('documents the invalid gh repo sync . command', () => {
    assert.match(GH_SYNC_DOT_INVALID, /gh repo sync \./);
    assert.match(GH_SYNC_DOT_INVALID, /owner\/repo/);
    assert.match(UPDATE_COMMANDS.ps1, /-UpdateOnly/);
    assert.equal(DAILY_UPDATE_TASK, 'UEFN-MCP-Update');
  });

  it('UPDATE_COMMANDS prefers the site irm UpdateOnly one-liner', () => {
    assert.equal(
      SITE_UPDATE_ONLY,
      'iex "& { $(irm https://uefnmcp.com/install.ps1) } -UpdateOnly"',
    );
    assert.equal(UPDATE_COMMANDS.preferred, SITE_UPDATE_ONLY);
    assert.equal(UPDATE_COMMANDS.site, SITE_UPDATE_ONLY);
    assert.equal(Object.keys(UPDATE_COMMANDS)[0], 'preferred');
    assert.match(staleAgentAction(), /reconnect\/reload the MCP session/);
    assert.ok(staleAgentAction().includes(SITE_UPDATE_ONLY));
    assert.match(staleAgentAction(), /Do not invent a different update path/);
    assert.match(staleAgentAction(), /gh repo sync \./);
  });

  it('toPublicStatus sets howToUpdate.preferred + agentAction when stale', () => {
    const stale = toPublicStatus({
      git: true,
      repoRoot: '/tmp/uefn-mcp',
      branch: 'main',
      head: 'aaa',
      origin: 'bbb',
      ahead: 0,
      behind: 3,
      dirtyTracked: false,
      detached: false,
      safeToFastForward: true,
      fetched: true,
      note: 'behind',
    });
    assert.equal(stale.stale, true);
    assert.equal(stale.howToUpdate.preferred, SITE_UPDATE_ONLY);
    assert.equal(stale.howToUpdate.site, SITE_UPDATE_ONLY);
    assert.ok(stale.agentAction.includes(SITE_UPDATE_ONLY));
    assert.match(stale.agentAction, /Recovery command/);

    const current = toPublicStatus({
      git: true,
      behind: 0,
      ahead: 0,
      head: 'aaa',
      origin: 'aaa',
    });
    assert.equal(current.stale, false);
    assert.equal(current.howToUpdate, null);
    assert.equal(current.agentAction, null);

    const pulled = toPublicStatus({
      git: true,
      behind: 3,
      ahead: 0,
      head: 'aaa',
      origin: 'bbb',
    }, { applied: true, restartHint: 'Restart the MCP client' });
    assert.equal(pulled.applied, true);
    assert.equal(pulled.stale, false);
    assert.equal(pulled.behind, 0);
    assert.equal(pulled.howToUpdate, null);
    assert.equal(pulled.agentAction, null);
    assert.match(pulled.restartHint, /Restart/);
  });
});

describe('VISL-491 refuses unsafe and unverified no-op updates', () => {
  const current = {
    git: true,
    branch: 'main',
    wantedBranch: 'main',
    detached: false,
    dirtyTracked: false,
    ahead: 0,
    behind: 0,
    head: 'aaaaaaaaaaaa',
    headFull: 'a'.repeat(40),
    origin: 'aaaaaaaaaaaa',
    originFull: 'a'.repeat(40),
    fetchError: null,
    note: null,
  };
  const cases = [
    ['dirty tracked files', { dirtyTracked: true }, /tracked changes/],
    ['feature branch', { branch: 'feature/deleted' }, /requires main/],
    ['detached HEAD', { branch: 'HEAD', detached: true }, /detached/],
    ['local commits', { ahead: 1 }, /local commits/],
    ['unknown ahead count', { ahead: null }, /Could not compare/],
    ['unknown behind count', { behind: null }, /Could not compare/],
    ['unknown HEAD', { head: null, headFull: null }, /Could not compare/],
    ['unknown remote ref', { origin: null, originFull: null }, /Could not compare/],
    ['failed fetch with cached refs', { fetchError: 'fetch transport failed' }, /fetch transport failed/],
  ];
  for (const [name, change, error] of cases) {
    it(`does not report success for ${name} when behind is zero`, () => {
      const result = applyUpdate(ROOT, {
        inspect: { ...current, ...change },
        run: () => assert.fail('no-op refusal must not invoke external commands'),
      });
      assert.equal(result.ok, false);
      assert.equal(result.applied, false);
      assert.equal(result.npmInstalled, false);
      assert.equal(result.restartHint, null);
      assert.match(result.error, error);
      assert.equal(result.newShaFull, result.oldShaFull);
    });
  }

  it('stops before fetch when tracked-change inspection fails', () => {
    const calls = [];
    const run = (bin, args) => {
      calls.push({ bin, args: [...args] });
      assert.equal(bin, 'git');
      if (args.join(' ') === 'rev-parse HEAD') {
        return { ok: true, status: 0, stdout: current.headFull, stderr: '' };
      }
      if (args.join(' ') === 'rev-parse --abbrev-ref HEAD') {
        return { ok: true, status: 0, stdout: 'main', stderr: '' };
      }
      if (args[0] === 'status') {
        return { ok: false, status: 128, stdout: '', stderr: 'cannot inspect working tree' };
      }
      assert.fail(`inspection failure must stop external commands: ${bin} ${args.join(' ')}`);
    };
    const info = inspectCheckout(ROOT, { fetch: true, run });
    assert.equal(info.ok, false);
    assert.equal(info.fetched, false);
    assert.equal(info.safeToFastForward, false);
    assert.match(info.note, /Could not inspect/);
    const result = applyUpdate(ROOT, { inspect: info, run });
    assert.equal(result.ok, false);
    assert.equal(result.applied, false);
    assert.equal(result.npmInstalled, false);
    assert.match(result.error, /Could not inspect/);
    assert.deepEqual(calls.map(({ args }) => args), [
      ['rev-parse', 'HEAD'],
      ['rev-parse', '--abbrev-ref', 'HEAD'],
      ['status', '--porcelain=v1', '--untracked-files=no'],
    ]);
  });

  it('reports a clean current main as a successful no-op', () => {
    const result = applyUpdate(ROOT, {
      inspect: current,
      run: () => assert.fail('current main must not merge or install dependencies'),
    });
    assert.equal(result.ok, true);
    assert.equal(result.applied, false);
    assert.equal(result.error, null);
    assert.equal(result.restartHint, null);
    assert.equal(result.newShaFull, current.headFull);
  });
});

describe('VISL-491 fetch fallback only fetches the actual origin target', () => {
  const refspec = 'refs/heads/main:refs/remotes/origin/main';
  const token = 'VISL491_FAKE_TOKEN_NEVER_IN_ARGV';
  const ok = (stdout = '') => ({ ok: true, status: 0, stdout, stderr: '' });
  const failed = (stderr) => ({ ok: false, status: 128, stdout: '', stderr });

  it('uses an explicit tracking refspec without consulting gh when Git succeeds', () => {
    const calls = [];
    const result = fetchOrigin('/unused-checkout', {
      run: (bin, args) => { calls.push({ bin, args }); return ok(); },
    });
    assert.deepEqual(result, { ok: true, method: 'git' });
    assert.deepEqual(calls, [{ bin: 'git', args: ['fetch', 'origin', refspec] }]);
  });

  for (const origin of [
    'git@github.com:ActualOwner/actual-client.git',
    'ssh://git@github.com/ActualOwner/actual-client.git',
    'https://github.com/ActualOwner/actual-client.git',
  ]) {
    it(`authenticates ${origin} using an environment header and the actual slug`, () => {
      const calls = [];
      const result = fetchOrigin('/unused-checkout', {
        slug: 'WrongOwner/wrong-repo',
        run: (bin, args, opts = {}) => {
          calls.push({ bin, args: [...args], env: opts.env });
          if (bin === 'git' && args[0] === 'fetch' && args[1] === 'origin') return failed('transport failed');
          if (bin === 'git' && args[0] === 'remote') return ok(origin);
          if (bin === 'gh' && args.join(' ') === 'auth token') return ok(`${token}\nignored second line`);
          if (bin === 'git' && args[0] === 'fetch' && args[1] === 'https://github.com/ActualOwner/actual-client.git') return ok();
          assert.fail(`unexpected fallback command: ${bin} ${args.join(' ')}`);
        },
      });
      assert.deepEqual(result, { ok: true, method: 'git+gh-token' });
      assert.deepEqual(calls.map(({ bin, args }) => ({ bin, args })), [
        { bin: 'git', args: ['fetch', 'origin', refspec] },
        { bin: 'git', args: ['remote', 'get-url', 'origin'] },
        { bin: 'gh', args: ['auth', 'token'] },
        { bin: 'git', args: ['fetch', 'https://github.com/ActualOwner/actual-client.git', refspec] },
      ]);
      assert.deepEqual(calls.at(-1).env, {
        GIT_CONFIG_COUNT: '1',
        GIT_CONFIG_KEY_0: 'http.extraHeader',
        GIT_CONFIG_VALUE_0: `AUTHORIZATION: bearer ${token}`,
      });
      assert.ok(calls.every(({ args }) => !args.some((arg) => arg.includes(token) || /extraHeader/.test(arg))));
      assert.ok(calls.every(({ args }) => args[0] !== 'repo'), 'must never call gh repo sync');
      assert.ok(!JSON.stringify(result).includes(token), 'token must not escape in public results');
    });
  }

  it('fails after the authenticated fetch fails and redacts every token occurrence', () => {
    const calls = [];
    const result = fetchOrigin('/unused-checkout', {
      run: (bin, args, opts = {}) => {
        calls.push({ bin, args: [...args], env: opts.env });
        if (bin === 'git' && args[0] === 'remote') return ok('git@github.com:ActualOwner/actual-client.git');
        if (bin === 'gh' && args.join(' ') === 'auth token') return ok(token);
        if (bin === 'git' && args[0] === 'fetch') {
          return failed(args[1] === 'origin' ? 'transport failed' : `denied ${token}; retry denied ${token}`);
        }
        assert.fail(`unexpected fallback command: ${bin} ${args.join(' ')}`);
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.method, null);
    assert.equal(result.error, 'denied [redacted]; retry denied [redacted]');
    assert.ok(!JSON.stringify(result).includes(token));
    assert.ok(calls.every(({ args }) => !args.some((arg) => arg.includes(token))));
    assert.ok(calls.every(({ args }) => args[0] !== 'repo'));
    assert.equal(calls.filter(({ args }) => args[0] === 'fetch').length, 2);
  });

  it('does not send a GitHub token to a non-GitHub origin', () => {
    const calls = [];
    const result = fetchOrigin('/unused-checkout', {
      ghToken: token,
      run: (bin, args) => {
        calls.push({ bin, args });
        if (bin === 'git' && args[0] === 'fetch') return failed('local remote unavailable');
        if (bin === 'git' && args[0] === 'remote') return ok('/tmp/local-origin.git');
        assert.fail(`must not authenticate a non-GitHub origin: ${bin} ${args.join(' ')}`);
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.error, 'local remote unavailable');
    assert.equal(calls.length, 2);
    assert.ok(calls.every(({ bin }) => bin === 'git'));
  });
});

describe('VISL-491 refused updates preserve real checkouts', { concurrency: 1 }, () => {
  for (const remoteAhead of [false, true]) {
    it(`preserves a feature branch with a deleted upstream (behind=${Number(remoteAhead)})`, (t) => {
      withPair(t, { remoteAhead }, (pair) => {
        const feature = 'feature/deleted-upstream';
        git(['checkout', '-b', feature], pair.local);
        git(['push', '-u', 'origin', feature], pair.local);
        git(['push', 'origin', '--delete', feature], pair.local);
        assert.equal(git(['branch', '--list', feature], pair.origin), '');
        assert.equal(git(['config', '--get', `branch.${feature}.merge`], pair.local), `refs/heads/${feature}`);
        const before = checkoutSnapshot(pair.local);
        const calls = [];
        const result = applyUpdate(pair.local, { fetch: true, run: recordingGitRunner(calls) });
        assert.match(result.error, /requires main/);
        assert.equal(result.inspect.fetched, true, 'fetch main independently of the deleted upstream');
        assert.equal(result.inspect.behind, Number(remoteAhead));
        assertRefusedAndPreserved(result, before, pair.local);
        assert.ok(calls.every(({ args }) => args[0] !== 'merge'));
      });
    });

    it(`preserves tracked edits when main is behind=${Number(remoteAhead)}`, (t) => {
      withPair(t, { remoteAhead }, (pair) => {
        write(pair.local, 'index.js', 'export const preserveMyEdits = true\n');
        if (!remoteAhead) git(['add', 'index.js'], pair.local);
        const before = checkoutSnapshot(pair.local);
        const calls = [];
        const result = applyUpdate(pair.local, { fetch: true, run: recordingGitRunner(calls) });
        assert.match(result.error, /tracked changes/);
        assertRefusedAndPreserved(result, before, pair.local);
        assert.ok(calls.every(({ args }) => args[0] !== 'merge'));
      });
    });
  }

  it('preserves divergent local and remote commits', (t) => {
    withPair(t, {}, (pair) => {
      write(pair.local, 'index.js', 'export const localCommit = true\n');
      git(['add', 'index.js'], pair.local);
      git(['commit', '-m', 'local work'], pair.local);
      const before = checkoutSnapshot(pair.local);
      const calls = [];
      const result = applyUpdate(pair.local, { fetch: true, run: recordingGitRunner(calls) });
      assert.equal(result.inspect.ahead, 1);
      assert.equal(result.inspect.behind, 1);
      assert.match(result.error, /local commits/);
      assertRefusedAndPreserved(result, before, pair.local);
      assert.ok(calls.every(({ args }) => args[0] !== 'merge'));
    });
  });

  it('preserves a detached HEAD at the current origin/main commit', (t) => {
    withPair(t, { remoteAhead: false }, (pair) => {
      git(['checkout', '--detach', 'HEAD'], pair.local);
      const before = checkoutSnapshot(pair.local);
      const calls = [];
      const result = applyUpdate(pair.local, { fetch: true, run: recordingGitRunner(calls) });
      assert.equal(result.inspect.behind, 0);
      assert.match(result.error, /detached/);
      assertRefusedAndPreserved(result, before, pair.local);
      assert.ok(calls.every(({ args }) => args[0] !== 'merge'));
    });
  });

  it('reports a real ff-only refusal caused by an untracked collision', (t) => {
    withPair(t, {}, (pair) => {
      write(pair.local, 'later.txt', 'keep my untracked content\n');
      const before = checkoutSnapshot(pair.local);
      const calls = [];
      const result = applyUpdate(pair.local, { fetch: true, run: recordingGitRunner(calls) });
      assert.equal(result.inspect.dirtyTracked, false);
      assert.equal(result.inspect.ahead, 0);
      assert.equal(result.inspect.behind, 1);
      assert.match(result.error, /untracked|overwritten/i);
      assertRefusedAndPreserved(result, before, pair.local);
      assert.equal(calls.filter(({ args }) => args[0] === 'merge').length, 1);
    });
  });

  it('fails a requested fetch even when cached origin/main already matches HEAD', (t) => {
    withPair(t, { remoteAhead: false }, (pair) => {
      const before = checkoutSnapshot(pair.local);
      const calls = [];
      const run = recordingGitRunner(calls, (args) => args[0] === 'fetch'
        ? { ok: false, status: 128, stdout: '', stderr: 'simulated fetch transport failure' }
        : null);
      const result = applyUpdate(pair.local, { fetch: true, run });
      assert.equal(result.inspect.behind, 0);
      assert.equal(result.inspect.fetched, false);
      assert.match(result.error, /fetch transport failure/);
      assertRefusedAndPreserved(result, before, pair.local);
      assert.ok(calls.every(({ args }) => args[0] !== 'merge'));
    });
  });
});

describe('behind detection against a real git pair', { concurrency: 1 }, () => {
  let pair;
  const gitOk = haveGit();

  before(() => {
    if (!gitOk) return;
    pair = makeBehindPair();
  });

  after(() => {
    if (pair?.root) rmSync(pair.root, { recursive: true, force: true });
  });

  it('inspectCheckout reports behind after fetch', (t) => {
    if (!gitOk) { t.skip('git not on PATH'); return; }
    const before = inspectCheckout(pair.local, { fetch: false });
    assert.equal(before.git, true);
    assert.equal(before.behind, 0);
    const after = inspectCheckout(pair.local, { fetch: true });
    assert.equal(after.fetched, true);
    assert.equal(after.behind, 1);
    assert.equal(after.ahead, 0);
    assert.equal(after.safeToFastForward, true);
    assert.match(after.note, /behind/);
    assert.ok(after.note.includes(SITE_UPDATE_ONLY));
  });

  it('dry-run does not move HEAD', (t) => {
    if (!gitOk) { t.skip('git not on PATH'); return; }
    const head = git(['rev-parse', 'HEAD'], pair.local);
    const result = applyUpdate(pair.local, { dryRun: true, fetch: true, skipNpm: true });
    assert.equal(result.ok, true);
    assert.equal(result.dryRun, true);
    assert.equal(result.applied, false);
    assert.match(result.note, /Dry run/);
    assert.equal(git(['rev-parse', 'HEAD'], pair.local), head);
  });

  it('CLI --dry-run --json --no-fetch reports current refs', (t) => {
    if (!gitOk) { t.skip('git not on PATH'); return; }
    inspectCheckout(pair.local, { fetch: true });
    const { payload } = runUpdateCli(
      ['--dry-run', '--json', '--no-fetch', '--dir', pair.local],
      { npm: false },
    );
    assert.equal(payload.ok, true);
    assert.equal(payload.dryRun, true);
    assert.equal(payload.applied, false);
    assert.equal(payload.inspect.behind, 1);
    assert.match(payload.syncHint, /gh repo sync \./);
  });

  it('applyUpdate fast-forwards when safe', (t) => {
    if (!gitOk) { t.skip('git not on PATH'); return; }
    const originHead = git(['rev-parse', 'HEAD'], pair.seed);
    const result = applyUpdate(pair.local, { fetch: true, skipNpm: true });
    assert.equal(result.ok, true);
    assert.equal(result.applied, true);
    assert.equal(result.newShaFull, originHead);
    assert.ok(result.oldShaFull !== result.newShaFull);
    assert.match(result.restartHint, /Restart the MCP client/);
    const after = inspectCheckout(pair.local, { fetch: false });
    assert.equal(after.behind, 0);
  });

  it('dirty tracked files are not safe to ff', (t) => {
    if (!gitOk) { t.skip('git not on PATH'); return; }
    write(pair.local, 'index.js', 'export const dirty = 1\n');
    const info = inspectCheckout(pair.local, { fetch: false });
    assert.equal(info.dirtyTracked, true);
    assert.equal(isSafeToFastForward(info), false);
    git(['checkout', '--', 'index.js'], pair.local);
  });
});

describe('boot check auto-updates by default', () => {
  it('does not apply when UEFN_MCP_AUTO_UPDATE=0', async (t) => {
    if (!haveGit()) { t.skip('git not on PATH'); return; }
    const pair = makeBehindPair();
    try {
      const state = join(pair.root, 'state.json');
      const logs = [];
      const status = await runBootUpdateCheck({
        repoRoot: pair.local,
        env: { UEFN_MCP_AUTO_UPDATE: '0', UEFN_MCP_UPDATE_CHECK_MS: '0' },
        statePath: state,
        skipNpm: true,
        notifyOnly: false,
        log: (msg) => logs.push(msg),
      });
      assert.equal(status.autoUpdate, false);
      assert.equal(status.applied, false);
      assert.equal(status.stale, true);
      assert.equal(status.behind, 1);
      assert.match(status.note, /npm run update/);
      assert.ok(status.note.includes(SITE_UPDATE_ONLY), 'note must include preferred irm');
      assert.equal(status.howToUpdate.preferred, SITE_UPDATE_ONLY);
      assert.ok(status.agentAction.includes(SITE_UPDATE_ONLY));
      assert.ok(
        logs.some((m) => String(m).includes(SITE_UPDATE_ONLY)),
        'boot stderr/log must include the preferred irm command',
      );
      const headAfter = git(['rev-parse', 'HEAD'], pair.local);
      const originHead = git(['rev-parse', 'HEAD'], pair.seed);
      assert.notEqual(headAfter, originHead);
    } finally {
      setLastBootStatus(null);
      rmSync(pair.root, { recursive: true, force: true });
    }
  });

  it('does not auto-pull when dirty; still cues the site irm line', async (t) => {
    if (!haveGit()) { t.skip('git not on PATH'); return; }
    const pair = makeBehindPair();
    try {
      write(pair.local, 'index.js', 'export const dirty = 1\n');
      const state = join(pair.root, 'state.json');
      const logs = [];
      const status = await runBootUpdateCheck({
        repoRoot: pair.local,
        env: { UEFN_MCP_UPDATE_CHECK_MS: '0' },
        statePath: state,
        skipNpm: true,
        log: (msg) => logs.push(msg),
      });
      assert.equal(status.autoUpdate, true);
      assert.equal(status.applied, false);
      assert.equal(status.stale, true);
      assert.equal(status.safeToFastForward, false);
      assert.ok(status.agentAction.includes(SITE_UPDATE_ONLY));
      assert.ok(
        logs.some((m) => String(m).includes(SITE_UPDATE_ONLY)),
        'unsafe stale boot must still log the preferred irm command',
      );
      assert.notEqual(git(['rev-parse', 'HEAD'], pair.local), git(['rev-parse', 'HEAD'], pair.seed));
    } finally {
      setLastBootStatus(null);
      rmSync(pair.root, { recursive: true, force: true });
    }
  });

  it('ff-pulls when UEFN_MCP_AUTO_UPDATE is unset and safe', async (t) => {
    if (!haveGit()) { t.skip('git not on PATH'); return; }
    const pair = makeBehindPair();
    try {
      const state = join(pair.root, 'state.json');
      const status = await runBootUpdateCheck({
        repoRoot: pair.local,
        env: { UEFN_MCP_UPDATE_CHECK_MS: '0' },
        statePath: state,
        skipNpm: true,
      });
      assert.equal(status.autoUpdate, true);
      assert.equal(status.applied, true);
      assert.equal(status.stale, false);
      assert.equal(status.agentAction, null);
      assert.match(status.restartHint, /Restart/);
      assert.equal(git(['rev-parse', 'HEAD'], pair.local), git(['rev-parse', 'HEAD'], pair.seed));
    } finally {
      setLastBootStatus(null);
      rmSync(pair.root, { recursive: true, force: true });
    }
  });

  it('ff-pulls when UEFN_MCP_AUTO_UPDATE=1 and safe', async (t) => {
    if (!haveGit()) { t.skip('git not on PATH'); return; }
    const pair = makeBehindPair();
    try {
      const state = join(pair.root, 'state.json');
      const status = await runBootUpdateCheck({
        repoRoot: pair.local,
        env: { UEFN_MCP_AUTO_UPDATE: '1', UEFN_MCP_UPDATE_CHECK_MS: '0' },
        statePath: state,
        skipNpm: true,
      });
      assert.equal(status.autoUpdate, true);
      assert.equal(status.applied, true);
      assert.equal(status.stale, false);
      assert.equal(status.agentAction, null);
      assert.match(status.restartHint, /Restart/);
      assert.equal(git(['rev-parse', 'HEAD'], pair.local), git(['rev-parse', 'HEAD'], pair.seed));
      assert.equal(existsSync(state), true);
      const cached = JSON.parse(readFileSync(state, 'utf8'));
      assert.equal(cached.applied, true);
    } finally {
      setLastBootStatus(null);
      rmSync(pair.root, { recursive: true, force: true });
    }
  });
});

describe('install.ps1 / docs update contract', () => {
  const install = readFileSync(join(ROOT, 'install.ps1'), 'utf8');
  const agents = readFileSync(join(ROOT, 'AGENTS.md'), 'utf8');
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
  const skill = readFileSync(join(ROOT, 'skills', 'uefn-mcp-setup', 'SKILL.md'), 'utf8');
  const remover = readFileSync(join(ROOT, 'client', 'remove_scheduled_tasks.cmd'), 'utf8');

  it('install.ps1 prefers git fetch + ff-only and exposes -UpdateOnly', () => {
    assert.match(install, /\[switch\]\$UpdateOnly/);
    assert.match(install, /\[switch\]\$RegisterDailyUpdate/);
    assert.match(install, /git fetch origin/);
    assert.match(install, /merge', '--ff-only'/);
    assert.match(install, /gh repo sync \./);
    assert.match(install, /owner\/repo/);
    assert.doesNotMatch(install, /gh repo sync \$Dir/);
    assert.match(install, /UEFN-MCP-Update/);
    assert.match(install, /\/SC DAILY/);
    assert.doesNotMatch(install, /schtasks \/Create[^\n]*ONSTART/);
    assert.doesNotMatch(install, /\/SC ONSTART/);
  });

  it('daily update task is gated on -RegisterDailyUpdate', () => {
    const createIdx = install.indexOf('schtasks /Create');
    assert.ok(createIdx > 0, 'daily update schtasks /Create must exist');
    const gateIdx = install.lastIndexOf('RegisterDailyUpdate', createIdx);
    assert.ok(gateIdx > 0 && gateIdx < createIdx);
    assert.match(remover, /UEFN-MCP-Update/);
  });

  it('AGENTS / README / setup skill document the two update planes', () => {
    for (const text of [agents, readme, skill]) {
      assert.ok(text.includes(SITE_UPDATE_ONLY), 'docs must paste the preferred irm UpdateOnly command');
      assert.match(text, /npm run update/);
      assert.match(text, /-UpdateOnly/);
      assert.match(text, /UEFN_MCP_AUTO_UPDATE/);
      assert.match(text, /UEFN_MCP_AUTO_UPDATE=0/);
      assert.match(text, /gh repo sync \./);
      assert.match(text, /hosted vs client|update planes|Workers Builds/i);
    }
    assert.match(agents, /UEFN-MCP-Update/);
    assert.match(readme, /client_status/);
  });
});
