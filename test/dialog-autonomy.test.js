import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  affirmativeClickPoint,
  clickDialogButton,
  planDialogResponse,
  stallPlan,
} from '../src/dialog-autonomy.js';
import { autonomyMode, nativeDestructiveGate, submitAllowed } from '../src/autonomy-policy.js';
import { buildP4Argv } from '../src/p4.js';

const rect = { left: 100, top: 200, right: 500, bottom: 400 };

describe('dialog autonomy', () => {
  it('places Allow inside the dialog rect without a live capture', () => {
    const point = affirmativeClickPoint(rect, 'Allow');
    assert.equal(point.liveCapture, false);
    assert.equal(point.button, 'Allow');
    assert.ok(point.x > rect.left && point.x < rect.right);
    assert.ok(point.y > rect.top && point.y < rect.bottom);
    assert.equal(affirmativeClickPoint(null), null);
  });

  it('plans a Python trust click and keeps Verse Continue behind the confirm gate', async () => {
    const trust = planDialogResponse({ id: 'python-script-trust', title: 'Allow Python', hwnd: 7, rect });
    assert.equal(trust.action, 'cu_click');
    assert.equal(trust.button, 'Allow');
    assert.equal(trust.retry, true);
    assert.match(trust.note, /not been captured live/);
    const blocked = planDialogResponse({ id: 'verse-validation-errors', title: 'Verse Validation Errors' });
    assert.equal(blocked.mode, 'confirm');
    assert.equal(blocked.action, 'gate');
    assert.match(blocked.note, /Never Continue/);
    const flipped = planDialogResponse(
      { id: 'verse-build-errors', title: 'Verse Build Errors' },
      { UEFN_MCP_AUTONOMY_CONTINUE: 'autonomous' },
    );
    assert.equal(flipped.mode, 'autonomous');
    assert.equal(flipped.action, 'cu_click');
  });

  it('clicks Allow and records the outcome', async () => {
    const calls = [];
    const acted = await clickDialogButton(
      { id: 'python-script-trust', title: 'Allow Python Scripts', hwnd: 9, rect },
      { click: async (point) => { calls.push(point); return { ok: true }; } },
    );
    assert.equal(acted.clicked, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].x, affirmativeClickPoint(rect).x);
    const missed = await clickDialogButton({ id: 'python-script-trust', title: 'Allow Python' });
    assert.equal(missed.clicked, false);
    assert.match(missed.error, /rect missing/);
  });

  it('turns a hitch with no dialog into an inspect plan', () => {
    const stall = stallPlan({ hitch: true });
    assert.equal(stall.decision, 'inspect_hitch');
    assert.match(stall.next, /cu_screenshot/);
    assert.match(stall.next, /Do not ask the user/);
    const dialog = stallPlan({ dialogs: [{ id: 'save-content', title: 'Save Content', rect }] });
    assert.equal(dialog.decision, 'dialog');
    assert.equal(dialog.plans[0].button, 'Save');
  });
});

describe('autonomy gates that still confirm', () => {
  it('refuses destructive native tools and p4 submit until the gate is flipped', () => {
    assert.equal(autonomyMode('destructive_native', {}), 'confirm');
    assert.equal(autonomyMode('spend', {}), 'confirm');
    assert.equal(autonomyMode('publish', {}), 'confirm');
    assert.equal(autonomyMode('recoverable_dialogs', {}), 'autonomous');
    assert.equal(nativeDestructiveGate('PCGToolset.StartCapture', {}).allow, false);
    assert.equal(nativeDestructiveGate('EditorToolset.ActorToolset.SetActorTransform', {}).allow, true);
    assert.equal(nativeDestructiveGate('StartCapture', { UEFN_MCP_AUTONOMY_DESTRUCTIVE: 'autonomous' }).allow, true);
    assert.equal(submitAllowed({}), true);
    assert.equal(autonomyMode('workflow_force_kill', {}), 'autonomous');
    assert.deepEqual(buildP4Argv('submit', { env: {}, paths: ['//depot/example'] }), ['submit', '//depot/example']);
    assert.throws(() => buildP4Argv('submit', { env: { UEFN_MCP_AUTONOMY_SUBMIT: 'confirm' } }), /human-gated/);
    assert.throws(() => buildP4Argv('delete', { env: {} }), /UEFN_MCP_AUTONOMY_P4_DESTRUCTIVE/);
  });
});
