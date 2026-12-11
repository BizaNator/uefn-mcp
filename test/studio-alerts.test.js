import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { runLogScan } from '../src/moderation-gate.js';
import { alertArgs, alertRequestId, assetPath, hostedPayload, raiseStudioAlerts, raiseTestAlert, showModerationToast, TEST_ASSET, toastScript } from '../src/studio-alerts.js';

const text = (obj) => ({ content: [{ type: 'text', text: JSON.stringify(obj) }] });
const REJ = ['rejection', 'Textures/T_Poster.uasset', '[2026.12.10-18.00.00:000][  0]LogVKEditorModeration: Error: /Rooftop/Textures/T_Poster rejected'];
const claim = () => ({ name: 'Rooftop', uefn_project_id: '0123456789abcdef0123456789abcdef', source: 'uefnproject', detected_from: '/local/path' });

function fakeHosted(script) {
  const calls = [];
  const call = async (tool, args, opts) => {
    calls.push({ tool, args, opts });
    const next = script[tool];
    const out = typeof next === 'function' ? next(args, calls) : next;
    return out ?? { ok: false, error: `no script for ${tool}` };
  };
  return { call, calls };
}

describe('studio alerts from the moderation gate', () => {
  it('names the asset as the editor does and keeps one request_id per finding', () => {
    assert.equal(assetPath('Textures/T_Poster.uasset', '/isl/Rooftop'), '/Rooftop/Textures/T_Poster');
    assert.equal(assetPath('Rooftop/Textures/T_Poster.uasset', '/isl/Rooftop'), '/Rooftop/Textures/T_Poster');
    assert.equal(assetPath('Textures\\T_Poster.uasset', ''), '/Textures/T_Poster');
    assert.equal(alertRequestId('PC', 'a', 'l'), alertRequestId('PC', 'a', 'l'));
    assert.notEqual(alertRequestId('PC', 'a', 'l'), alertRequestId('PC2', 'a', 'l'));
    assert.match(alertRequestId('PC', 'a', 'l'), /^mod-[0-9a-f]{40}$/);
  });

  it('builds one moderation alert per new rejected asset and skips unreviewed lines', () => {
    const state = { rejections: { 'Textures/T_Poster.uasset': { lines: ['line 1', 'line 2'] } } };
    const args = alertArgs([REJ, REJ, ['unreviewed', 'abc', 'x'], ['upload', 'm', 'y']], { island: '/isl/Rooftop', state, host: 'STUDIO-PC', orgId: 'org_1', projectId: 'p_rooftop' });
    assert.equal(args.length, 1);
    assert.deepEqual({ ...args[0], request_id: 'x', summary: 'x' }, { org_id: 'org_1', project_id: 'p_rooftop', request_id: 'x', kind: 'moderation', asset: '/Rooftop/Textures/T_Poster', summary: 'x', log_lines: ['line 1', 'line 2'], machine: 'STUDIO-PC' });
    assert.match(args[0].summary, /Stop every upload/);
  });

  it('identifies the project, raises the alert with an existing sign-in only, and enrolls once when asked', async () => {
    let raised = 0;
    const { call, calls } = fakeHosted({
      project_identify: { ok: true, result: text({ found: true, org_id: 'org_1', project: { canonical_id: 'p_rooftop' } }) },
      studio_alert_raise: () => (++raised === 1 ? { ok: false, error: 'This credential is not enrolled in the Studio. Call studio_agent_enroll with this org_id first.' } : { ok: true, result: text({ alert: { alert_id: 'al_1' }, repeated: false }) }),
      studio_agent_enroll: { ok: true, result: text({ ok: true }) },
    });
    const out = await raiseStudioAlerts([REJ], { island: '/isl/Rooftop', env: {}, call, host: 'STUDIO-PC', identify: claim });
    assert.deepEqual(out.raised, [{ asset: '/Rooftop/Textures/T_Poster', alert_id: 'al_1', repeated: false }]);
    assert.deepEqual(calls.map((c) => c.tool), ['project_identify', 'studio_alert_raise', 'studio_agent_enroll', 'studio_alert_raise']);
    assert.ok(calls.every((c) => c.opts.oauth.interactive === false), 'a background scan never opens a browser');
    assert.equal(calls[0].args.project.detected_from, undefined, 'the local path never leaves the PC');
    assert.equal(calls[1].args.request_id, calls[3].args.request_id);
  });

  it('skips quietly when off, with nothing new, with no project, or when the project is in no Studio', async () => {
    const never = async () => { throw new Error('must not call'); };
    assert.equal((await raiseStudioAlerts([REJ], { env: { UEFN_STUDIO_ALERTS: '0' }, call: never, identify: claim })).skipped, 'UEFN_STUDIO_ALERTS=0');
    assert.equal((await raiseStudioAlerts([['unreviewed', 'h', 'l']], { env: {}, call: never, identify: claim })).skipped, 'no new rejection');
    assert.equal((await raiseStudioAlerts([REJ], { env: {}, call: never, identify: () => null })).skipped, 'no project identity');
    const signedOut = fakeHosted({ project_identify: { ok: false, error: 'Sign in to uefnmcp first' } });
    assert.match((await raiseStudioAlerts([REJ], { env: {}, call: signedOut.call, identify: claim })).skipped, /Sign in/);
    const loose = fakeHosted({ project_identify: { ok: true, result: text({ found: false, org_id: 'org_1' }) } });
    assert.equal((await raiseStudioAlerts([REJ], { env: {}, call: loose.call, identify: claim })).skipped, 'project is not registered in a Studio');
    const failing = fakeHosted({ project_identify: { ok: true, result: text({ found: true, org_id: 'org_1', project: { canonical_id: 'p' } }) }, studio_alert_raise: { ok: false, error: 'Studio is busy' } });
    const out = await raiseStudioAlerts([REJ], { env: {}, call: failing.call, identify: claim });
    assert.deepEqual([out.raised.length, out.errors.length], [0, 1]);
  });

  it('reads structuredContent or JSON text from a hosted answer', () => {
    assert.deepEqual(hostedPayload({ result: { structuredContent: { a: 1 } } }), { a: 1 });
    assert.deepEqual(hostedPayload({ result: text({ b: 2 }) }), { b: 2 });
    assert.deepEqual(hostedPayload({ result: { content: [{ type: 'text', text: 'not json' }] } }), {});
    assert.deepEqual(hostedPayload(null), {});
  });

  it('toast: Windows only, off by setting, and nothing in an asset path is read as PowerShell', () => {
    const spawned = [];
    const spawn = (cmd, args) => { spawned.push([cmd, args]); return { on() {}, unref() {} }; };
    assert.equal(showModerationToast([REJ], { platform: 'linux', env: {}, spawn }).shown, false);
    assert.equal(showModerationToast([REJ], { platform: 'win32', env: { UEFN_MODERATION_TOAST: '0' }, spawn }).shown, false);
    assert.equal(showModerationToast([['upload', 'm', 'l']], { platform: 'win32', env: {}, spawn }).shown, false);
    assert.equal(showModerationToast([['rejection', "T_$(Remove-Item C:)'.uasset", 'l']], { island: '/isl/Rooftop', platform: 'win32', env: {}, spawn }).shown, true);
    assert.equal(spawned.length, 1);
    assert.equal(spawned[0][0], 'powershell.exe');
    const script = Buffer.from(spawned[0][1].at(-1), 'base64').toString('utf16le');
    assert.ok(!script.includes('Remove-Item'), 'the asset path travels as base64 XML');
    const xml = Buffer.from(/FromBase64String\('([^']+)'\)/.exec(toastScript('t', "a<b>&'c"))[1], 'base64').toString('utf8');
    assert.match(xml, /a&lt;b&gt;&amp;&apos;c/);
  });

  it('runLogScan hands new findings to the reporter once, and never again for the same line', () => {
    const local = mkdtempSync(join(tmpdir(), 'studio-alerts-'));
    mkdirSync(join(local, 'Logs'));
    writeFileSync(join(local, 'Logs', 'UnrealEditorFortnite.log'), `${REJ[2]}\n`);
    const env = { UEFN_LOG_DIR: join(local, 'Logs'), UEFN_MODERATION_LOG_STATE: join(local, 'state.json') };
    const seen = [];
    const onFindings = (found) => { seen.push(found.map(([k]) => k)); return { toast: { shown: false }, studio: Promise.resolve({ raised: [] }) }; };
    const first = runLogScan({ env, island: join(local, 'Rooftop'), onFindings });
    assert.ok(first.report?.studio);
    runLogScan({ env, island: join(local, 'Rooftop'), onFindings });
    assert.equal(seen.filter((k) => k.includes('rejection')).length, 1);
    const broken = runLogScan({ env, onFindings: () => { throw new Error('boom'); } });
    assert.equal(broken.error, undefined, 'a reporter failure never breaks the scan');
  });

  it('test_alert shows the toast and raises a TEST validation alert, enrolling once, and never blocks', async () => {
    const spawned = [];
    const spawn = (cmd, args) => { spawned.push([cmd, args]); return { on() {}, unref() {} }; };
    let first = true;
    const { call, calls } = fakeHosted({
      project_identify: { ok: true, result: text({ found: true, org_id: 'org_1', project: { canonical_id: 'p_rooftop' } }) },
      studio_alert_raise: () => {
        if (first) { first = false; return { ok: false, error: 'This credential is not enrolled in the Studio. Call studio_agent_enroll with this org_id first.' }; }
        return { ok: true, result: text({ alert: { alert_id: 'al_1', count: 1 } }) };
      },
      studio_agent_enroll: { ok: true, result: text({ agent_id: 'a' }) },
    });
    const out = await raiseTestAlert({ island: '/isl/Rooftop', env: {}, call, host: 'STUDIO-PC', identify: claim, platform: 'win32', spawn, now: new Date('2026-12-11T16:00:00Z') });
    assert.equal(out.ok, true);
    assert.equal(out.toast.shown, true);
    assert.deepEqual(out.studio, { raised: true, org_id: 'org_1', project_id: 'p_rooftop', alert_id: 'al_1', count: 1 });
    const raise = calls.filter((c) => c.tool === 'studio_alert_raise').at(-1).args;
    assert.equal(raise.kind, 'validation');
    assert.equal(raise.severity, 'warning');
    assert.equal(raise.asset, TEST_ASSET);
    assert.match(raise.summary, /^TEST ALERT from STUDIO-PC: not a real problem, nothing is blocked/);
    assert.match(raise.request_id, /^test-[0-9a-f]{32}$/);
    assert.equal(calls.filter((c) => c.tool === 'studio_agent_enroll').length, 1);
    assert.ok(calls.every((c) => c.opts?.oauth?.interactive === false), 'never opens a browser');
    const script = Buffer.from(spawned[0][1].at(-1), 'base64').toString('utf16le');
    const xml = Buffer.from(/FromBase64String\('([^']+)'\)/.exec(script)[1], 'base64').toString('utf8');
    assert.match(xml, /UEFNMCP test alert \(Rooftop\)/);
    // Off switches and a project outside any Studio come back as reasons.
    const off = await raiseTestAlert({ env: { UEFN_STUDIO_ALERTS: '0', UEFN_MODERATION_TOAST: '0' }, call, platform: 'win32', spawn, identify: claim });
    assert.equal(off.ok, false);
    assert.equal(off.studio.skipped, 'UEFN_STUDIO_ALERTS=0');
    assert.equal(off.toast.reason, 'UEFN_MODERATION_TOAST=0');
    const none = await raiseTestAlert({ env: {}, call: fakeHosted({ project_identify: { ok: true, result: text({ found: false }) } }).call, platform: 'linux', spawn, identify: claim });
    assert.equal(none.studio.skipped, 'project is not registered in a Studio');
  });
});
