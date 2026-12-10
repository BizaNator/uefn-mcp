// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Actionable Fortnite / UEFN update recovery. The snapshot tool stays
// read-only. This path saves, graceful-closes, then force-kills identified
// blockers, and records a computer-use retry when a person takes the window.

import { isComputerUseConflict, scheduleComputerUseRetry } from './pending-retries.js';
import { closeBlockers, selectUpdateBlockers } from './process-recovery.js';

export function updateNeeded(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return false;
  if (snapshot.pending === true || snapshot.blocked === true || snapshot.updateNeeded === true) return true;
  const text = `${snapshot.stdout || ''} ${snapshot.summary || ''}`;
  return /pending|staged|update available|still running|blocked|resume/i.test(text);
}

export async function recoverEpicUpdate({
  snapshot,
  processes = [],
  identity = {},
  save,
  graceful,
  force,
  stillAlive,
  userInput,
  now,
  storePath,
} = {}) {
  if (isComputerUseConflict(userInput || {})) {
    const retry = scheduleComputerUseRetry({
      what: 'recover_epic_update',
      reason: userInput.reason || userInput.error || 'user_input',
      now,
      storePath,
    });
    return { ok: false, yielded: true, asked: false, ...retry };
  }
  if (!updateNeeded(snapshot)) {
    return {
      ok: true,
      action: 'none',
      asked: false,
      killed: [],
      skipped: [],
      note: 'No pending or blocked Fortnite or UEFN update was detected. Nothing was closed.',
    };
  }
  const selected = selectUpdateBlockers(processes, identity);
  const closed = await closeBlockers(selected.matched, { save, graceful, force, stillAlive });
  return {
    ok: true,
    action: 'recover',
    asked: false,
    autonomous: true,
    identity: {
      projectPath: identity.projectPath || null,
      pid: identity.pid ?? null,
      windowPid: identity.windowPid ?? null,
    },
    save: closed.save,
    killed: closed.killed,
    skipped: selected.skipped,
    launcher: {
      action: 'resume_update',
      via: 'computer_use_or_launcher',
      liveCapture: false,
      note: 'Resume Fortnite and UEFN in the Epic Games Launcher. Button positions have not been captured live.',
    },
    next: [
      'Wait until neither Fortnite nor UEFN shows Update, Install, Resume, or Verifying.',
      'Verify the installed version.',
      'Relaunch the editor on the same project.',
    ],
  };
}
