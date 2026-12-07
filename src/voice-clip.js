// clip_id from hosted generate_voice. The URL is deterministic:
// https://shots.uefnmcp.com/voice/<clip_id>.wav
// Callers can still pass an https URL on the allowed hosts, or a workspace wav.
// Hosted ids are vc_ plus 26 RFC 4648 base32 characters: A-Z and 2-7.

export const CLIP_ID_RE = /^vc_[A-Z2-7]{26}$/;
export const VOICE_CLIP_URL_PREFIX = 'https://shots.uefnmcp.com/voice/';

export function redactSecrets(text) {
  return String(text ?? '')
    .replace(/uefn_sk_[A-Za-z0-9_-]+/g, '[REDACTED]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]');
}

export function voiceClipUrl(clipId) {
  const id = String(clipId ?? '').trim();
  if (!CLIP_ID_RE.test(id)) {
    return {
      ok: false,
      code: 'invalid_clip_id',
      error: 'clip_id must be vc_ followed by 26 characters from A-Z and 2-7.',
    };
  }
  return { ok: true, clip_id: id, url: `${VOICE_CLIP_URL_PREFIX}${id}.wav` };
}
