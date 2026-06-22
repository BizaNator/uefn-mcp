// Copyright BrainDead Guild.
//
// Run Python INSIDE the live UEFN editor via the file-drop relay (uefn_pyrelay.py,
// armed in the editor's Python console). UEFN doesn't expose UE's Python Remote
// Execution, so we bridge through a watched folder: write a .py command file, the
// in-editor relay runs it on the game thread (full `unreal` API) and writes back
// a JSON result. No sockets, no multicast, no firewall — local file I/O on HYDRA.

import { randomUUID } from 'crypto';
import { writeFile, rename, readFile, unlink } from 'fs/promises';
import { existsSync } from 'fs';
import path from 'path';

const DEFAULT_RELAY_DIR = process.env.UEFN_RELAY_DIR || 'A:/BrainDeadPipeline/rexec';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Send Python to the live editor and await its result.
 * Set `RESULT = <value>` in your code to return a value.
 * Resolves to { id, ok, stdout, result, error }.
 */
export async function runEditorPython(code, { timeoutMs = 30_000, relayDir = DEFAULT_RELAY_DIR } = {}) {
  const id = 'mcp-' + randomUUID().slice(0, 8);
  const stage = path.join(relayDir, id + '.stage.py');     // write outside the watched dir
  const dest = path.join(relayDir, 'in', id + '.py');       // atomic move into the watched dir
  const outFile = path.join(relayDir, 'out', id + '.json');

  await writeFile(stage, code, 'utf8');
  await rename(stage, dest);

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(outFile)) {
      const raw = await readFile(outFile, 'utf8');
      try { await unlink(outFile); } catch { /* best effort */ }
      return JSON.parse(raw);
    }
    await sleep(150);
  }
  throw new Error(
    `Editor Python relay timed out after ${timeoutMs}ms. Is the relay armed in the UEFN ` +
    `Python console (uefn_pyrelay.py) and the editor running?`
  );
}
