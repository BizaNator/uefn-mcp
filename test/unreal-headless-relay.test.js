import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { schemaSha256 } from '../src/epic-native-tools.js';
import { parsePackageHeader, checkPackageHeader, versionLimits } from '../src/uasset-header.js';
import { startUnrealHeadlessRelay, stopUnrealHeadlessRelay, unrealHeadlessRelayStatus, unrealHeadlessCatalog, checkPackageHeaders, findUnrealInstalls, UNREAL_HEADLESS_TOOLSET } from '../src/unreal-headless-relay.js';
import { scrubText } from '../src/headless-job-relay.js';

const FORTNITE = [0x601D1886, 0xAC644F84, 0xAA16D3DE, 0x0DEAC7D6], MAIN = [0x697DD581, 0xE64F41AB, 0xAA4A51EC, 0xBEB7B628];
/** A package summary as the editor writes it, up to the package flags. */
function pkg({ ue5 = 1018, fortnite = 271, main = 124, name = '/Game/Props/SM_Crate', flags = 0, wide = false } = {}) {
  const i32 = v => { const b = Buffer.alloc(4); b.writeInt32LE(v); return b; };
  const u32 = v => { const b = Buffer.alloc(4); b.writeUInt32LE(v >>> 0); return b; };
  const custom = [[FORTNITE, fortnite], [MAIN, main], [[1, 2, 3, 4], 9]].map(([g, v]) => Buffer.concat([...g.map(u32), i32(v)]));
  const text = wide ? Buffer.concat([i32(-(name.length + 1)), Buffer.from(name + '\0', 'utf16le')]) : Buffer.concat([i32(name.length + 1), Buffer.from(name + '\0', 'latin1')]);
  return Buffer.concat([u32(0x9E2A83C1), i32(ue5 >= 1016 ? -9 : -8), i32(864), i32(522), i32(ue5), i32(0),
    ...(ue5 >= 1016 ? [Buffer.alloc(20, 7), i32(4096)] : []), i32(custom.length), ...custom, ...(ue5 < 1016 ? [i32(4096)] : []), text, u32(flags), Buffer.alloc(64)]);
}

test('header reader handles both summary layouts and both string encodings', () => {
  for (const ue5 of [1012, 1015, 1016, 1018]) for (const wide of [false, true]) {
    const h = parsePackageHeader(pkg({ ue5, wide, flags: 0x800 }));
    assert.equal(h.package_name, '/Game/Props/SM_Crate'); assert.equal(h.private, true); assert.equal(h.object_versions.ue5, ue5);
    assert.deepEqual(h.custom_versions.slice(0, 2).map(v => [v.name, v.version]), [['FortniteMain', 271], ['UE5MainStream', 124]]);
  }
  assert.throws(() => parsePackageHeader(Buffer.from('not a package at all, just text')), /not_an_unreal_package/);
  assert.throws(() => parsePackageHeader(pkg().subarray(0, 40)), /truncated_package/);
});

test('a package saved by a newer engine fails against a reference from the destination', () => {
  const limits = versionLimits(parsePackageHeader(pkg()));
  assert.equal(checkPackageHeader(pkg({ flags: 0x800 }), { limits, requirePrivate: true }).ok, true);
  const newer = checkPackageHeader(pkg({ fortnite: 273, main: 127, flags: 0x800 }), { limits, requirePrivate: true });
  assert.equal(newer.ok, false);
  assert.deepEqual(newer.problems.map(p => [p.code, p.stream, p.version, p.limit]), [['saved_by_newer_engine', 'FortniteMain', 273, 271], ['saved_by_newer_engine', 'UE5MainStream', 127, 124]]);
  assert.deepEqual(checkPackageHeader(pkg(), { limits, requirePrivate: true }).problems.map(p => p.code), ['not_private']);
  assert.deepEqual(checkPackageHeader(pkg({ flags: 0x800 }), { limits: versionLimits(null, { FortniteMain: 270 }) }).problems.map(p => p.stream), ['FortniteMain']);
  assert.deepEqual(checkPackageHeader(pkg({ flags: 0x80000800 })).problems.map(p => p.code), ['cooked_or_filtered_package']);
  assert.deepEqual(checkPackageHeader(pkg({ name: '/Game/A' }), { expectRoot: '/City' }).problems.map(p => p.code), ['unexpected_mount_root']);
  const unreadable = checkPackageHeader(Buffer.alloc(100));
  assert.equal(unreadable.ok, false); assert.equal(unreadable.problems[0].code, 'unreadable');
  assert.equal(checkPackageHeader(pkg({ ue5: 1025 })).warnings[0].code, 'layout_not_verified');
});

test('local check_package_headers reads plain paths', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hdr-'));
  writeFileSync(join(dir, 'ref.uasset'), pkg()); writeFileSync(join(dir, 'new.uasset'), pkg({ fortnite: 273 }));
  const result = await checkPackageHeaders({ files: [join(dir, 'ref.uasset'), join(dir, 'new.uasset')], reference: join(dir, 'ref.uasset') });
  assert.equal(result.ok, false); assert.equal(result.failed, 1); assert.equal(result.files[1].problems[0].stream, 'FortniteMain');
});

const done = async () => { for (let n = 0; n < 300 && unrealHeadlessRelayStatus().state === 'running'; n++) await new Promise(r => setTimeout(r, 2)); return unrealHeadlessRelayStatus(); };
function harness(commands, { scripts, onRun, env = {} } = {}) {
  const work = mkdtempSync(join(tmpdir(), 'ue-relay-'));
  const engine = mkdtempSync(join(tmpdir(), 'ue-engine-'));
  mkdirSync(join(engine, 'Engine', 'Binaries', 'Linux'), { recursive: true }); mkdirSync(join(engine, 'Engine', 'Build'), { recursive: true });
  const cmd = join(engine, 'Engine', 'Binaries', 'Linux', 'UnrealEditor-Cmd'); writeFileSync(cmd, '');
  writeFileSync(join(engine, 'Engine', 'Build', 'Build.version'), JSON.stringify({ MajorVersion: 5, MinorVersion: 8, PatchVersion: 4 }));
  const project = mkdtempSync(join(tmpdir(), 'ue-proj-')); const uproject = join(project, 'Source.uproject'); writeFileSync(uproject, '{}');
  const completed = [], runs = [], queue = [...commands];
  const hosted = { call: async (name, args) => {
    if (name === 'editor_relay_register') return { catalog_sha256: 'hash' };
    if (name === 'editor_relay_poll') { const next = queue.shift(); if (!next) { stopUnrealHeadlessRelay(); return {}; } return { command: { dispatch_token: 'd', catalog_sha256: 'hash', toolset: UNREAL_HEADLESS_TOOLSET, ...next } }; }
    if (name === 'editor_relay_complete') completed.push(args);
    return {};
  } };
  const deps = { hosted, env: { UEFN_UNREAL_WORK_DIR: work, UEFN_UNREAL_CMD: cmd, UEFN_UNREAL_UPROJECT: uproject, ...(scripts ? { UEFN_UNREAL_SCRIPT_DIR: scripts } : {}), ...env }, pause: async () => {},
    runProcess: async (command, argv, options) => { runs.push({ command, argv, options }); return onRun ? onRun(argv, options) : { exit: 0, tail: '' }; } };
  return { work, completed, runs, deps, project };
}
const sha = (tool, scripts) => schemaSha256(unrealHeadlessCatalog(scripts).find(t => t.tool === tool).inputSchema);
const jobOf = options => JSON.parse(readFileSync(options.env.UEFNMCP_JOB_JSON, 'utf8'));

test('migrate_to_staging runs the commandlet, needs the marker, and checks the staged headers', async () => {
  const stage = (argv, options, bytes) => { const job = jobOf(options); mkdirSync(join(job.dest, 'Props'), { recursive: true }); writeFileSync(join(job.dest, 'Props', 'SM_Crate.uasset'), bytes); writeFileSync(join(dirname(dirname(job.dest)), 'MIGRATED.json'), '{}'); };
  let call = 0;
  const h = harness([
    { call_id: 'm1', tool: 'migrate_to_staging', arguments: { packages: ['/Game/Props/SM_Crate'], reference: 'ref.uasset', require_private: true }, schema_sha256: sha('migrate_to_staging') },
    { call_id: 'm2', tool: 'migrate_to_staging', arguments: { packages: ['/Game/Props/SM_Crate'], reference: 'ref.uasset', require_private: true }, schema_sha256: sha('migrate_to_staging') },
    { call_id: 'm3', tool: 'migrate_to_staging', arguments: { packages: ['/Game/Props/SM_Crate'], reference: 'ref.uasset' }, schema_sha256: sha('migrate_to_staging') },
    { call_id: 'm4', tool: 'migrate_to_staging', arguments: { packages: ['../../etc'] }, schema_sha256: sha('migrate_to_staging') },
    { call_id: 'm5', tool: 'migrate_to_staging', arguments: { packages: ['/Game/Props/SM_Crate'], reference: 'ref.uasset', max_versions: { FortniteMain: 999 } }, schema_sha256: sha('migrate_to_staging') },
    { call_id: 'm6', tool: 'migrate_to_staging', arguments: { packages: ['/Game/Props/SM_Crate'] }, schema_sha256: sha('migrate_to_staging') },
  ], { onRun: (argv, options) => {
    call++;
    if (call === 1) { stage(argv, options, pkg({ flags: 0x800 })); return { exit: 139, tail: 'LogPython: UEFNMCP_MIGRATE_OK files=1' }; }   // crash on quit after the marker
    if (call === 2) { stage(argv, options, pkg({ fortnite: 273, main: 127 })); return { exit: 0, tail: 'UEFNMCP_MIGRATE_OK files=1' }; }
    return { exit: 0, tail: 'commandlet finished' };                                                                                      // exit 0, script never ran
  } });
  writeFileSync(join(h.work, 'ref.uasset'), pkg());
  const started = await startUnrealHeadlessRelay({ project_id: 'city' }, h.deps);
  assert.equal(started.engine_version, '5.8.4'); assert.match(started.machine_id, /:unreal-headless-5\.8$/); assert.equal(started.tools, 3);
  assert.equal((await done()).state, 'stopped');
  assert.equal(h.runs.length, 3);
  const argv = h.runs[0].argv;
  assert.ok(argv[0].endsWith('Source.uproject')); assert.equal(argv[1], '-run=pythonscript'); assert.ok(argv[2].endsWith('migrate_to_staging.py'));
  for (const flag of ['-unattended', '-nullrhi', '-nop4']) assert.ok(argv.includes(flag));
  assert.deepEqual(h.completed.map(c => c.status), ['completed', 'error', 'error', 'error', 'error', 'error']);
  assert.match(h.completed[4].result.error, /migrate_max_versions_not_accepted/, 'a typed-in limit is not a verified version choice');
  assert.match(h.completed[5].result.error, /migrate_reference_required/);
  assert.equal(h.completed[0].result.marker_found, true); assert.equal(h.completed[0].result.headers.ok, true);
  assert.deepEqual(h.completed[1].result.headers.files[0].problems.map(p => p.code), ['saved_by_newer_engine', 'saved_by_newer_engine', 'not_private']);
  assert.equal(h.completed[2].result.marker_found, false);
  assert.equal(h.completed[3].result.error, 'invalid_arguments');
  for (const c of h.completed) { const text = JSON.stringify(c.result); assert.equal(text.includes(h.work), false); assert.equal(text.includes(h.project), false); }
  assert.equal(existsSync(join(h.work, 'unreal.lock')), false);
});

test('owner scripts: by name, marker required, save-everything scripts refused', async () => {
  const scripts = mkdtempSync(join(tmpdir(), 'ue-owner-'));
  writeFileSync(join(scripts, 'deliver.py'), 'print("DELIVER_OK")');
  writeFileSync(join(scripts, 'resave.py'), 'unreal.EditorAssetLibrary.save_directory("/Game", only_if_is_dirty=False)');
  const list = ['deliver.py', 'resave.py'], s = sha('run_owner_script', list);
  const h = harness([
    { call_id: 'o1', tool: 'run_owner_script', arguments: { script: 'resave.py', expect: 'DONE' }, schema_sha256: s },
    { call_id: 'o2', tool: 'run_owner_script', arguments: { script: 'deliver.py', expect: 'DELIVER_OK', args: ['{out}', 'ids=3'] }, schema_sha256: s },
    { call_id: 'o3', tool: 'check_package_headers', arguments: { files: ['/etc/passwd'] }, schema_sha256: sha('check_package_headers', list) },
  ], { scripts, onRun: (argv, options) => { writeFileSync(argv.find(a => a.startsWith('-abslog=')).slice(8), 'LogPython: DELIVER_OK\n'); return { exit: 0, tail: '' }; } });
  await startUnrealHeadlessRelay({ project_id: 'city' }, h.deps);
  await done();
  assert.equal(h.runs.length, 1);
  assert.deepEqual(jobOf(h.runs[0].options).args.map(a => a.endsWith(join('o2', 'out')) ? '{out}' : a), ['{out}', 'ids=3']);
  assert.deepEqual(h.completed.map(c => [c.status, c.result.error]), [['error', 'script_resaves_every_package'], ['completed', undefined], ['error', 'input_outside_allowed_roots']]);
  assert.equal(h.completed[1].result.marker_found, true);
});

test('engine and project must be chosen by the machine owner', async () => {
  const h = harness([]);
  await assert.rejects(startUnrealHeadlessRelay({ project_id: 'city' }, { ...h.deps, env: { UEFN_UNREAL_WORK_DIR: h.work } }), /unreal_cmd_required/);
  await assert.rejects(startUnrealHeadlessRelay({ project_id: 'city' }, { ...h.deps, env: { ...h.deps.env, UEFN_UNREAL_EXTRA_ARGS: '-run=other' } }), /unreal_extra_args_invalid/);
});

test('Windows: launcher installs are found, and several installs need a version', async () => {
  const dat = JSON.stringify({ InstallationList: [
    { AppName: 'UE_5.8', InstallLocation: 'D:\\Epic Games\\UE_5.8' }, { AppName: 'UE_5.10', InstallLocation: 'D:\\Epic Games\\UE_5.10' },
    { AppName: 'Fortnite', InstallLocation: 'D:\\Epic Games\\Fortnite' }] });
  const fsx = { read: () => dat, list: () => ['UE_5.9', 'Launcher'], exists: () => true };
  const installs = findUnrealInstalls({ ProgramData: 'C:\\ProgramData', ProgramFiles: 'C:\\Program Files' }, 'win32', fsx);
  assert.deepEqual(installs.map(i => i.version), ['5.10', '5.9', '5.8']);
  assert.equal(installs[2].cmd, 'D:\\Epic Games\\UE_5.8\\Engine\\Binaries\\Win64\\UnrealEditor-Cmd.exe');
  assert.equal(installs[1].cmd, 'C:\\Program Files\\Epic Games\\UE_5.9\\Engine\\Binaries\\Win64\\UnrealEditor-Cmd.exe');
  assert.deepEqual(findUnrealInstalls({}, 'linux', fsx), []);
  assert.deepEqual(findUnrealInstalls({}, 'win32', { read: () => { throw new Error('none'); }, list: () => { throw new Error('none'); }, exists: () => true }), []);

  const h = harness([]);
  const env = { UEFN_UNREAL_WORK_DIR: h.work, UEFN_UNREAL_UPROJECT: h.deps.env.UEFN_UNREAL_UPROJECT };
  const cmd = h.deps.env.UEFN_UNREAL_CMD;
  const two = () => [{ version: '5.9', cmd: 'X:\\nope.exe' }, { version: '5.8', cmd }];
  await assert.rejects(startUnrealHeadlessRelay({ project_id: 'p' }, { ...h.deps, env, platform: 'win32', findUnrealInstalls: two }), /unreal_version_required: found 5\.9, 5\.8/);
  await assert.rejects(startUnrealHeadlessRelay({ project_id: 'p', unreal_version: '5.7' }, { ...h.deps, env, platform: 'win32', findUnrealInstalls: two }), /unreal_version_not_installed: found 5\.9, 5\.8/);
  const started = await startUnrealHeadlessRelay({ project_id: 'p', unreal_version: '5.8' }, { ...h.deps, env, platform: 'win32', findUnrealInstalls: two });
  assert.equal(started.engine_version, '5.8.4');
  assert.equal((await done()).state, 'stopped');
  await assert.rejects(startUnrealHeadlessRelay({ project_id: 'p' }, { ...h.deps, env: { ...env, UEFN_UNREAL_CMD: 'C:\\tools\\run_ue.cmd' }, platform: 'win32' }), /unreal_cmd_must_be_exe/);
});

test('a work folder or script folder with a space is refused at start, with the fix named', async () => {
  const h = harness([]);
  const spaced = join(h.work, 'First Last'); mkdirSync(spaced);
  await assert.rejects(startUnrealHeadlessRelay({ project_id: 'p', work_dir: spaced }, h.deps), /unreal-headless_work_dir_has_whitespace: pass work_dir or set UEFN_UNREAL_WORK_DIR/);
  await assert.rejects(startUnrealHeadlessRelay({ project_id: 'p' }, { ...h.deps, env: { ...h.deps.env, UEFN_UNREAL_SCRIPT_DIR: spaced } }), /script_dir_has_whitespace/);
});

test('Windows path forms are scrubbed from results: either slash, doubled backslashes, any case', () => {
  const swaps = [['C:\\Users\\First Last\\work', '<work>'], ['C:\\Users\\First Last', '<home>']];
  const text = 'a C:\\Users\\First Last\\work\\jobs\\j1 b c:/users/first last/work/x c "C:\\\\Users\\\\First Last\\\\work\\\\y" d C:\\Users\\First Last\\Desktop';
  assert.equal(scrubText(text, swaps, true), 'a <work>\\jobs\\j1 b <work>/x c "<work>\\\\y" d <home>\\Desktop');
  assert.equal(scrubText('/srv/work/a /SRV/WORK/b', [['/srv/work', '<work>']], false), '<work>/a /SRV/WORK/b');
});

test('crew findings: staging has a project file, a non-zero exit after the marker passes with a note, owner settings', async () => {
  let seen;
  const h = harness([
    { call_id: 'b1', tool: 'migrate_to_staging', arguments: { packages: ['/Game/Props/SM_Crate'], require_private: true }, schema_sha256: sha('migrate_to_staging') },
  ], { onRun: (argv, options) => {
    const job = jobOf(options); seen = job;
    assert.ok(existsSync(join(dirname(job.dest), 'Staging.uproject')), 'stub project beside Content');
    mkdirSync(join(job.dest, 'Props'), { recursive: true }); writeFileSync(join(job.dest, 'Props', 'SM_Crate.uasset'), pkg({ flags: 0x800 }));
    return { exit: 1, tail: 'LogSomething: Error: unrelated\nUEFNMCP_MIGRATE_OK files=1' };
  }, env: { UEFN_UNREAL_ENGINE_VERSION: '5.8.4-owner', UEFN_UNREAL_DISABLE_PLUGINS: 'PluginA,PluginB' } });
  const ref = join(h.work, 'owner-ref.uasset'); writeFileSync(ref, pkg());
  h.deps.env.UEFN_UNREAL_REFERENCE_PACKAGE = ref;
  const lockDir = mkdtempSync(join(tmpdir(), 'ue-lock-')); h.deps.env.UEFN_UNREAL_LOCK_FILE = join(lockDir, 'project.lock');
  const started = await startUnrealHeadlessRelay({ project_id: 'p' }, h.deps);
  assert.equal(started.engine_version, '5.8.4-owner');
  assert.equal((await done()).state, 'stopped');
  assert.ok(h.runs[0].argv.includes('-DisablePlugins=PluginA,PluginB'));
  const result = h.completed[0].result;
  assert.equal(h.completed[0].status, 'completed', JSON.stringify(result));
  assert.match(result.note, /exited 1 after the marker/);
  assert.equal(result.headers.checked, 1); assert.equal(result.headers.ok, true);
  assert.match(result.engine_note, /re-saves every package/);
  assert.ok(seen.dest.endsWith(join('Staging', 'Content')));
  assert.equal(existsSync(join(lockDir, 'project.lock')), false, 'shared lock released');
  await assert.rejects(startUnrealHeadlessRelay({ project_id: 'p' }, { ...h.deps, env: { ...h.deps.env, UEFN_UNREAL_DISABLE_PLUGINS: 'Good,$(rm)' } }), /unreal_disable_plugins_invalid/);
  await assert.rejects(startUnrealHeadlessRelay({ project_id: 'p' }, { ...h.deps, env: { ...h.deps.env, UEFN_UNREAL_REFERENCE_PACKAGE: join(h.work, 'missing.uasset') } }), /unreal_reference_package_not_found/);
});

test('engine version is read from UEFN_UNREAL_ENGINE_ROOT when the command is a wrapper', async () => {
  const h = harness([]);
  const wrapperDir = mkdtempSync(join(tmpdir(), 'ue-wrap-')); const wrapper = join(wrapperDir, 'run_ue.sh'); writeFileSync(wrapper, '');
  const root = mkdtempSync(join(tmpdir(), 'ue-root-')); mkdirSync(join(root, 'Engine', 'Build'), { recursive: true });
  writeFileSync(join(root, 'Engine', 'Build', 'Build.version'), JSON.stringify({ MajorVersion: 5, MinorVersion: 8, PatchVersion: 1 }));
  const started = await startUnrealHeadlessRelay({ project_id: 'p' }, { ...h.deps, env: { ...h.deps.env, UEFN_UNREAL_CMD: wrapper, UEFN_UNREAL_ENGINE_ROOT: root } });
  assert.equal(started.engine_version, '5.8.1');
  await done();
});
