import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'events';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createUeFnMcpServer } from '../src/server.js';
import { CORE_TOOLS, TOOLSETS } from '../src/toolsets.js';
import { lintPs1Source } from '../scripts/check-ps1-parse.mjs';
import {
  SCRIPT_REL,
  buildEpicUpdateStateArgs,
  decodePowerShellOutput,
  runEpicUpdateState,
  scriptPath,
} from '../src/epic-update-state.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPT = SCRIPT_REL;

function read(rel) {
  return readFileSync(join(ROOT, rel), 'utf8');
}

function mockSpawn(payload, { code = 0, stderr = '', hang = false, encoding = 'utf8' } = {}) {
  return (exe, args) => {
    mockSpawn.last = { exe, args };
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => { child.killed = true; };
    if (!hang) {
      setImmediate(() => {
        if (payload != null) {
          const buf = Buffer.isBuffer(payload)
            ? payload
            : (encoding === 'utf16le' ? Buffer.from(String(payload), 'utf16le') : Buffer.from(String(payload)));
          child.stdout.emit('data', buf);
        }
        if (stderr) child.stderr.emit('data', Buffer.from(stderr));
        child.emit('close', code);
      });
    }
    return child;
  };
}

describe('epic_update_state', () => {
  it('builds a -File invocation and refuses -Command', () => {
    const file = scriptPath(ROOT);
    const args = buildEpicUpdateStateArgs({
      scriptPath: file,
      userProfile: 'C:\\Users\\builder',
      tail: 1000,
    });
    assert.deepEqual(args.slice(0, 6), [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file,
    ]);
    assert.deepEqual(args.slice(6), ['-UserProfile', 'C:\\Users\\builder', '-Tail', '1000']);
    assert.ok(!args.some((a) => /^-Command$/i.test(a) || /^-EncodedCommand$/i.test(a)));
    assert.throws(
      () => buildEpicUpdateStateArgs({ scriptPath: '-Command' }),
      /only runs Get-EpicUpdateState/,
    );
  });

  it('decodes Windows PowerShell 5.1 UTF-16LE pipe output', () => {
    const text = '=== Processes (by executable path) ===\nnone\n';
    const utf16 = Buffer.from(text, 'utf16le');
    assert.equal(decodePowerShellOutput(utf16), text);
    const bom = Buffer.concat([Buffer.from([0xFF, 0xFE]), utf16]);
    assert.equal(decodePowerShellOutput(bom), text);
    assert.equal(decodePowerShellOutput(Buffer.from(text)), text);
  });

  it('returns script stdout and stays read-only', async () => {
    const stdout = '=== Processes (by executable path) ===\nnone\n-> A launcher self-update is staged\n';
    const result = await runEpicUpdateState({
      platform: 'win32',
      repoRoot: ROOT,
      spawn: mockSpawn(stdout),
      timeoutMs: 2000,
    });
    assert.equal(result.ok, true);
    assert.equal(result.readOnly, true);
    assert.equal(result.stopsProcesses, false);
    assert.equal(result.writesFiles, false);
    assert.equal(result.exitCode, 0);
    assert.equal(result.script, SCRIPT);
    assert.match(result.output, /executable path/);
    assert.match(result.output, /self-update is staged/);
    assert.equal(mockSpawn.last.exe, 'powershell.exe');
    assert.ok(mockSpawn.last.args.includes('-File'));
    assert.ok(mockSpawn.last.args.some((a) => a.endsWith('Get-EpicUpdateState.ps1')));
    assert.ok(!mockSpawn.last.args.includes('-Command'));
  });

  it('passes userProfile and tail through to the script', async () => {
    await runEpicUpdateState({
      platform: 'win32',
      repoRoot: ROOT,
      userProfile: 'C:\\Users\\builder',
      tail: 50,
      spawn: mockSpawn('ok'),
    });
    assert.deepEqual(
      mockSpawn.last.args.slice(-4),
      ['-UserProfile', 'C:\\Users\\builder', '-Tail', '50'],
    );
  });

  it('surfaces a non-zero exit without treating stderr-only success as failure', async () => {
    const bad = await runEpicUpdateState({
      platform: 'win32',
      repoRoot: ROOT,
      spawn: mockSpawn('partial', { code: 1, stderr: 'boom' }),
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.exitCode, 1);
    assert.equal(bad.readOnly, true);
    assert.match(bad.stderr, /boom/);

    const noisy = await runEpicUpdateState({
      platform: 'win32',
      repoRoot: ROOT,
      spawn: mockSpawn('snapshot', { code: 0, stderr: 'warning' }),
    });
    assert.equal(noisy.ok, true);
    assert.match(noisy.stderr, /warning/);
  });

  it('does not spawn off Windows', async () => {
    let spawned = false;
    const result = await runEpicUpdateState({
      platform: 'linux',
      spawn: () => { spawned = true; throw new Error('should not spawn'); },
    });
    assert.equal(spawned, false);
    assert.equal(result.ok, false);
    assert.equal(result.readOnly, true);
    assert.equal(result.stopsProcesses, false);
    assert.equal(result.writesFiles, false);
    assert.match(result.error, /Windows/);
    assert.match(result.error, /linux/);
  });

  it('rejects a multiline userProfile and an out-of-range tail', async () => {
    await assert.rejects(
      () => runEpicUpdateState({ platform: 'win32', userProfile: 'C:\\Users\\a\n-Command' }),
      /single-line/,
    );
    await assert.rejects(
      () => runEpicUpdateState({ platform: 'win32', tail: 0 }),
      /tail must be an integer/,
    );
  });

  it('times out and kills a hung snapshot', async () => {
    const spawn = mockSpawn('', { hang: true });
    await assert.rejects(
      () => runEpicUpdateState({
        platform: 'win32',
        repoRoot: ROOT,
        spawn,
        timeoutMs: 30,
      }),
      /timed out/,
    );
  });

  it('script is ASCII, PS 5.1 lint-clean, and matches processes by executable path', () => {
    const abs = join(ROOT, SCRIPT);
    const bytes = readFileSync(abs);
    const nonAscii = [...bytes].filter((b) => b > 127);
    assert.deepEqual(nonAscii, []);
    const src = bytes.toString('utf8');
    assert.deepEqual(lintPs1Source(src, SCRIPT), []);
    assert.match(src, /ExecutablePath -and \(\$_\.ExecutablePath -match/);
    assert.match(src, /\\Epic Games\\/);
    assert.doesNotMatch(src, /CommandLine/);
    assert.doesNotMatch(src, /\b(Stop-Process|Remove-Item|Set-Content|Out-File|Add-Content|New-Item|Clear-Content|Move-Item|Rename-Item|Start-Process|taskkill|schtasks)\b/);
    assert.match(src, /no process is stopped, no file is written/);
  });

  it('is registered on the epic-update toolset, not core', () => {
    const serverJs = read('src/server.js');
    const smoke = read('scripts/smoke.js');
    assert.match(serverJs, /server\.tool\(\s*'epic_update_state'/);
    assert.match(serverJs, /read-only/i);
    assert.match(serverJs, /Get-EpicUpdateState\.ps1/);
    assert.match(serverJs, /get_skill\('uefn-epic-update-troubleshooting'\)/);
    assert.match(smoke, /'epic_update_state'/);
    for (const rel of ['AGENTS.md', 'CLAUDE.md', 'README.md', 'scripts/print-mcp-config.mjs', 'docs/UEFN-EPIC-UPDATE-RECOVERY.md', 'skills/uefn-mcp-setup/SKILL.md', 'src/toolsets.js']) {
      const text = read(rel);
      assert.match(text, /epic_update_state/, rel);
      assert.match(text, /get_skill\('uefn-epic-update-troubleshooting'\)/, rel);
    }
    const group = TOOLSETS.find((t) => t.id === 'epic-update');
    assert.ok(group, 'epic-update toolset missing');
    assert.deepEqual(group.tools, ['epic_update_state', 'recover_epic_update']);
    assert.ok(group.hosted_skills.includes('uefn-epic-update-troubleshooting'));
    assert.equal(group.always_on, false);
    assert.ok(!CORE_TOOLS.includes('epic_update_state'));
  });

  it('client skill is a short hosted pointer and names the local tool', () => {
    const skill = read('skills/uefn-epic-update-troubleshooting/SKILL.md');
    assert.match(skill, /^name: uefn-epic-update-troubleshooting$/m);
    assert.match(skill, /get_skill\('uefn-epic-update-troubleshooting'\)/);
    assert.match(skill, /list_skills/);
    assert.match(skill, /call_hosted_mcp/);
    assert.match(skill, /Do not invent parallel flows/);
    assert.match(skill, /epic_update_state/);
    assert.match(skill, /enable_toolset\('epic-update'\)/);
    assert.match(skill, /Get-EpicUpdateState\.ps1/);
    assert.match(skill, /When to use/);
    assert.ok(skill.split('\n').length < 30, 'pointer should stay short');
    assert.doesNotMatch(skill, /plugInfo\.json/);
    assert.doesNotMatch(skill, /com\.epicgames\.launcher/);
    assert.doesNotMatch(skill, /## Provenance/);
    assert.doesNotMatch(skill, /SBAI-/);
  });
});

describe('epic_update_state over MCP', () => {
  it('stays hidden until enable_toolset(epic-update), then returns a read-only result', async () => {
    const server = createUeFnMcpServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'epic-update-test', version: '0' }, { capabilities: {} });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const before = (await client.listTools()).tools.map((t) => t.name);
      assert.ok(!before.includes('epic_update_state'));
      const enabled = JSON.parse(
        (await client.callTool({ name: 'enable_toolset', arguments: { id: 'epic-update' } })).content[0].text,
      );
      assert.equal(enabled.ok, true);
      assert.ok(enabled.newly_enabled.includes('epic_update_state'));
      const after = (await client.listTools()).tools.map((t) => t.name);
      assert.ok(after.includes('epic_update_state'));
      if (process.platform === 'win32') return;
      const raw = await client.callTool({ name: 'epic_update_state', arguments: {} });
      const body = JSON.parse(raw.content[0].text);
      assert.equal(raw.isError, true);
      assert.equal(body.ok, false);
      assert.equal(body.readOnly, true);
      assert.equal(body.stopsProcesses, false);
      assert.equal(body.writesFiles, false);
      assert.match(body.error, /Windows/);
    } finally {
      await client.close();
    }
  });
});
