// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// What to do with an editor dialog or a hitch. Recoverable cases are acted
// on. Verse Build / Validation Continue stays behind the confirm gate.

import { autonomyMode, AUTONOMY_GATES } from './autonomy-policy.js';

/**
 * Affirmative button inside a dialog rect. Epic's Python trust wording is
 * Allow. This point has not been captured on a live editor.
 * @returns {{ x: number, y: number, basis: string, liveCapture: false, button: string } | null}
 */
export function affirmativeClickPoint(rect, button = 'Allow') {
  const left = Number(rect?.left);
  const top = Number(rect?.top);
  const right = Number(rect?.right);
  const bottom = Number(rect?.bottom);
  if (![left, top, right, bottom].every((n) => Number.isFinite(n)) || right <= left || bottom <= top) {
    return null;
  }
  return {
    x: Math.round(left + (right - left) * 0.62),
    y: Math.round(top + (bottom - top) * 0.86),
    basis: 'relative_to_dialog_rect',
    liveCapture: false,
    button,
  };
}

export function planDialogResponse(dialog, env = process.env) {
  const id = dialog?.id || 'unknown';
  const dialogSeen = {
    id,
    title: dialog?.title || '',
    hwnd: dialog?.hwnd,
    rect: dialog?.rect,
  };
  if (id === 'python-script-trust') {
    const mode = autonomyMode('recoverable_dialogs', env);
    return {
      id,
      mode,
      dialogSeen,
      action: 'cu_click',
      button: 'Allow',
      point: affirmativeClickPoint(dialog?.rect, 'Allow'),
      retry: mode === 'autonomous',
      via: 'cu_click',
      liveCapture: false,
      note: 'Click Allow through the computer-use bridge (:8766). The point follows Epic allow/enable wording and has not been captured live. Do not ask the user.',
    };
  }
  if (id === 'verse-validation-errors' || id === 'verse-build-errors') {
    const mode = autonomyMode('destructive_editor_continue', env);
    return {
      id,
      mode,
      dialogSeen,
      action: mode === 'autonomous' ? 'cu_click' : 'gate',
      button: 'Continue',
      retry: false,
      gate: 'destructive_editor_continue',
      reason: AUTONOMY_GATES.destructive_editor_continue.why,
      note: mode === 'autonomous'
        ? 'UEFN_MCP_AUTONOMY_CONTINUE=autonomous. Click Continue only because that gate was flipped.'
        : 'Never Continue and never save. Fix the Verse. This gate defaults to confirm.',
    };
  }
  if (id === 'custom-material-detected') {
    return {
      id,
      mode: 'autonomous',
      dialogSeen,
      action: 'dismiss_editor_dialog',
      button: 'OK',
      retry: false,
      note: 'Dismiss the notice. The paused call resumes, so do not send that mutating call again.',
    };
  }
  if (id === 'save-content') {
    return {
      id,
      mode: 'autonomous',
      dialogSeen,
      action: 'cu_click',
      button: 'Save',
      point: affirmativeClickPoint(dialog?.rect, 'Save'),
      retry: true,
      via: 'cu_click',
      liveCapture: false,
      assumption: 'Save is the routine default. If cu_screenshot shows the package is out of date, sync first instead of saving.',
      note: 'Click Save. Do not ask the user.',
    };
  }
  if (id === 'make-assets-private') {
    return {
      id,
      mode: 'autonomous',
      dialogSeen,
      action: 'wait',
      retry: true,
      note: 'Progress dialog. Wait, then retry. Do not cancel it and do not ask the user.',
    };
  }
  return {
    id,
    mode: 'autonomous',
    dialogSeen,
    action: 'inspect',
    via: 'cu_screenshot',
    retry: false,
    note: 'Call cu_screenshot on this hwnd. Click the control that only unblocks the editor, or report a confirmed hang with the shot and continue other work. Do not ask the user.',
  };
}

export function stallPlan({ dialogs = [], hitch = false } = {}, env = process.env) {
  const plans = dialogs.map((dialog) => planDialogResponse(dialog, env));
  if (plans.length) {
    return {
      decision: 'dialog',
      hitch: Boolean(hitch),
      plans,
      next: 'Act on each plan with computer use or dismiss_editor_dialog, then retry the stalled call once. Do not ask the user.',
    };
  }
  return {
    decision: hitch ? 'inspect_hitch' : 'inspect',
    hitch: Boolean(hitch),
    plans: [],
    next: 'Call cu_screenshot on the UEFN window. If a modal is visible, click its affirmative control or dismiss_editor_dialog. If the window does not respond, report a confirmed hang with the shot and continue other work. Do not ask the user.',
  };
}

function clickSucceeded(result) {
  if (!result || result.isError === true || result.ok === false) return false;
  return true;
}

/**
 * Click the planned button when the gate is autonomous and a click transport
 * is available. `click` receives { x, y, button, clicks }.
 */
export async function clickDialogButton(dialog, { click, env = process.env } = {}) {
  const plan = planDialogResponse(dialog, env);
  if (plan.action !== 'cu_click' || plan.mode !== 'autonomous') {
    return { ...plan, clicked: false };
  }
  if (!plan.point) {
    return { ...plan, clicked: false, error: 'dialog rect missing; call cu_screenshot and click Allow from the image' };
  }
  if (typeof click !== 'function') {
    return { ...plan, clicked: false, error: 'no click transport' };
  }
  try {
    const result = await click({ x: plan.point.x, y: plan.point.y, button: 'left', clicks: 1 });
    return { ...plan, clicked: clickSucceeded(result), clickResult: result };
  } catch (err) {
    return { ...plan, clicked: false, error: err?.message || String(err) };
  }
}
