// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.

import { execFile } from 'node:child_process';
import { win32 } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { decodePowerShellOutput, windowsPowerShellEnv } from './epic-update-state.js';

const windowsPath = value => typeof value === 'string' && value.length <= 480
  && /^[A-Za-z]:[\\/][^\u0000-\u001f]*$/.test(value) ? win32.normalize(value) : undefined;
const probeFile = fileURLToPath(new URL('../client/machine-health-volumes.ps1', import.meta.url));
const standalone = fileURLToPath(new URL('../scripts/presence.mjs', import.meta.url));

/** The shipped Desktop executable or the installed stand-alone client's entrypoint. */
export function appExecutable(env, standalonePath = standalone) {
  return windowsPath(env.UEFN_MACHINE_TRAY === 'app' ? env.UEFN_DESKTOP_APP_EXE : standalonePath);
}

export function epicDataDirectory(env) {
  const root = windowsPath(env.ProgramData || 'C:\\ProgramData');
  return root ? win32.join(root, 'Epic', 'EpicGamesLauncher', 'Data') : undefined;
}

/** Collect local sizes without disclosing mount paths or identifiers to JavaScript. */
export async function readMachineVolumes({ env, activeProject, run = promisify(execFile), standalonePath, projectHome }) {
  const system = windowsPath(env.SystemRoot || 'C:\\Windows');
  if (!system) return {};
  const powershell = win32.join(system, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const data = {
    app: appExecutable(env, standalonePath), system, project: windowsPath(env.UEFN_PROJECT_PATH),
    activeProject: windowsPath(activeProject), projectHome: windowsPath(projectHome), epic: epicDataDirectory(env),
    logs: windowsPath(env.UEFN_LOG_DIR) || (windowsPath(env.LOCALAPPDATA)
      ? win32.join(env.LOCALAPPDATA, 'UnrealEditorFortnite', 'Saved', 'Logs') : undefined),
  };
  try {
    const { stdout } = await run(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', probeFile], {
      env: windowsPowerShellEnv(env, { UEFN_HEALTH_VOLUME_INPUT: JSON.stringify(data) }),
      timeout: 20_000, maxBuffer: 8 * 1024, windowsHide: true, shell: false, encoding: 'buffer',
    });
    const { app, system: os, projects, truncated, epicLocal } = JSON.parse(decodePowerShellOutput(stdout));
    const tightest = Array.isArray(projects) ? projects[0] : undefined;
    return {
      // Legacy consumers get a generic disk reading from the actual Windows volume.
      disk_free_gb: os?.free_gb, disk_total_gb: os?.total_gb,
      app_disk_free_gb: app?.free_gb, app_disk_total_gb: app?.total_gb,
      project_disk_free_gb: tightest?.free_gb, project_disk_total_gb: tightest?.total_gb,
      project_volumes: projects, project_volumes_truncated: truncated === true ? 1 : undefined,
      epicLocal: epicLocal === true,
    };
  } catch {
    return {};
  }
}
