import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import {
  ONBOARDING_COMPLETE_ENV,
  ONBOARDING_STORE_ENV,
  ONBOARDING_SUGGESTED,
  WELCOME_SKILL,
  completeOnboarding,
  defaultOnboardingStatePath,
  getOnboardingStatus,
  parseOnboardingCompleteFlag,
} from '../src/onboarding.js';
import { clientStatus } from '../src/client-status.js';
import { createUeFnMcpServer } from '../src/server.js';
import { CORE_TOOLS } from '../src/toolsets.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('first-run onboarding flag', () => {
  it('defaultOnboardingStatePath is under the user profile, not the git checkout', () => {
    const win = defaultOnboardingStatePath({ LOCALAPPDATA: 'C:\\Users\\dev\\AppData\\Local' }, 'win32');
    assert.equal(win, join('C:\\Users\\dev\\AppData\\Local', 'uefn-mcp', 'onboarding.json'));
    const nix = defaultOnboardingStatePath({ XDG_CONFIG_HOME: '/home/dev/.config' }, 'linux');
    assert.equal(nix, join('/home/dev/.config', 'uefn-mcp', 'onboarding.json'));
    const override = defaultOnboardingStatePath({ [ONBOARDING_STORE_ENV]: '/tmp/welcome.json' });
    assert.equal(override, '/tmp/welcome.json');
  });

  it('parseOnboardingCompleteFlag is off unless explicitly set', () => {
    assert.equal(parseOnboardingCompleteFlag(undefined), false);
    assert.equal(parseOnboardingCompleteFlag(''), false);
    assert.equal(parseOnboardingCompleteFlag('0'), false);
    assert.equal(parseOnboardingCompleteFlag('false'), false);
    assert.equal(parseOnboardingCompleteFlag('1'), true);
    assert.equal(parseOnboardingCompleteFlag('true'), true);
    assert.equal(parseOnboardingCompleteFlag('yes'), true);
    assert.equal(parseOnboardingCompleteFlag('on'), true);
  });

  it('getOnboardingStatus is incomplete by default and lists suggested next steps', () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-onboard-'));
    try {
      const store = join(dir, 'onboarding.json');
      const status = getOnboardingStatus({ env: {}, storePath: store });
      assert.equal(status.complete, false);
      assert.deepEqual(status.suggested, [...ONBOARDING_SUGGESTED]);
      assert.equal(status.playbook, `get_skill('${WELCOME_SKILL}')`);
      assert.equal(status.howToComplete, 'complete_onboarding');
      assert.match(status.note, /do not ask/i);
      assert.match(status.note, /Studio Sync/);
      assert.match(status.note, /prepare_fab_source/);
      assert.match(status.note, /uefn-itemization/);
      assert.match(status.suggested[1], /list_skills/);
      assert.match(status.suggested[1], /uefn-welcome/);
      assert.ok(status.suggested.some((s) => /Fab prepare/i.test(s)));
      assert.ok(status.suggested.some((s) => /just wire the editor/i.test(s)));
      assert.match(status.note, /list_skills/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('env flag marks onboarding complete without a file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-onboard-'));
    try {
      const store = join(dir, 'onboarding.json');
      const status = getOnboardingStatus({
        env: { [ONBOARDING_COMPLETE_ENV]: '1' },
        storePath: store,
      });
      assert.equal(status.complete, true);
      assert.equal(status.howToComplete, null);
      assert.match(status.note, /already done/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('completeOnboarding persists under the given store and later reads complete', () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-onboard-'));
    try {
      const store = join(dir, 'onboarding.json');
      const result = completeOnboarding({ storePath: store, now: '2026-10-02T00:00:00.000Z' });
      assert.equal(result.ok, true);
      assert.equal(result.complete, true);
      assert.equal(result.store, store);
      const written = JSON.parse(readFileSync(store, 'utf8'));
      assert.equal(written.complete, true);
      assert.equal(written.completedAt, '2026-10-02T00:00:00.000Z');
      const status = getOnboardingStatus({ env: {}, storePath: store });
      assert.equal(status.complete, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('client_status includes onboarding from the profile store', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'uefn-onboard-'));
    try {
      const store = join(dir, 'onboarding.json');
      const status = await clientStatus({
        env: {},
        onboardingStore: store,
        repoRoot: ROOT,
      });
      assert.equal(status.onboarding.complete, false);
      assert.ok(Array.isArray(status.onboarding.suggested));
      assert.equal(status.onboarding.playbook, "get_skill('uefn-welcome')");
      assert.equal(typeof status.hosted.hint, 'string');
      assert.match(status.hosted.hint, /no hosted calls this process yet|Prefer get_skill/);
      assert.equal(typeof status.hosted.callsThisProcess, 'number');
      assert.equal(typeof status.hosted.oauthTokenPresent, 'boolean');
      assert.equal(typeof status.hosted.keyPresent, 'boolean');
      assert.match(status.hosted.note, /not Cloudflare analytics/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('complete_onboarding is always-on core and registered', async () => {
    assert.ok(CORE_TOOLS.includes('complete_onboarding'));
    const server = createUeFnMcpServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'onboard', version: '0' }, { capabilities: {} });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name);
      assert.ok(names.includes('complete_onboarding'));
      assert.ok(names.includes('client_status'));
    } finally {
      await client.close();
    }
  });
});
