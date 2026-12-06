// Isolated lookup for a hosted generate_voice clip id.
// The hosted tool may not be deployed yet. Callers can still pass an https
// URL or a workspace wav. This function is the only clip_id path.

import { callHostedMcp } from './hosted-mcp-client.js';

export const VOICE_CLIP_TOOL = 'get_voice_clip';
export const CLIP_ID_RE = /^vc_[A-Za-z0-9_-]{6,80}$/;

export function redactSecrets(text) {
  return String(text ?? '')
    .replace(/uefn_sk_[A-Za-z0-9_-]+/g, '[REDACTED]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]');
}

export function extractVoiceClipUrl(payload) {
  const seen = new Set();
  const visit = (value) => {
    if (!value || typeof value !== 'object' || seen.has(value)) return null;
    seen.add(value);
    if (typeof value.url === 'string' && value.url.trim()) return value.url.trim();
    if (value.clip) {
      const nested = visit(value.clip);
      if (nested) return nested;
    }
    if (value.structuredContent) {
      const nested = visit(value.structuredContent);
      if (nested) return nested;
    }
    if (value.result) {
      const nested = visit(value.result);
      if (nested) return nested;
    }
    if (Array.isArray(value.content)) {
      for (const block of value.content) {
        if (!block || block.type !== 'text' || typeof block.text !== 'string') continue;
        const text = block.text.trim();
        if (!text.startsWith('{')) continue;
        try {
          const nested = visit(JSON.parse(text));
          if (nested) return nested;
        } catch {
          // The text block was not a JSON clip.
        }
      }
    }
    return null;
  };
  return visit(payload);
}

export async function resolveVoiceClipUrl(clipId, deps = {}) {
  const id = String(clipId ?? '').trim();
  if (!CLIP_ID_RE.test(id)) {
    return { ok: false, code: 'invalid_clip_id', error: 'clip_id must look like vc_ followed by the hosted id.' };
  }
  const callHosted = deps.callHosted || callHostedMcp;
  let result;
  try {
    result = await callHosted(VOICE_CLIP_TOOL, { clip_id: id });
  } catch (err) {
    return { ok: false, code: 'voice_clip_unavailable', error: redactSecrets(err?.message || 'get_voice_clip failed') };
  }
  if (!result || result.ok === false) {
    const detail = redactSecrets(result?.error || '').trim();
    return {
      ok: false,
      code: 'voice_clip_unavailable',
      error: detail
        ? `Hosted get_voice_clip did not return a clip URL. ${detail}`
        : 'Hosted get_voice_clip did not return a clip URL. Pass the https URL from generate_voice, or a wav inside the workspace.',
    };
  }
  const url = extractVoiceClipUrl(result.result !== undefined ? result.result : result);
  if (!url) {
    return { ok: false, code: 'voice_clip_unavailable', error: 'Hosted get_voice_clip returned no url.' };
  }
  return { ok: true, url, clip_id: id };
}
