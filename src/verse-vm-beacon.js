// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// FORT-1202789 (Needs Triage). UEFN 43.12: Launch Session and Push Changes
// cook, then the edit server stops. Retire this module when Epic closes the
// ticket: delete the file, the log-parser call, and the pointer lines.

/** Beacon text counts only inside this window after a cook-finished line. */
export const VERSE_VM_BEACON_WINDOW_MS = 60_000;

export const VERSE_VM_BEACON_ID = 'verse_vm_beacon_43_12';

export const VERSE_VM_BEACON_TICKET = 'FORT-1202789';

/** A cook-complete line: "Cooking ... finished". */
export const COOK_FINISHED_RE = /Cooking\b.{0,160}\bfinished\b/i;

/** Editor-log beacon failure. Either phrase is enough, with a recent cook. */
export const BEACON_FAILURE_RE = /Failed to connect to beacon|Server connection lost/i;

/** Fortnite client network error. Flags on its own. */
export const PROCESSING_ERROR_RE = /errors\.com\.epicgames\.common\.processing\b/i;

export const VERSE_VM_BEACON_SUMMARY =
  'Launch Session and Push Changes fail after cook (FORT-1202789, Needs Triage, UEFN 43.12 since 24 Nov 2026). '
  + 'The cook logs Cooking finished, then about 30 s later the edit server stops: Failed to connect to beacon or Server connection lost. '
  + 'The Fortnite client shows errors.com.epicgames.common.processing. '
  + 'Turn Use Verse VM off in the dropdown next to Launch Session. There is no direct tool: use computer use (cu_screenshot, then click that dropdown and uncheck Use Verse VM). '
  + 'Retry the launch or push with session_control. Record use_verse_vm off and that the launch or push was retried. '
  + 'Details: get_skill(\'uefn-epic-update-troubleshooting\').';

export const VERSE_VM_BEACON_ACTION = Object.freeze({
  id: 'disable_use_verse_vm',
  ticket: VERSE_VM_BEACON_TICKET,
  control: 'Use Verse VM',
  where: 'dropdown next to Launch Session',
  method: 'computer_use',
  then: 'retry_launch_or_push',
  record: Object.freeze(['use_verse_vm_off', 'retried']),
});

function parseUeLogTimestamp(line) {
  const match = /\[(\d{4})\.(\d{2})\.(\d{2})-(\d{2})\.(\d{2})\.(\d{2}):(\d{3})\]/.exec(line);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, ms] = match;
  return new Date(Date.UTC(+year, +month - 1, +day, +hour, +minute, +second, +ms));
}

/**
 * Scan one log (editor or client). Returns one known-issue object, or null.
 * Beacon text flags only within VERSE_VM_BEACON_WINDOW_MS after Cooking finished.
 * errors.com.epicgames.common.processing flags on its own.
 */
export function findVerseVmBeaconIssue(lines) {
  const list = Array.isArray(lines) ? lines : [lines];
  let cookAt = null;
  const signals = [];
  let beaconLine = null;
  let processingLine = null;
  let deltaMs = null;
  for (const raw of list) {
    const line = String(raw ?? '');
    if (!line.trim()) continue;
    if (COOK_FINISHED_RE.test(line)) {
      const at = parseUeLogTimestamp(line);
      if (at) cookAt = at;
    }
    if (cookAt && BEACON_FAILURE_RE.test(line)) {
      const at = parseUeLogTimestamp(line);
      if (at) {
        const delta = at.getTime() - cookAt.getTime();
        if (delta >= 0 && delta <= VERSE_VM_BEACON_WINDOW_MS) {
          if (!signals.includes('beacon_after_cook')) signals.push('beacon_after_cook');
          beaconLine = line.trim();
          deltaMs = delta;
        }
      }
    }
    if (PROCESSING_ERROR_RE.test(line)) {
      if (!signals.includes('common_processing')) signals.push('common_processing');
      processingLine = line.trim();
    }
  }
  if (!signals.length) return null;
  return {
    id: VERSE_VM_BEACON_ID,
    ticket: VERSE_VM_BEACON_TICKET,
    status: 'Needs Triage',
    skill: 'uefn-epic-update-troubleshooting',
    summary: VERSE_VM_BEACON_SUMMARY,
    hint: VERSE_VM_BEACON_SUMMARY,
    remediation: VERSE_VM_BEACON_SUMMARY,
    action: VERSE_VM_BEACON_ACTION,
    signals,
    ...(deltaMs != null ? { deltaMs } : {}),
    line: beaconLine || processingLine,
  };
}
