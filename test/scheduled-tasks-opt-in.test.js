import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function read(rel) {
  return readFileSync(join(ROOT, rel), 'utf8');
}

const KNOWN_TASKS = [
  'UEFN-Compile-Worker',
  'UEFN-Compile-Worker-Watchdog',
  'UEFN-Watchdog',
  'UEFN-MCP-Update',
];

describe('VISL-440 scheduled tasks are opt-in', () => {
  const provision = read('client/provision_worker.cmd');
  const setup = read('client/setup.ps1');
  const install = read('install.ps1');
  const remover = read('client/remove_scheduled_tasks.cmd');
  const setupMd = read('client/SETUP.md');
  const indexJs = read('index.js');
  const hosted = read('src/hosted-mcp-client.js');

  it('provision_worker.cmd defaults REGISTER=0 and gates schtasks on /registerstartup or /headless', () => {
    assert.match(provision, /set "REGISTER=0"/);
    assert.match(provision, /\/registerstartup/);
    assert.match(provision, /\/headless/);
    assert.match(provision, /if "%REGISTER%"=="1"/);
    assert.match(provision, /skipped scheduled tasks/);

    const createIdx = provision.indexOf('schtasks /Create');
    assert.ok(createIdx > 0, 'schtasks /Create must still exist for the opt-in path');
    const gateIdx = provision.lastIndexOf('if "%REGISTER%"=="1"', createIdx);
    assert.ok(gateIdx > 0 && gateIdx < createIdx, 'schtasks /Create must sit inside the REGISTER=1 gate');

    const defaultBlock = provision.slice(0, provision.indexOf(':parsed'));
    assert.doesNotMatch(defaultBlock, /schtasks \/Create/);
  });

  it('setup.ps1 does not create UEFN-Watchdog unless an opt-in flag or yes prompt', () => {
    assert.match(setup, /\$RegisterWatchdog/);
    assert.match(setup, /\$RegisterStartupTask/);
    assert.match(setup, /\$HeadlessWorker/);
    assert.match(setup, /OPT-IN only \(VISL-440\)/);
    assert.match(setup, /operator said no \/ default N/);
    assert.match(setup, /Pass -RegisterWatchdog to arm crash recovery/);

    const createIdx = setup.indexOf('schtasks /Create');
    assert.ok(createIdx > 0);
    const wantIdx = setup.lastIndexOf('$wantTask', createIdx);
    assert.ok(wantIdx > 0 && wantIdx < createIdx, 'schtasks /Create must sit behind $wantTask');
  });

  it('install.ps1 forwards opt-in flags and does not default them on', () => {
    assert.match(install, /\[switch\]\$RegisterWatchdog/);
    assert.match(install, /\[switch\]\$RegisterStartupTask/);
    assert.match(install, /\[switch\]\$HeadlessWorker/);
    assert.match(install, /if \(\$RegisterWatchdog\) \{ \$setupArgs\.RegisterWatchdog = \$true \}/);
    assert.doesNotMatch(install, /\$setupArgs\.RegisterWatchdog = \$true\s*\n(?!.*if)/);
  });

  it('install.ps1 daily client update is opt-in and never ONSTART', () => {
    assert.match(install, /\[switch\]\$RegisterDailyUpdate/);
    assert.match(install, /\[switch\]\$UpdateOnly/);
    assert.match(install, /UEFN-MCP-Update/);
    assert.match(install, /\/SC DAILY/);
    assert.doesNotMatch(install, /schtasks \/Create[^\n]*ONSTART/);
    assert.doesNotMatch(install, /\/SC ONSTART/);
    const createIdx = install.indexOf('schtasks /Create');
    assert.ok(createIdx > 0);
    const gateIdx = install.lastIndexOf('RegisterDailyUpdate', createIdx);
    assert.ok(gateIdx > 0 && gateIdx < createIdx, 'UEFN-MCP-Update must sit behind -RegisterDailyUpdate');
  });

  it('documents schtasks /Delete for every known task name', () => {
    for (const name of KNOWN_TASKS) {
      assert.match(remover, new RegExp(name));
      assert.match(setupMd, new RegExp(`schtasks /Delete /TN "${name}" /F`));
    }
    assert.match(provision, /UEFN-Compile-Worker/);
    assert.match(provision, /UEFN-Compile-Worker-Watchdog/);
    assert.match(provision, /schtasks \/Delete \/TN "UEFN-Compile-Worker" \/F/);
    assert.match(setup, /schtasks \/Delete \/TN "UEFN-Watchdog" \/F/);
    assert.match(remover, /schtasks \/Delete \/TN "%~1" \/F/);
  });

  it('remove_scheduled_tasks.cmd is present and only deletes the known names', () => {
    assert.equal(existsSync(join(ROOT, 'client', 'remove_scheduled_tasks.cmd')), true);
    assert.match(remover, /VISL-440/);
    assert.doesNotMatch(remover, /schtasks \/Create/);
  });

  it('this package speaks stdio locally; Streamable HTTP is a hosted client, not a server', () => {
    assert.match(indexJs, /StdioServerTransport/);
    assert.doesNotMatch(indexJs, /SSEServerTransport|StreamableHTTPServerTransport|createServer\(/);
    assert.match(hosted, /Streamable HTTP MCP client/);
    assert.match(hosted, /HOSTED_MCP_URL/);
    // Intended network exposure is documented as a gap — do not claim an HTTP server exists.
    const agents = read('AGENTS.md');
    assert.match(agents, /Streamable HTTP/);
    assert.match(agents, /not implemented/i);
    assert.match(agents, /stdio/);
  });
});

describe('uefn-watchdog.cmd cannot hard-loop the editor', () => {
  const wd = read('client/uefn-watchdog.cmd');

  it('is ASCII and checked out CRLF (cmd labels break under LF; setup renders it -Encoding ASCII)', () => {
    assert.doesNotMatch(wd, /[^\x00-\x7f]/);
    assert.match(read('.gitattributes'), /^\*\.cmd text eol=crlf\r?$/m);
  });

  it('takes a single-instance lock before any check', () => {
    assert.match(wd, /mkdir "%LOCK%" 2>nul && goto :locked/);
    assert.ok(wd.indexOf('mkdir "%LOCK%"') < wd.indexOf('tasklist.exe'));
  });

  it('gives a booting editor a grace period before killing it', () => {
    assert.match(wd, /set GRACE_STRIKES=\d+/);
  });

  it('counts down with a cancel key and caps relaunches per window', () => {
    assert.match(wd, /choice\.exe" \/c YN \/t %COUNTDOWN_S% \/d Y/);
    assert.match(wd, /set COUNTDOWN_S=20/);
    assert.match(wd, /set MAX_RELAUNCHES=\d+/);
    assert.ok(wd.indexOf('choice.exe') < wd.indexOf('taskkill.exe'));
  });

  it('never uses find (fleet rule) and calls system tools by full path', () => {
    const code = wd.split(/\r?\n/).filter((l) => !/^\s*REM\b/i.test(l)).join('\n');
    assert.doesNotMatch(code, /\bfind(\.exe)?\b/i);
    assert.match(wd, /"%SYS%\\findstr\.exe" \/i \/c:"%PROC%"/);
    assert.match(wd, /"%SYS%\\tasklist\.exe"/);
  });
});
