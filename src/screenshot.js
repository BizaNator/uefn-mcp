// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Capture the live UEFN editor viewport as a PNG so an agent can SEE the level
// it's building. UEFN/UE renders high-res screenshots via
// unreal.AutomationLibrary.take_high_res_screenshot (async — written a frame or
// two later), so we trigger it through the editor relay, poll for the file to
// finish writing, then read it back as base64. uefn-mcp runs on the editor host,
// so the path is local (no scp needed at runtime).

import { randomUUID } from 'crypto';
import { readFile, stat } from 'fs/promises';
import { existsSync } from 'fs';
import { runEditorPython } from './editor-python-client.js';
import { CONFIG } from './config.js';

// Forward slashes work for both UE python paths and Node fs on Windows.
const SHOTS_DIR = CONFIG.shotsDir;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Trigger a viewport screenshot and return it.
 * Resolves to { path, width, height, bytes, base64 }.
 */
export async function takeScreenshot({ width = 1280, height = 720, timeoutMs = 20_000 } = {}) {
  const id = 'shot-' + randomUUID().slice(0, 8);
  const target = `${SHOTS_DIR}/${id}.png`;
  const code = [
    'import unreal, os',
    `os.makedirs(r"${SHOTS_DIR}", exist_ok=True)`,
    `unreal.AutomationLibrary.take_high_res_screenshot(${Math.round(width)}, ${Math.round(height)}, r"${target}")`,
    'RESULT = "requested"',
  ].join('\n');

  const res = await runEditorPython(code, { timeoutMs: 15_000 });
  if (res && res.ok === false) {
    throw new Error(`editor screenshot call failed: ${res.error || 'unknown'}`);
  }

  // The render is async — poll until the file exists and its size is stable.
  const deadline = Date.now() + timeoutMs;
  let lastSize = -1;
  let stable = 0;
  while (Date.now() < deadline) {
    if (existsSync(target)) {
      const sz = (await stat(target)).size;
      if (sz > 0 && sz === lastSize) {
        if (++stable >= 2) break;
      } else {
        stable = 0;
        lastSize = sz;
      }
    }
    await sleep(400);
  }
  if (!existsSync(target)) {
    throw new Error(`screenshot not produced at ${target} within ${timeoutMs}ms (editor busy or path blocked?)`);
  }
  const buf = await readFile(target);
  return { path: target, width, height, bytes: buf.length, base64: buf.toString('base64') };
}
