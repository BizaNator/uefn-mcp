import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { findPwsh } from '../scripts/check-ps1-parse.mjs';
import { createMachineCheckin, runMachineResident } from '../src/studio-machine-resident.js';

const firstOrg = 'personal_discord.fixture';
const secondOrg = 'org_aaaaaaaaaaaaaaaa';
const url = 'https://uefnmcp.com/mcp';

function setup({ fail = () => false } = {}) {
  let orgs = [firstOrg, secondOrg];
  let running = false;
  let token = 'fixture-only';
  let uid = 'discord:fixture';
  const checkins = [];
  const enrollments = [];
  const json = (body, options) => Response.json(body, options);
  const checkin = createMachineCheckin({
    machineId: 'test-pc',
    fetchImpl: async (input, options) => {
      if (String(input) === url + '/whoami') {
        assert.equal(options.headers.authorization, 'Bearer ' + token);
        return json({ uid, orgs: orgs.map(org_id => ({ org_id })) });
      }
      assert.equal(input, url);
      assert.equal(options.headers.Authorization, 'Bearer ' + token);
      const { id, method, params } = JSON.parse(options.body);
      const result = (value) => json({ jsonrpc: '2.0', id, result: value });
      if (method === 'initialize') return result({ protocolVersion: '2025-03-26' });
      if (method === 'notifications/initialized') return new Response(null, { status: 202 });
      const args = params.arguments;
      if (params.name === 'studio_agent_enroll') {
        enrollments.push([uid, args.org_id]);
        return result({ structuredContent: { agent: 'fixture-address' } });
      }
      assert.equal(params.name, 'studio_machine_checkin');
      checkins.push(args);
      return fail(args.org_id) ? result({
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ error: { code: 'forbidden', message: 'fixture only' } }) }],
      }) : result({ structuredContent: { machine_id: args.machine_id, checked_in_at: new Date().toISOString() } });
    },
    authorize: async ({ key, url: endpoint, oauth }) => {
      assert.equal(key, '');
      assert.equal(endpoint, url);
      assert.equal(oauth.interactive, false);
      assert.match(oauth.storePath, /[\\/]studio-machine-oauth\.json$/);
      return token ? { ok: true, token } : { ok: false };
    },
    editorRunning: async () => running,
  });
  return {
    checkin, checkins, enrollments,
    setOrgs: value => { orgs = value; },
    setRunning: value => { running = value; },
    setToken: value => { token = value; },
    setUid: value => { uid = value; },
  };
}

test('checks in with no project when UEFN is closed and continues after UEFN exits', async () => {
  const f = setup();
  assert.deepEqual(await f.checkin(), { sent: 2, failed: 0 });
  f.setRunning(true);
  await f.checkin();
  f.setRunning(false);
  await f.checkin();
  assert.deepEqual(f.checkins.map(row => row.uefn_running), [false, false, true, true, false, false]);
  for (const row of f.checkins) {
    assert.equal(row.machine_id, 'test-pc');
    assert.deepEqual(Object.keys(row).sort(), ['client_version', 'machine_id', 'org_id', 'uefn_running']);
  }
  assert.equal(f.enrollments.length, 2);
});

test('rechecks memberships and enrollment when the signed-in account changes', async () => {
  const f = setup();
  await f.checkin();
  f.setOrgs([secondOrg]);
  f.setUid('discord:other-fixture');
  await f.checkin();
  assert.deepEqual(f.checkins.map(row => row.org_id), [firstOrg, secondOrg, secondOrg]);
  assert.deepEqual(f.enrollments.at(-1), ['discord:other-fixture', secondOrg]);
});

test('retries a rejected enrollment without blocking other Studios', async () => {
  let reject = true;
  const f = setup({ fail: org => reject && org === firstOrg });
  assert.deepEqual(await f.checkin(), { sent: 1, failed: 1 });
  reject = false;
  assert.deepEqual(await f.checkin(), { sent: 2, failed: 0 });
  assert.equal(f.enrollments.filter(([, org]) => org === firstOrg).length, 2);
  assert.equal(f.enrollments.filter(([, org]) => org === secondOrg).length, 1);
});

test('missing credentials send no requests, and a later sign-in recovers', async () => {
  const f = setup();
  f.setToken('');
  await assert.rejects(f.checkin(), /hosted_authentication_required/);
  assert.deepEqual(f.checkins, []);
  f.setToken('fixture-only');
  assert.deepEqual(await f.checkin(), { sent: 2, failed: 0 });
});

test('starts immediately and keeps a one-minute cadence after a failed pass', async () => {
  const controller = new AbortController();
  const calls = [];
  let tries = 0;
  await runMachineResident({
    signal: controller.signal,
    checkin: async () => {
      calls.push('checkin');
      if (!tries++) throw new Error('private detail');
      return { sent: 1, failed: 0 };
    },
    pause: async (ms) => {
      calls.push(ms);
      if (tries === 2) controller.abort();
    },
  });
  assert.deepEqual([calls[0], calls[2]], ['checkin', 'checkin']);
  for (const interval of [calls[1], calls[3]]) assert.ok(interval > 59_000 && interval <= 60_000);
});

test('Windows installer registers the resident for ordinary installs only', () => {
  const installer = readFileSync(new URL('../install.ps1', import.meta.url), 'utf8');
  assert.match(installer, /\[switch\]\$SkipMachineCheckin\b/);
  assert.match(installer, /if \(\$env:OS -eq 'Windows_NT' -and -not \$UpdateOnly -and -not \$HeadlessWorker -and -not \$SkipMachineCheckin\)/);
  assert.match(installer, /Register-MachineCheckinTask -Dir \$RepoRoot -HostedUrl \$HostedMcpUrl/);
});

test('installer task uses the installing user, starts at logon, and ignores duplicates', { skip: !findPwsh() }, () => {
  const path = fileURLToPath(new URL('../install.ps1', import.meta.url)).replace(/'/g, "''");
  const script = `
$ErrorActionPreference = 'Stop'
$env:SystemRoot = 'C:\\Windows'
$ast = [System.Management.Automation.Language.Parser]::ParseFile('${path}', [ref]$null, [ref]$null)
$fn = $ast.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Register-MachineCheckinTask' }, $true)
if (-not $fn) { throw 'resident task registration missing' }
. ([scriptblock]::Create($fn.Extent.Text))
function Get-MachineCheckinUser { @{ Name = 'PC\\Fixture'; User = @{ Value = 'S-1-5-21-1' } } }
function Get-Command { @{ Source = "C:\\Program Files\\nodejs\\node.exe" } }
function Test-Path { $true }
function Get-ScheduledTask { $script:existingTask }
function New-ScheduledTaskAction($Execute, $Argument, $WorkingDirectory) { @{ execute = $Execute; argument = $Argument; dir = $WorkingDirectory } }
function New-ScheduledTaskTrigger([switch]$AtLogOn, $User) { @{ logon = $AtLogOn.IsPresent; user = $User } }
function New-ScheduledTaskPrincipal($UserId, $LogonType, $RunLevel) { @{ user = $UserId; logonType = $LogonType; runLevel = $RunLevel } }
function New-ScheduledTaskSettingsSet($ExecutionTimeLimit, $MultipleInstances, [switch]$AllowStartIfOnBatteries, [switch]$DontStopIfGoingOnBatteries) {
  @{ policy = $MultipleInstances; allowBattery = $AllowStartIfOnBatteries.IsPresent; stopOnBattery = !$DontStopIfGoingOnBatteries.IsPresent; limit = $ExecutionTimeLimit.TotalSeconds }
}
function Register-ScheduledTask($TaskName, $Action, $Trigger, $Principal, $Settings, [switch]$Force) {
  $script:receipt = @{ name = $TaskName; action = $Action; trigger = $Trigger; principal = $Principal; settings = $Settings }
}
function Start-ScheduledTask($TaskName) { $script:receipt.started = $TaskName }
function Ok {}
function Info {}
function Warn($message) { throw $message }
function Invoke-Fixture {
  [CmdletBinding(SupportsShouldProcess)] param([string]$HostedUrl = 'https://uefnmcp.com/mcp')
  Register-MachineCheckinTask -Dir "/tmp/Jane's fixture" -HostedUrl $HostedUrl
}
Invoke-Fixture -HostedUrl 'https://preview.example/mcp'
if ($receipt) { throw 'registered for an alternate hosted endpoint' }
$script:existingTask = @{ State = 'Disabled' }
Invoke-Fixture
if ($receipt) { throw 'overwrote a disabled task' }
$script:existingTask = $null
Invoke-Fixture
$receipt | ConvertTo-Json -Depth 5 -Compress
`;
  const commandLine = Buffer.from(script, 'utf16le').toString('base64');
  const result = spawnSync(findPwsh(), ['-NoProfile', '-NonInteractive', '-EncodedCommand', commandLine], {
    encoding: 'utf8', timeout: 10_000,
  });
  assert.equal(result.status, 0, result.stderr);
  const receipt = JSON.parse(result.stdout);
  assert.deepEqual(receipt.trigger, { logon: true, user: 'PC\\Fixture' });
  assert.deepEqual(receipt.principal, { user: 'PC\\Fixture', logonType: 'Interactive', runLevel: 'Limited' });
  assert.deepEqual(receipt.settings, { policy: 'IgnoreNew', allowBattery: true, stopOnBattery: false, limit: 0 });
  assert.equal(receipt.started, receipt.name);
  const encoded = receipt.action.argument.match(/-EncodedCommand ([A-Za-z0-9+/=]+)$/)?.[1];
  assert.ok(encoded);
  const command = Buffer.from(encoded, 'base64').toString('utf16le');
  assert.match(command, /Jane''s fixture/);
  assert.match(command, /studio-machine\.mjs'/);
});
