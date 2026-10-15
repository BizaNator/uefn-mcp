// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Shared Release-XX.YY-CL-N parsing for the digest manifest worker and the
// on-machine client. No Node built-ins — the Worker bundle imports this file.

export const PLATFORM_FILES = Object.freeze([
  'Fortnite.digest.verse',
  'Verse.digest.verse',
  'UnrealEngine.digest.verse',
]);

export const VERSION_RE = /^Release-\d+\.\d+-CL-\d+$/;
export const SHA256_RE = /^[a-f0-9]{64}$/;

/** Worker secret. HYDRA sends it as Authorization: Bearer. Name only — never the value. */
export const PUBLISH_TOKEN_SECRET = 'DIGEST_PUBLISH_TOKEN';

export function releaseFromLabel(label) {
  const m = String(label || '').match(/Release-\d+\.\d+-CL-\d+/);
  return m ? m[0] : null;
}

export function parseRelease(version) {
  const m = String(version || '').match(/^Release-(\d+)\.(\d+)-CL-(\d+)$/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** -1 when a < b, 0 when equal, 1 when a > b. Minor is numeric (42.0 == 42.00). */
export function compareRelease(a, b) {
  const pa = parseRelease(a);
  const pb = parseRelease(b);
  if (!pa || !pb) {
    throw new Error(`not a release version: ${!pa ? a : b}`);
  }
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

export function isPlatformFile(name) {
  return PLATFORM_FILES.includes(name);
}
