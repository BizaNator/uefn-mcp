import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { schemaSha256 } from '../src/epic-native-tools.js';
import { startBlenderRelay, stopBlenderRelay, blenderRelayStatus, blenderCatalog, blenderInstallCandidates, findBlender, runProcess, BLENDER_TOOLSET } from '../src/blender-hosted-relay.js';

const done = async () => { for (let n = 0; n < 200 && blenderRelayStatus().state === 'running'; n++) await new Promise(r => setTimeout(r, 2)); return blenderRelayStatus(); };
const schemaOf = (tool, scripts) => blenderCatalog(scripts).find(t => t.tool === tool).inputSchema;

/** One queued command, then the connector is told to stop. */
function harness(commands, { env = {}, onRun } = {}) {
  const work = mkdtempSync(join(tmpdir(), 'blender-relay-'));
  const completed = [], runs = [], registered = [];
  const queue = [...commands];
  const hosted = { call: async (name, args) => {
    if (name === 'editor_relay_register') { registered.push(args); return { catalog_sha256: 'hash' }; }
    if (name === 'editor_relay_poll') { const next = queue.shift(); if (!next) { stopBlenderRelay(); return {}; } return { command: { dispatch_token: 'd', catalog_sha256: 'hash', toolset: BLENDER_TOOLSET, ...next } }; }
    if (name === 'editor_relay_complete') completed.push(args);
    return {};
  } };
  const deps = { hosted, env: { UEFN_BLENDER_WORK_DIR: work, ...env }, findBlender: () => '/opt/blender/blender', pause: async () => {},
    runProcess: async (command, argv, options) => {
      if (argv[0] === '--version') return { exit: 0, tail: 'Blender 4.5.1\n' };
      runs.push({ command, argv, options });
      return onRun ? onRun(argv, options) : { exit: 0, tail: 'ok' };
    } };
  return { work, completed, runs, registered, deps };
}

test('catalog is fixed and has no arbitrary-code tool', () => {
  const tools = blenderCatalog().map(t => t.tool);
  assert.deepEqual(tools, ['blender_info', 'export_static_fbx', 'export_character', 'inspect_fbx', 'inspect_character', 'check_logo_uv', 'export_parts', 'verify_exports', 'audit_fbx_names', 'render_preview']);
  assert.deepEqual(blenderCatalog(['bake.py']).at(-1).inputSchema.properties.script.enum, ['bake.py']);
});

test('export job runs one isolated background Blender and reports files', async () => {
  const h = harness([], { onRun: (argv) => { const out = argv[argv.indexOf('--out') + 1]; writeFileSync(join(out, 'SM_Crate.fbx'), 'fbx'); writeFileSync(join(out, 'export_report.json'), '{"errors":0}'); return { exit: 0, tail: `Saved ${join(out, 'SM_Crate.fbx')}` }; } });
  writeFileSync(join(h.work, 'crate.blend'), 'b');
  const schema = schemaOf('export_static_fbx');
  const queue = [{ call_id: 'job1', tool: 'export_static_fbx', arguments: { blend: 'crate.blend', strict: true }, schema_sha256: schemaSha256(schema) }];
  const poll = h.deps.hosted.call;
  h.deps.hosted.call = async (name, args) => name === 'editor_relay_poll' && queue.length ? { command: { dispatch_token: 'd', catalog_sha256: 'hash', toolset: BLENDER_TOOLSET, ...queue.shift() } } : poll(name, args);
  const started = await startBlenderRelay({ project_id: 'city' }, h.deps);
  assert.equal(started.tools, 10); assert.equal(started.session_nonce, undefined); assert.match(started.machine_id, /:blender$/);
  assert.equal((await done()).state, 'stopped');
  assert.equal(h.runs.length, 1);
  const { argv, options } = h.runs[0];
  assert.deepEqual(argv.slice(0, 3), ['-b', '--factory-startup', '--disable-autoexec']);
  assert.ok(argv[3].endsWith('crate.blend')); assert.ok(argv.includes('--strict'));
  assert.ok(argv[argv.indexOf('--python') + 1].endsWith('export_uefn_fbx.py'));
  assert.ok(options.env.BLENDER_USER_RESOURCES.includes('job1'));
  assert.equal(h.completed[0].status, 'completed');
  assert.deepEqual(h.completed[0].result.outputs.map(o => o.name), ['SM_Crate.fbx', 'export_report.json']);
  assert.deepEqual(h.completed[0].result.report, { errors: 0 });
  assert.equal(h.completed[0].result.job_folder, 'jobs/job1'); assert.equal(h.completed[0].result.output_folder, 'jobs/job1/out');
  assert.equal(JSON.stringify(h.completed[0].result).includes(h.work), false);
  assert.equal(h.registered[0].catalog.every(t => t.toolset === BLENDER_TOOLSET), true);
});

test('input outside the allowed roots is refused before any process, and the connector stays up', async () => {
  const outside = mkdtempSync(join(tmpdir(), 'outside-'));
  writeFileSync(join(outside, 'secret.blend'), 'x');
  const schema = schemaOf('export_static_fbx'), sha = schemaSha256(schema);
  const h = harness([
    { call_id: 'a', tool: 'export_static_fbx', arguments: { blend: join(outside, 'secret.blend') }, schema_sha256: sha },
    { call_id: 'b', tool: 'export_static_fbx', arguments: { blend: 'link.blend' }, schema_sha256: sha },
    { call_id: 'c', tool: 'export_static_fbx', arguments: { blend: 'x.blend', evil: 1 }, schema_sha256: sha },
    { call_id: 'e', tool: 'export_static_fbx', arguments: { blend: join(outside, 'no-such-file.blend') }, schema_sha256: sha },
    { call_id: 'f', tool: 'export_static_fbx', arguments: { blend: 'missing.blend' }, schema_sha256: sha },
    { call_id: 'd', tool: 'blender_info', arguments: {}, schema_sha256: schemaSha256(schemaOf('blender_info')) },
  ]);
  symlinkSync(join(outside, 'secret.blend'), join(h.work, 'link.blend'));
  await startBlenderRelay({ project_id: 'city' }, h.deps);
  assert.equal((await done()).state, 'stopped');
  assert.equal(h.runs.length, 0);
  assert.deepEqual(h.completed.map(c => c.status), ['error', 'error', 'error', 'error', 'error', 'completed']);
  assert.equal(h.completed[0].result.error, 'input_outside_allowed_roots');
  assert.equal(h.completed[1].result.error, 'input_outside_allowed_roots');
  // A missing file outside the roots gets the same answer as an existing one: no probing.
  assert.equal(h.completed[3].result.error, 'input_outside_allowed_roots');
  assert.equal(h.completed[4].result.error, 'input_not_found');
  assert.equal(h.completed[5].result.blender_version, '4.5.1');
});

test('failed or timed out job is an error, never retried', async () => {
  const schema = schemaOf('inspect_fbx');
  const h = harness([{ call_id: 'f', tool: 'inspect_fbx', arguments: { files: ['a.fbx'] }, schema_sha256: schemaSha256(schema) }], { onRun: () => ({ exit: 17, tail: 'Traceback' }) });
  writeFileSync(join(h.work, 'a.fbx'), 'x');
  await startBlenderRelay({ project_id: 'city' }, h.deps);
  await done();
  assert.equal(h.runs.length, 1); assert.equal(h.completed[0].status, 'error'); assert.equal(h.completed[0].result.exit, 17);
});

test('schema or catalog drift stops the connector without running', async () => {
  const h = harness([{ call_id: 'g', tool: 'inspect_fbx', arguments: { files: ['a.fbx'] }, schema_sha256: 'stale' }]);
  await startBlenderRelay({ project_id: 'city' }, h.deps);
  assert.equal((await done()).state, 'stopped'); assert.equal(h.runs.length, 0); assert.equal(h.completed[0].status, 'error');
});

test('owner scripts are opt-in by folder and chosen by name only', async () => {
  const scripts = mkdtempSync(join(tmpdir(), 'owner-'));
  writeFileSync(join(scripts, 'bake.py'), 'pass'); writeFileSync(join(scripts, 'notes.txt'), '');
  const schema = schemaOf('run_owner_script', ['bake.py']), sha = schemaSha256(schema);
  const h = harness([
    { call_id: 'o1', tool: 'run_owner_script', arguments: { script: '../evil.py' }, schema_sha256: sha },
    { call_id: 'o2', tool: 'run_owner_script', arguments: { script: 'bake.py', args: ['--out', '{out}', '{in:in/mesh.fbx}'] }, schema_sha256: sha },
  ], { env: { UEFN_BLENDER_SCRIPT_DIR: scripts } });
  mkdirSync(join(h.work, 'in')); writeFileSync(join(h.work, 'in', 'mesh.fbx'), 'x');
  const started = await startBlenderRelay({ project_id: 'city' }, h.deps);
  assert.equal(started.owner_scripts, 1);
  await done();
  assert.equal(h.runs.length, 1);
  const after = h.runs[0].argv.slice(h.runs[0].argv.indexOf('--') + 1);
  assert.ok(after[1].endsWith(join('o2', 'out'))); assert.ok(after[2].endsWith(join('in', 'mesh.fbx')));
  assert.deepEqual(h.completed.map(c => c.status), ['error', 'completed']);
});

test('runProcess uses no shell, keeps a bounded tail and enforces the deadline', async () => {
  const ok = await runProcess(process.execPath, ['-e', 'console.log("x".repeat(9000)); console.log("$(echo no)")'], { timeoutMs: 10000 });
  assert.equal(ok.exit, 0); assert.ok(ok.tail.length <= 4000); assert.ok(ok.tail.includes('$(echo no)'));
  const slow = await runProcess(process.execPath, ['-e', 'setTimeout(()=>{}, 60000)'], { timeoutMs: 200 });
  assert.equal(slow.timed_out, true);
  assert.equal((await runProcess('/nonexistent/blender', [], { timeoutMs: 1000 })).exit, null);
});

test('Windows: Blender is found in its install folder when it is not on PATH, newest first', () => {
  const list = dir => dir === 'C:\\Program Files\\Blender Foundation' ? ['Blender 4.5', 'Blender 5.1', 'Blender 5.10', 'notes.txt'] : [];
  const found = blenderInstallCandidates({ ProgramFiles: 'C:\\Program Files', 'ProgramFiles(x86)': 'C:\\Program Files (x86)' }, 'win32', list);
  assert.deepEqual(found.slice(0, 3), ['5.10', '5.1', '4.5'].map(v => `C:\\Program Files\\Blender Foundation\\Blender ${v}\\blender.exe`));
  assert.equal(found.at(-1), 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\Blender\\blender.exe');
  assert.throws(() => findBlender('C:\\tools\\blender.cmd', {}, 'win32'), /blender_must_be_exe/);
});

test('Linux and macOS: Blender is found in package, snap, tarball and flatpak locations when PATH is short', () => {
  const list = dir => ({ '/opt': ['blender-4.5.3-linux-x64', 'blender-5.1.2-linux-x64', 'other'], '/home/artist': ['blender-5.3.0-linux-x64', 'Documents'] })[dir] || [];
  const found = blenderInstallCandidates({ HOME: '/home/artist' }, 'linux', list);
  assert.deepEqual(found.slice(0, 3), ['/usr/local/bin/blender', '/usr/bin/blender', '/snap/bin/blender']);
  assert.ok(found.indexOf('/opt/blender-5.1.2-linux-x64/blender') < found.indexOf('/opt/blender-4.5.3-linux-x64/blender'));
  assert.ok(found.includes('/home/artist/blender-5.3.0-linux-x64/blender'));
  assert.equal(found.some(path => path.includes('other') || path.includes('Documents')), false);
  assert.equal(found.at(-1), '/home/artist/.local/share/flatpak/exports/bin/org.blender.Blender');
  assert.ok(found.every(path => !path.includes('\\')));
  assert.ok(blenderInstallCandidates({ HOME: '/Users/a' }, 'darwin').includes('/Users/a/Applications/Blender.app/Contents/MacOS/Blender'));
});

// Real Blender, run only where UEFN_TEST_BLENDER=1 (the Windows workflow installs it).
test('real Blender: found without PATH help, exports a cube and inspects the FBX', { skip: process.env.UEFN_TEST_BLENDER !== '1' }, async () => {
  const work = mkdtempSync(join(tmpdir(), 'blender-real-'));
  const blender = findBlender(undefined, process.env);
  const made = await runProcess(blender, ['-b', '--factory-startup', '--python-expr',
    `import bpy; o=bpy.data.objects['Cube']; o.name='SM_Cube'; o.data.name='SM_Cube'; bpy.ops.wm.save_as_mainfile(filepath=r'${join(work, 'cube.blend')}')`], { timeoutMs: 180000 });
  assert.equal(made.exit, 0, made.tail);
  const completed = [];
  const queue = [
    { call_id: 'info', tool: 'blender_info', arguments: {} },
    { call_id: 'export', tool: 'export_static_fbx', arguments: { blend: 'cube.blend', auto_ucx: true } },
    { call_id: 'inspect', tool: 'inspect_fbx', arguments: { files: ['jobs/export/out/SM_Cube.fbx'] } },
    { call_id: 'outside', tool: 'inspect_fbx', arguments: { files: [join(tmpdir(), 'nope', 'x.fbx')] } },
    { call_id: 'parts', tool: 'export_parts', arguments: { blend: 'cube.blend', parts: [{ name: 'SM_Cube', slots: ['Paint'] }] } },
    { call_id: 'verify', tool: 'verify_exports', arguments: { exports: 'jobs/parts/out/EXPORTS.json' } },
    { call_id: 'names', tool: 'audit_fbx_names', arguments: { files: ['jobs/parts/out/fbx/SM_Cube.fbx'] } },
  ].map(c => ({ ...c, schema_sha256: schemaSha256(schemaOf(c.tool)) }));
  const hosted = { call: async (name, args) => {
    if (name === 'editor_relay_register') return { catalog_sha256: 'hash' };
    if (name === 'editor_relay_poll') { const next = queue.shift(); if (!next) { stopBlenderRelay(); return {}; } return { command: { dispatch_token: 'd', catalog_sha256: 'hash', toolset: BLENDER_TOOLSET, ...next } }; }
    if (name === 'editor_relay_complete') completed.push(args);
    return {};
  } };
  const started = await startBlenderRelay({ project_id: 'p' }, { hosted, env: { ...process.env, UEFN_BLENDER_WORK_DIR: work }, pause: async () => {} });
  assert.match(started.blender_version, /^\d+\.\d+/);
  for (let n = 0; n < 3000 && blenderRelayStatus().state === 'running'; n++) await new Promise(r => setTimeout(r, 100));
  const by = Object.fromEntries(completed.map(c => [c.call_id, c]));
  assert.equal(by.info.status, 'completed');
  assert.equal(by.export.status, 'completed', JSON.stringify(by.export.result).slice(0, 3000));
  assert.ok(by.export.result.outputs.some(o => o.name === 'SM_Cube.fbx' && o.bytes > 1000));
  assert.equal(by.inspect.status, 'completed', JSON.stringify(by.inspect.result).slice(0, 3000));
  assert.match(JSON.stringify(by.outside.result), /input_outside_allowed_roots/);
  for (const id of ['parts', 'verify', 'names']) assert.equal(by[id].status, 'completed', `${id}: ${JSON.stringify(by[id].result).slice(0, 3000)}`);
  assert.equal(by.parts.result.report.rows[0].triangles, 12);
  assert.equal(by.verify.result.report.pass, true);
  assert.equal(by.names.result.report.pass, true);
  // Nothing a hosted caller reads may name this machine's folders, in any Windows spelling.
  const all = JSON.stringify(completed).toLowerCase();
  for (const form of [work, work.split('\\').join('/'), work.split('\\').join('\\\\')]) assert.equal(all.includes(form.toLowerCase()), false, form);
});

test('export_parts writes the parts list into the job and passes it to the bundled script', async () => {
  const h = harness([]);
  writeFileSync(join(h.work, 'kit.blend'), 'b');
  const args = { blend: 'kit.blend', parts: [{ name: 'SM_Wall_A', slots: ['Paint'] }, { name: 'SM_Wall_B', slots: ['Paint', 'Trim'], ucx_objects: ['UCX_SM_Wall_B_00'] }] };
  const queue = [{ call_id: 'parts1', tool: 'export_parts', arguments: args, schema_sha256: schemaSha256(schemaOf('export_parts')) },
    { call_id: 'verify1', tool: 'verify_exports', arguments: { exports: 'jobs/parts1/out/EXPORTS.json', uv_channels: 2, onehot_mask: true }, schema_sha256: schemaSha256(schemaOf('verify_exports')) }];
  const poll = h.deps.hosted.call;
  h.deps.hosted.call = async (n, a) => n === 'editor_relay_poll' && queue.length ? { command: { dispatch_token: 'd', catalog_sha256: 'hash', toolset: BLENDER_TOOLSET, ...queue.shift() } } : poll(n, a);
  h.deps.runProcess = async (command, argv) => {
    if (argv[0] === '--version') return { exit: 0, tail: 'Blender 5.1.2' };
    h.runs.push({ argv });
    if (argv.includes('--parts')) { const out = argv[argv.indexOf('--out') + 1]; writeFileSync(join(out, 'EXPORTS.json'), '{"rows":[],"pass":true}'); }
    return { exit: 0, tail: 'ok' };
  };
  await startBlenderRelay({ project_id: 'p' }, h.deps);
  await done();
  const partsFile = h.runs[0].argv[h.runs[0].argv.indexOf('--parts') + 1];
  assert.deepEqual(JSON.parse(readFileSync(partsFile, 'utf8')), { parts: args.parts });
  assert.ok(h.runs[0].argv[h.runs[0].argv.indexOf('--python') + 1].endsWith('export_parts.py'));
  const verify = h.runs[1].argv;
  assert.ok(verify.includes('--onehot-mask')); assert.equal(verify[verify.indexOf('--uv-channels') + 1], '2');
  assert.deepEqual(h.completed.map(c => c.status), ['completed', 'completed']);
  assert.deepEqual(h.completed[0].result.report, { rows: [], pass: true });
});
