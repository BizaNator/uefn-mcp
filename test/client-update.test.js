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

function makeBehindPair() {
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
  write(seed, 'later.txt', 'ahead\n');
  git(['add', 'later.txt'], seed);
  git(['commit', '-m', 'ahead on origin'], seed);
  git(['push', 'origin', 'main'], seed);
  return { root, origin, local, seed };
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
    assert.equal(nix, '/tmp/state/uefn-mcp/update-check.json');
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
    assert.match(stale.agentAction, /Tell the user/);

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
