// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.

// Exact public labels only. Hosted, bridge and OS errors can contain IDs,
// local paths, response text and credentials even in their code fields.
const transportLabels = [
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'AbortError', 'TimeoutError', 'fetch failed',
  'transport_failed', 'unknown',
];
const captureLabels = new Set([
  ...transportLabels, 'scoped_capture_required', 'scoped_capture_unavailable',
  'bridge_timeout', 'bridge_unreachable', 'bridge_response_incomplete', 'bridge_response_too_large',
  'timed_editor_cancelled', 'timed_editor_desktop_unavailable', 'invalid_timed_editor',
  'unverified_timed_editor', 'unverified_window_capture', 'invalid_capture_image',
  'window_missing', 'window_capture_blank', 'window_identity_changed', 'capture_output_too_large', 'still_too_large',
  'native_editor_identity_changed', 'live_editor_project_identity_required',
  'live_editor_project_ambiguous', 'selected_project_does_not_match_live_editor',
]);
const relayLabels = new Set([
  ...transportLabels, 'editor_relay_session_replaced', 'complete_live_editor_catalog_required',
  'live_editor_catalog_truncated', 'complete_live_editor_schemas_required',
  'native_tool_input_schema_required', 'invalid_editor_relay_catalog',
  'editor_instance_changed_during_registration', 'native_editor_identity_changed',
  'live_editor_project_identity_required', 'live_editor_project_ambiguous',
  'live_editor_project_resolution_failed', 'selected_project_does_not_match_live_editor',
]);

function label(error, allowed) {
  for (const value of [error?.code, error?.cause?.code, error?.name, error?.message, error]) {
    if (allowed.has(value)) return value === 'fetch failed' ? 'transport_failed' : value;
  }
  return 'unknown';
}

export const captureDiagnostic = error => label(error, captureLabels);
export const relayDiagnostic = error => label(error, relayLabels);
