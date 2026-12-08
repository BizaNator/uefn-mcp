import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { discoverComputerUseFallback } from '../src/computer-use.js';
import { getOnboardingStatus } from '../src/onboarding.js';

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'uefn-fallback-skill-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

test('discovers the installed skill under its declared name and returns a resolved path', t => {
  const home = fixture(t), codex = join(home, 'configured-codex');
  const path = join(codex, 'skills', 'fleet-computer-use', 'SKILL.md');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, '---\nname: studio_computeruse\n---\n# Skill\n');
  const result = discoverComputerUseFallback({ home, env: { CODEX_HOME: codex } });
  assert.equal(result.available, true);
  assert.equal(result.name, 'studio_computeruse');
  assert.deepEqual(result.aliases, ['fleet-computer-use', 'studio_computeruse']);
  assert.equal(result.skillPath, realpathSync(path));
});

test('discovery explains a missing skill or invalid explicit installation path', t => {
  const home = fixture(t);
  assert.equal(discoverComputerUseFallback({ home, env: {} }).reason, 'computer_use_skill_not_found');
  const path = join(home, 'custom-install', 'SKILL.md');
  const env = { UEFN_MCP_COMPUTER_USE_SKILL_PATH: path };
  assert.equal(discoverComputerUseFallback({ home, env }).reason, 'configured_computer_use_skill_unavailable');
  mkdirSync(dirname(path));
  writeFileSync(path, '---\nname: unrelated-skill\n---\n');
  assert.equal(discoverComputerUseFallback({ home, env }).reason, 'configured_computer_use_skill_unavailable');
  writeFileSync(path, '---\nname: fleet-computer-use\n---\n');
  assert.equal(discoverComputerUseFallback({ home, env }).skillPath, realpathSync(path));
});

test('onboarding names the popup shot flow and the fresh editor capture after Launcher', t => {
  const state = getOnboardingStatus({ env: {}, storePath: join(fixture(t), 'onboarding.json') });
  assert.match(state.windowRecovery.popup, /Session Options.*dialogs\[\]\.selector.*cu_click/);
  assert.match(state.windowRecovery.launcher, /computerUse\.fallback.*Launcher/);
  assert.match(state.windowRecovery.returnToEditor, /fresh.*cu_screenshot.*target=uefn/);
});
