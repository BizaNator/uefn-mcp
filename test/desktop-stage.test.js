import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { clientFiles, verifyNode, NODE_EXE_SHA256 } from '../desktop/scripts/stage-client.mjs';

test('the desktop app ships the client without tests, CI or the app project itself', () => {
  assert.deepEqual(
    clientFiles(['index.js', 'src/a.js', 'scripts/presence.mjs', 'test/a.test.js', '.github/workflows/ci.yml',
      'desktop/ui/app.js', 'client/relay-v2/x.py', 'client/setup.ps1', '']),
    ['index.js', 'src/a.js', 'scripts/presence.mjs', 'client/setup.ps1']);
});

test('the bundled Node runtime is refused unless it matches the pinned hash', () => {
  assert.throws(() => verifyNode(Buffer.from('not node'), 'x64'), /mismatch/);
  assert.throws(() => verifyNode(Buffer.from('x'), 'mips'), /No pinned/);
  for (const hash of Object.values(NODE_EXE_SHA256)) assert.match(hash, /^[0-9a-f]{64}$/);
});

test('app, installer and Rust package versions agree, and the app never asks a page for an address', () => {
  const read = path => readFileSync(new URL('../desktop/' + path, import.meta.url), 'utf8');
  const config = JSON.parse(read('src-tauri/tauri.conf.json'));
  assert.equal(config.version, JSON.parse(read('package.json')).version);
  assert.match(read('src-tauri/Cargo.toml'), new RegExp(`^version = "${config.version}"$`, 'm'));
  assert.deepEqual(config.plugins.updater.endpoints, ['https://uefnmcp.com/download/desktop/latest.json']);
  const capability = JSON.parse(read('src-tauri/capabilities/default.json'));
  assert.deepEqual(capability.windows, ['settings']); // the chat window loads the Portal and gets no commands
});

test('the updater feed points at uefnmcp.com and refuses an unsigned installer', async () => {
  const { latestJson } = await import('../desktop/scripts/make-latest.mjs');
  const feed = latestJson({ version: '0.1.0', installer: 'UEFNMCP_0.1.0_x64-setup.exe', signature: 'sig\n', now: new Date(0) });
  assert.deepEqual(feed, { version: '0.1.0', pub_date: '1970-01-01T00:00:00.000Z',
    platforms: { 'windows-x86_64': { signature: 'sig', url: 'https://uefnmcp.com/download/desktop/UEFNMCP_0.1.0_x64-setup.exe' } } });
  assert.throws(() => latestJson({ version: '0.1.0', installer: 'UEFNMCP_0.1.0_x64-setup.exe', signature: ' ' }), /not signed/);
  assert.throws(() => latestJson({ version: '0.1', installer: 'a-setup.exe', signature: 's' }), /x\.y\.z/);
  assert.throws(() => latestJson({ version: '0.1.0', installer: '../evil.exe', signature: 's' }), /installer name/);
});
