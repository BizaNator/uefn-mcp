import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const doctor = join(dirname(fileURLToPath(import.meta.url)), '..', 'client', 'doctor.ps1');
const shell = process.platform === 'win32'
  ? (spawnSync('pwsh', ['-NoProfile', '-Command', '1'], { windowsHide: true }).status === 0 ? 'pwsh' : 'powershell')
  : null;

function epicLoginLine(logText) {
  const root = mkdtempSync(join(tmpdir(), 'doctor-eplogin-'));
  try {
    const logs = join(root, 'logs'); const project = join(root, 'project');
    mkdirSync(logs); mkdirSync(project);
    writeFileSync(join(logs, 'UnrealEditorFortnite.log'), logText);
    const r = spawnSync(shell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', doctor, '-ProjectPath', project, '-LogDir', logs],
      { encoding: 'utf8', windowsHide: true, timeout: 120000 });
    return (r.stdout + r.stderr).split(/\r?\n/).find((l) => /^\[(FAIL|WARN| OK |info)\] epic-login /.test(l)) || null;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const POLL = '[2026.12.07-02.57.45:402][612]LogEOSSDK: LogEOSAuth: FRequestEpicAccountSessionWithDeviceCodePollTask requesting next poll VerificationUrlComplete=https://www.epicgames.com/activate?userCode=ABCDEFGH\n';
const REFRESH = '[2026.12.07-04.13.36:060][344]LogEOSSDK: LogEOSAuth: LoginWithType FLoginWithPersistentRefreshToken RefreshToken=<Redacted>\n';
const LOGGED_IN = '[2026.12.07-04.13.38:687][983]LogOnlineParty: MCP: HandleLoginChanged: LocalUserId=[x] LoginStatus=[LoggedIn]\n';

describe('doctor epic-login', { skip: !shell && 'doctor.ps1 runs on Windows only' }, () => {
  it('fails while the editor waits on an Epic device-code sign-in', () => {
    const line = epicLoginLine(POLL + POLL);
    assert.match(line, /\[FAIL\] epic-login/);
    assert.match(line, /Fortnite_Studio\?action=launch/);
  });

  it('passes once the editor signed in with a cached refresh token', () => {
    assert.match(epicLoginLine(REFRESH + LOGGED_IN), /\[ OK \] epic-login .*cached refresh token/);
  });

  it('does not fail when a device-code poll was followed by a sign-in', () => {
    assert.doesNotMatch(epicLoginLine(POLL + LOGGED_IN) || '', /\[FAIL\]/);
  });

  it('stays silent when the log has no Epic sign-in lines', () => {
    assert.equal(epicLoginLine('[2026.12.07-04.18.08:946][  0]LogValkyrie: Display: nothing\n'), null);
  });
});
