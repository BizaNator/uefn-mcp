// Studio notifications as Windows toasts on this PC.
//
// A Studio's owner or editor picks which notifications reach people (Portal > Machines >
// Notifications): asset alerts by default, and optionally an appeal ready to send, a report,
// a PC that went offline mid-work, an agent or task blocked or waiting, and messages. Each
// shows on every PC checked in to the Studio (owner's choice, 11 Dec 2026). The server hands
// this PC the notices made since its last check-in in studio_machine_checkin_all's answer,
// studios[].notices; this shows each one once.
//
// Opt out on this PC: UEFN_STUDIO_NOTIFY=0 (all of them). UEFN_MODERATION_TOAST=0 also keeps
// asset alerts quiet here, as it does for this PC's own alerts.
// Notice text is untrusted data from the Studio: shown as plain toast text, never run.
import { spawn as spawnAsync } from 'node:child_process';
import { toastOff, toastScript } from './studio-alerts.js';

const SEEN_CAP = 500;
const PER_TICK = 5;

export function studioNotifyOff(env = process.env) {
  return ['0', 'false', 'off', 'no'].includes(String(env?.UEFN_STUDIO_NOTIFY ?? '').trim().toLowerCase());
}

const clip = (value, max) => {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
};

/**
 * Show the notices in one check-in answer as toasts. seen (a Set) keeps a notice from showing twice
 * in this process. Returns { shown, skipped }; never throws.
 */
export function showStudioNotices(checkin, { env = process.env, platform = process.platform, spawn = spawnAsync, seen = new Set() } = {}) {
  const out = { shown: 0, skipped: 0 };
  try {
    const studios = Array.isArray(checkin?.studios) ? checkin.studios : [];
    const notices = studios.flatMap(studio => (studio?.ok && Array.isArray(studio.notices) ? studio.notices : []))
      .filter(n => n && typeof n.notice_id === 'string' && typeof n.title === 'string');
    if (!notices.length) return out;
    if (platform !== 'win32' || studioNotifyOff(env)) return { shown: 0, skipped: notices.length };
    for (const notice of notices) {
      if (seen.has(notice.notice_id) || out.shown >= PER_TICK || (notice.kind === 'asset_alert' && toastOff(env))) {
        out.skipped++;
        continue;
      }
      seen.add(notice.notice_id);
      if (seen.size > SEEN_CAP) seen.delete(seen.values().next().value);
      const encoded = Buffer.from(toastScript(clip(notice.title, 120), clip(notice.body, 300)), 'utf16le').toString('base64');
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
        { detached: true, stdio: 'ignore', windowsHide: true });
      child?.on?.('error', () => {});
      child?.unref?.();
      out.shown++;
    }
  } catch {
    // A toast is a courtesy; presence goes on.
  }
  return out;
}
