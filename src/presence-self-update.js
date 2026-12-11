// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.

// Keep the background presence process current, hands-off. A PC whose presence never updated
// stayed on an old client for weeks (BEAR, brandon-lap: v1.0.5 in Dec 2026), because only an agent
// app's stdio boot ran the update check.
//
// Each tick runs the same check as stdio boot (runBootUpdateCheck): it fetches at most once per
// UEFN_MCP_UPDATE_CHECK_MS (6 hours by default), and fast-forwards only a clean checkout on main
// when UEFN_MCP_AUTO_UPDATE is not 0. Pulling never touches UEFN. The new code needs a new process,
// so presence tells the person (a Windows toast) and restarts itself within GRACE_MS. It does not
// wait for an agent: an editor call in flight gets the grace minute to finish, then presence
// restarts anyway. Only a machine command that is running (a p4 or Lore sync, an editor open or
// close) is never cut off; presence restarts as soon as it ends.

export const SELF_UPDATE_TICK_MS = 15 * 60 * 1000;
export const SELF_UPDATE_FIRST_MS = 2 * 60 * 1000;
export const SELF_UPDATE_GRACE_MS = 60 * 1000;
export const SELF_UPDATE_RETRY_MS = 15 * 1000;

export function createPresenceSelfUpdate({ check, idle, commandRunning = () => false, restart, notify = () => {},
  log = () => {}, now = Date.now, graceMs = SELF_UPDATE_GRACE_MS }) {
  let appliedAt = null;
  let busy = false;
  return async function tick() {
    if (busy) return { state: 'busy' };
    busy = true;
    try {
      if (appliedAt === null) {
        let status;
        try { status = await check(); } catch (error) {
          log(`update=check_failed ${String(error?.message || error).slice(0, 120)}`);
          return { state: 'check_failed' };
        }
        if (!status?.applied) return { state: status?.stale ? 'stale' : 'current' };
        appliedAt = now();
        log('update=applied restart_within_grace');
        try { await notify(); } catch { /* the restart does not depend on the toast */ }
      }
      let running = true;
      try { running = Boolean(await commandRunning()); } catch { running = true; }
      if (running) return { state: 'waiting_command' };
      let quiet = false;
      try { quiet = Boolean(await idle()); } catch { quiet = false; }
      if (!quiet && now() - appliedAt < graceMs) return { state: 'waiting_grace' };
      log(quiet ? 'update=restarting' : 'update=restarting_after_grace');
      await restart();
      return { state: 'restarting' };
    } finally {
      busy = false;
    }
  };
}
