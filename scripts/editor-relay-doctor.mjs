// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
import { pathToFileURL } from 'node:url';
import { EpicMcpClient } from '../src/epic-mcp-client.js';
import { checkEditorRuntimeProof } from '../src/editor-execution-guard.js';

/** Read the editor's initialize metadata and run the local proof without registering a relay. */
export async function diagnoseEditorRelay({
  platform = process.platform,
  makeClient = () => new EpicMcpClient({ timeoutMs: 10_000 }),
  checkProof = checkEditorRuntimeProof,
} = {}) {
  if (platform !== 'win32') return { status: 'unsupported_platform' };
  let client;
  try { client = makeClient(); }
  catch { return { status: 'invalid_loopback_endpoint' }; }
  try { await client.connect(); }
  catch { return { status: 'editor_initialize_failed' }; }
  return checkProof(client);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // Never relay a native exception or an editor response to the console.
  const result = await diagnoseEditorRelay().catch(() => ({ status: 'probe_unavailable' }));
  console.log(JSON.stringify(result));
  process.exitCode = result.status === 'verified' ? 0 : 1;
}
