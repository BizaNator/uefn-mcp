#!/usr/bin/env node
// Plugin hook shim: run the installed uefn-mcp upload gate (scripts/upload-gate-hook.mjs) so an
// upload sent through Epic's UEFN MCP is checked against moderation_gate in every project.
// The install is UEFN_MCP_HOME, else the folder of the plugin's index_js setting, else
// %LOCALAPPDATA%/uefn-mcp (install.ps1). Paths may be %VAR%, $VAR, ${VAR}, or $env:VAR, with
// Windows backslashes. No install found, or any error here: nothing is denied (fail open).
import { existsSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

function envGet(env, key) {
  if (!key) return undefined;
  if (env[key] != null && env[key] !== '') return env[key];
  const hit = Object.keys(env).find((name) => name.toLowerCase() === key.toLowerCase());
  return hit ? env[hit] : undefined;
}

/** Expand %VAR%, $env:VAR, ${VAR}, and $VAR. Unknown tokens are left in place. Quotes stripped. */
export function expandEnvPath(s, env = process.env) {
  let t = String(s || '').trim().replace(/^["']|["']$/g, '');
  const get = (k) => envGet(env, k);
  t = t.replace(/%([^%]+)%/g, (m, k) => get(k) ?? m);
  t = t.replace(/\$env:([A-Za-z_][A-Za-z0-9_]*)/g, (m, k) => get(k) ?? m);
  t = t.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (m, k) => get(k) ?? m);
  t = t.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, (m, k) => get(k) ?? m);
  return t;
}

function pathFor(p) {
  return /[\\]/.test(p) || /^[A-Za-z]:[\\/]/.test(p) ? path.win32 : path;
}

export function dirnameOf(p) {
  const impl = pathFor(p);
  return impl.dirname(impl.normalize(p));
}

/** Candidate install roots, in order. Windows index.js values stay Windows paths. */
export function installCandidates(env = process.env) {
  const indexJs = expandEnvPath(env.CLAUDE_PLUGIN_OPTION_INDEX_JS, env);
  const fromIndex = indexJs ? dirnameOf(indexJs) : '';
  const local = env.LOCALAPPDATA ? pathFor(env.LOCALAPPDATA).join(env.LOCALAPPDATA, 'uefn-mcp') : '';
  return [env.UEFN_MCP_HOME, fromIndex, local].filter(Boolean);
}

export function resolveInstall(env = process.env) {
  return installCandidates(env).find((dir) => {
    try { return existsSync(pathFor(dir).join(dir, 'scripts', 'upload-gate-hook.mjs')); } catch { return false; }
  }) || '';
}

async function main() {
  try {
    const home = resolveInstall();
    if (!home) {
      process.stderr.write('[uefn-mcp upload gate] uefn-mcp install not found (set UEFN_MCP_HOME); this call was not checked.\n');
      return;
    }
    const { runHook } = await import(pathToFileURL(pathFor(home).join(home, 'scripts', 'upload-gate-hook.mjs')).href);
    await runHook();
  } catch (err) {
    process.stderr.write(`[uefn-mcp upload gate] ${err?.message || err}; allowing the call.\n`);
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isMain) {
  main().then(() => process.exit(0), () => process.exit(0));
}
