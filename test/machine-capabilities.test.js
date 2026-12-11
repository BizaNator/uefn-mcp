import test from 'node:test';
import assert from 'node:assert/strict';
import { win32 } from 'node:path';
import { createMachineCapabilityReport, detectMachineCapabilities, MACHINE_CAPABILITIES } from '../src/machine-capabilities.js';

const env = { ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramData: 'C:\\ProgramData',
  LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', PATH: 'C:\\tools' };

function fakeFs(files, dirs = {}) {
  const set = new Set(files.map(f => f.toLowerCase()));
  return {
    exists: p => set.has(p.toLowerCase()) || Object.keys(dirs).some(d => d.toLowerCase() === p.toLowerCase()),
    list: p => { const hit = Object.keys(dirs).find(d => d.toLowerCase() === p.toLowerCase()); if (!hit) throw new Error('ENOENT'); return dirs[hit]; },
    read: () => { throw new Error('ENOENT'); },
  };
}

test('a Fortnite + Lore + Perforce PC reports those words and nothing else', () => {
  const fn = 'C:\\Program Files\\Epic Games\\Fortnite\\FortniteGame\\Binaries\\Win64';
  const fsx = fakeFs([win32.join(fn, 'UnrealEditorFortnite-Win64-Shipping.exe'), win32.join(fn, 'lore.exe'), 'C:\\tools\\p4.exe']);
  assert.deepEqual(detectMachineCapabilities({ env, platform: 'win32', fsx }), ['uefn', 'p4', 'lore']);
});

test('Store app aliases, versioned Unreal and Blender folders, and the virtual gamepad driver are found', () => {
  const fsx = fakeFs([
    'C:\\Program Files\\Epic Games\\UE_5.6\\Engine\\Binaries\\Win64\\UnrealEditor.exe',
    'C:\\Program Files\\Blender Foundation\\Blender 4.2\\blender.exe',
    'C:\\Windows\\System32\\drivers\\ViGEmBus.sys',
  ], {
    'C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps': ['XboxPcAppCE.exe'],
    'C:\\Program Files\\Epic Games': ['UE_5.6'],
    'C:\\Program Files\\Blender Foundation': ['Blender 4.2'],
  });
  assert.deepEqual(detectMachineCapabilities({ env, platform: 'win32', fsx }), ['unreal_editor', 'blender', 'xbox_app', 'gamepad']);
});

test('only fixed words leave the PC, and other platforms report nothing', () => {
  assert.ok(MACHINE_CAPABILITIES.every(word => /^[a-z0-9_]+$/.test(word)));
  assert.deepEqual(detectMachineCapabilities({ env, platform: 'linux' }), []);
});


test('folders and UNC targets alone are not evidence and probing stays bounded', () => {
  const consulted = [];
  const probes = {
    exists(path) {
      consulted.push(path);
      return /recorder$|ViGEm Bus Driver$|private-share/i.test(path);
    },
    list: () => Array.from({length:250}, (_, i) => `Blender ${i}`),
    read: () => JSON.stringify({ InstallationList: [{ AppName: 'Fortnite', InstallLocation: '\\\\host\\private-share' }] }),
  };
  const paths = { ...env, PATH: ['\\\\server\\private-share', 'relative-folder', ...Array.from({length:500}, (_, i) => `C:\\bin-${i}`)].join(';') };
  assert.deepEqual(detectMachineCapabilities({ env: paths, platform: 'win32', fsx: probes }), []);
  assert.ok(consulted.length < 500);
  assert.ok(consulted.every(path => /^[A-Z]:\\/.test(path) && !/private-share|bin-100|Blender 200/.test(path)));
});


test('a withdrawal never probes, successful empty inventory is sent, and a failed scan stays unknown', () => {
  const config = { UEFN_MACHINE_CAPABILITIES: '0' };
  let time = 0;
  let probes = 0;
  const report = createMachineCapabilityReport({
    env: config, now:()=>time, detect:()=>{
      probes++;
      if (probes === 3) throw Error('probe unavailable');
      return probes === 1 ? ['obs'] : [];
    },
  });
  assert.deepEqual(report(), []);
  assert.equal(probes, 0);
  delete config.UEFN_MACHINE_CAPABILITIES;
  assert.deepEqual(report(), ['obs']);
  assert.deepEqual(report(), ['obs']);
  assert.equal(probes, 1);
  time += 60*60_000;
  assert.deepEqual(report(), []);
  time += 60*60_000;
  assert.equal(report(), undefined);
  assert.equal(report(), undefined);
  assert.equal(probes, 3);
});
