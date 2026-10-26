// Per-request context for the LAN HTTP endpoint.
//
// A LAN request runs inside runWithCaller({ token, uid }), so hosted
// uefnmcp.com calls made while serving it (call_hosted_mcp, search_hosted_kb,
// compile_check, share_screenshot, extract_pak_icons, ...) authenticate as the CALLER, never as
// the editor owner. Local editor tools ignore this and run locally.
import { AsyncLocalStorage } from 'node:async_hooks';

const store = new AsyncLocalStorage();

export function runWithCaller(caller, fn) {
  return store.run({ token: String(caller?.token || ''), uid: caller?.uid || null }, fn);
}

/** The LAN caller for the current request, or null on stdio / outside a LAN request. */
export function currentCaller() {
  return store.getStore() || null;
}
