// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.

// Keep the background presence process current. A PC whose presence never updated stayed on an
// old client for weeks (BEAR, brandon-lap: v1.0.5 in Dec 2026), because only an agent app's stdio
// boot ran the update check.
//
// Each tick runs the same check as stdio boot (runBootUpdateCheck): it fetches at most once per
// UEFN_MCP_UPDATE_CHECK_MS (6 hours by default), and fast-forwards only a clean checkout on main
// when UEFN_MCP_AUTO_UPDATE is not 0. Pulling never touches UEFN. The new code needs a new process,
// so presence restarts itself, but only while idle: no machine command running and no editor call
// in flight. Restarting presence mid-call leaves that call uncertain on the server.

export const SELF_UPDATE_TICK_MS = 15 * 60 * 1000;
export const SELF_UPDATE_FIRST_MS = 2 * 60 * 1000;

export function createPresenceSelfUpdate({ check, idle, restart, log = () => {} }) {
  let pending = false;
  let busy = false;
  return async function tick() {
    if (busy) return { state: 'busy' };
    busy = true;
    try {
      if (!pending) {
        let status;
        try { status = await check(); } catch (error) {
          log(`update=check_failed ${String(error?.message || error).slice(0, 120)}`);
          return { state: 'check_failed' };
        }
        if (!status?.applied) return { state: status?.stale ? 'stale' : 'current' };
        pending = true;
        log('update=applied restart_when_idle');
      }
      let quiet = false;
      try { quiet = await idle(); } catch { quiet = false; }
      if (!quiet) return { state: 'waiting_idle' };
      log('update=restarting');
      await restart();
      return { state: 'restarting' };
    } finally {
      busy = false;
    }
  };
}
