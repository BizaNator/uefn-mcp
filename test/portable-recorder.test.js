import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { hostId } from '../src/host-clock.js';
import { ObsRequestError } from '../src/obs-websocket.js';
import {
  clockIdentity, COLLECTION, estimateFilmStart, exportStill, FRAMES, INPUTS, installRecorder, LAUNCH_ARGS, OBS_VERSION, OBS_ZIP_BYTES, OBS_ZIP_SHA256, OBS_ZIP_URL,
  obsInfoVersion, parseWindowValue, pickDeviceItem, pickWindowItem, probeMedia, PROFILE, readProbe, readShowinfo, recorderConfigFiles, recorderInstalled,
  recorderPaths, recordingStatus, remuxTake, resolveKind, SCENE, startRecording, stopRecording, takeAudio, takeTimeline, TIMELINE_SCHEMA,
  TRACK_MASK, UPLOAD_LIMIT_BYTES, writeRecorderConfig,
} from '../src/portable-recorder.js';
import { exactWindowItems } from '../src/portable-recorder.js';
import { createUeFnMcpServer } from '../src/server.js';

const FORTNITE = 'FortniteClient-Win64-Shipping.exe';
const UEFN = 'UnrealEditorFortnite-Win64-Shipping.exe';
const CABLE = 'CABLE Output (VB-Audio Virtual Cable)';
const windowItems = [
  { itemName: `[${FORTNITE}]: Fortnite  `, itemValue: `Fortnite  :UnrealWindow:${FORTNITE}`, itemEnabled: true },
  { itemName: '[obs64.exe]: OBS', itemValue: 'OBS 33.0.3 - Profile#3A Mine:Qt691QWindowIcon:obs64.exe', itemEnabled: true },
];
const deviceItems = [
  { itemName: 'Default', itemValue: 'default' },
  { itemName: 'Microphone (USB Audio Device)', itemValue: '{0.0.1.00000000}.{mic}' },
  { itemName: CABLE, itemValue: '{0.0.1.00000000}.{cable}' },
];

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'uefn-recorder-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function installed(paths) {
  await mkdir(dirname(paths.exe), { recursive: true });
  await writeFile(paths.exe, 'exe');
  await writeFile(paths.marker, JSON.stringify({ version: OBS_VERSION, sha256: OBS_ZIP_SHA256 }));
}

/** A stand-in for the recorder's control connection that keeps the state the tools read back. */
function fakeObs(options = {}) {
  const calls = [];
  const state = {
    inputs: new Map(options.inputs || []),
    scenes: [],
    recording: Boolean(options.recording),
    sceneItem: null,
    ...options.state,
  };
  const handlers = {
    GetInputKindList: () => ({ inputKinds: options.kinds || ['window_capture', 'wasapi_process_output_capture', 'wasapi_input_capture', 'color_source_v3'] }),
    GetProfileList: () => ({ currentProfileName: PROFILE, profiles: [PROFILE] }),
    GetSceneCollectionList: () => ({ currentSceneCollectionName: COLLECTION, sceneCollections: [COLLECTION] }),
    GetSceneList: () => ({ scenes: state.scenes.map(sceneName => ({ sceneName })) }),
    CreateScene: ({ sceneName }) => { state.scenes.push(sceneName); return {}; },
    GetInputList: () => ({ inputs: [...state.inputs].map(([inputName, kind]) => ({ inputName, inputKind: kind, unversionedInputKind: kind })) }),
    CreateInput: ({ inputName, inputKind }) => { state.inputs.set(inputName, inputKind); return { sceneItemId: 7 }; },
    RemoveInput: ({ inputName }) => { state.inputs.delete(inputName); return {}; },
    GetInputPropertiesListPropertyItems: ({ propertyName }) => ({
      propertyItems: propertyName === 'window' ? (options.windowItems ?? windowItems) : (options.deviceItems ?? deviceItems),
    }),
    GetSceneItemId: ({ sourceName }) => {
      if (state.sceneItem === null) throw new ObsRequestError('GetSceneItemId', { code: 600, comment: `no item for ${sourceName}` });
      return { sceneItemId: state.sceneItem };
    },
    CreateSceneItem: () => { state.sceneItem = 3; return { sceneItemId: 3 }; },
    GetSceneItemTransform: () => ({ sceneItemTransform: options.transform || { sourceWidth: 2560, sourceHeight: 1440 } }),
    GetSpecialInputs: () => options.special || { desktop1: null, desktop2: null, mic1: null, mic2: null, mic3: null, mic4: null },
    GetStats: () => ({ availableDiskSpace: options.freeMb ?? 80_000 }),
    StartRecord: () => { if (options.startFails !== true) state.recording = true; return {}; },
    GetRecordStatus: () => ({ outputActive: state.recording, outputDuration: state.recording ? 1500 : 0, outputBytes: state.recording ? 4096 : 0 }),
    StopRecord: () => { state.recording = false; return { outputPath: options.outputPath }; },
    GetVersion: () => ({ obsVersion: OBS_VERSION, obsWebSocketVersion: '5.6.3' }),
    ...(options.handlers ? options.handlers(state) : {}),
  };
  const obs = {
    calls,
    state,
    closed: 0,
    async call(requestType, requestData = {}) {
      calls.push([requestType, requestData]);
      return handlers[requestType] ? handlers[requestType](requestData) : {};
    },
    close() { obs.closed++; },
  };
  return obs;
}

const named = (obs, type) => obs.calls.filter(([requestType]) => requestType === type).map(([, data]) => data);

/** A Windows host with one private recorder that starts when spawned and stops when closed. */
function fakeHost(paths, obs, overrides = {}) {
  const log = { spawns: [], kills: [], connects: [], remuxes: [], probes: [] };
  let running = Boolean(overrides.running);
  let clock = 1_800_000_000_000;
  const host = {
    platform: 'win32',
    arch: 'x64',
    env: {},
    spawnDetached(exe, args, cwd) { log.spawns.push({ exe, args, cwd }); running = true; return 4242; },
    async processPath(pid) { return running && pid === 4242 ? paths.exe : null; },
    async kill(pid, force) { log.kills.push([pid, force]); running = false; },
    async freePort() { return 45_678; },
    async connect({ port, password }) {
      log.connects.push({ port, password });
      if (!running) throw Object.assign(new Error('refused'), { code: 'connect_failed' });
      return obs;
    },
    async remux(source, target, order) { log.remuxes.push({ source, target, order }); await writeFile(target, 'mp4 copy'); },
    // The take as ffprobe reads it: video starts 400 ms in on the MKV, and the copy starts it at 23 ms.
    async probe(path) {
      log.probes.push(path);
      return path.endsWith('.mp4') ? { first_presented_pts_ms: 23, video_start_ms: 23, duration_ms: 8033.673 }
        : { first_presented_pts_ms: 400, video_start_ms: 400, duration_ms: 8423 };
    },
    async sleep() {},
    now: () => (clock += 250),
    // A monotonic clock that read zero at 1_700_000_000_000 and moves with the wall clock above.
    monotonic: () => BigInt((clock += 250) - 1_700_000_000_000) * 1_000_000n,
    ...overrides.host,
  };
  return { host, log, isRunning: () => running };
}

test('everything the recorder owns sits under one folder', () => {
  const paths = recorderPaths({ LOCALAPPDATA: join('C:', 'Users', 'someone', 'AppData', 'Local') }, 'ignored');
  assert.equal(paths.root, join('C:', 'Users', 'someone', 'AppData', 'Local', 'uefn-mcp', 'recorder'));
  for (const key of ['app', 'bin', 'exe', 'marker', 'config', 'takes', 'state', 'locks']) assert.ok(paths[key].startsWith(paths.root), key);
  assert.equal(paths.exe, join(paths.root, `obs-${OBS_VERSION}`, 'bin', '64bit', 'obs64.exe'));
  assert.equal(paths.config, join(paths.root, `obs-${OBS_VERSION}`, 'config', 'obs-studio'));
  assert.equal(recorderPaths({ UEFN_RECORDER_DIR: join('D:', 'rec'), LOCALAPPDATA: 'x' }).root, join('D:', 'rec'));
});

test('the pinned release is one official download with a full checksum', () => {
  assert.equal(OBS_ZIP_URL, `https://github.com/obsproject/obs-studio/releases/download/${OBS_VERSION}/OBS-Studio-${OBS_VERSION}-Windows-x64.zip`);
  assert.match(OBS_ZIP_SHA256, /^[0-9a-f]{64}$/);
  assert.ok(OBS_ZIP_BYTES > 100 * 1024 * 1024);
});

test('the recorder starts private, hidden, and on its own profile', () => {
  for (const flag of ['--portable', '--multi', '--minimize-to-tray', '--disable-updater', '--disable-missing-files-check', '--disable-shutdown-check']) {
    assert.ok(LAUNCH_ARGS.includes(flag), flag);
  }
  assert.equal(LAUNCH_ARGS[LAUNCH_ARGS.indexOf('--profile') + 1], PROFILE);
  assert.equal(LAUNCH_ARGS[LAUNCH_ARGS.indexOf('--collection') + 1], COLLECTION);
  assert.ok(!LAUNCH_ARGS.includes('--startrecording'));
  assert.equal(obsInfoVersion('33.0.3'), '36283883913216');
});

test('the seeded settings skip the wizard, turn the control server on, and fix three tracks', () => {
  const files = recorderConfigFiles({ port: 45678, password: 'secret-value', takesDir: 'C:\\Users\\someone\\takes', frame: 'portrait', fps: 60 });
  const byPath = Object.fromEntries(files.map(file => [file.path, file]));
  for (const file of files) assert.ok(!file.path.includes('..') && !file.path.startsWith('/'), file.path);
  assert.equal(byPath['global.ini'].when, 'missing');
  assert.equal(byPath['user.ini'].when, 'missing');
  assert.match(byPath['global.ini'].text, /EnableAutoUpdates=false/);
  assert.match(byPath['user.ini'].text, /FirstRun=true/);
  assert.match(byPath['user.ini'].text, /ConfirmOnExit=false/);
  assert.match(byPath['user.ini'].text, new RegExp(`Profile=${PROFILE}\\nProfileDir=${PROFILE}\\nSceneCollection=${COLLECTION}`));
  const basic = byPath[`basic/profiles/${PROFILE}/basic.ini`];
  assert.equal(basic.when, 'always');
  assert.match(basic.text, /Mode=Advanced/);
  assert.match(basic.text, /RecFormat2=mkv/);
  // H.264 video and AAC audio, the codecs an upload of the MP4 copy expects.
  assert.match(basic.text, /RecEncoder=obs_x264\nRecAudioEncoder=ffmpeg_aac\n/);
  assert.match(basic.text, new RegExp(`RecTracks=${TRACK_MASK}\\n`));
  assert.match(basic.text, /RecFilePath=C:\/Users\/someone\/takes\n/);
  assert.match(basic.text, /Track1Name=game\nTrack2Name=voice_in\nTrack3Name=mix/);
  assert.match(basic.text, /BaseCX=1080\nBaseCY=1920\nOutputCX=1080\nOutputCY=1920\nFPSType=0\nFPSCommon=60/);
  assert.deepEqual(JSON.parse(byPath['plugin_config/obs-websocket/config.json'].text), {
    alerts_enabled: false, auth_required: true, first_load: false, server_enabled: true, server_password: 'secret-value', server_port: 45678,
  });
  // The take scene ships in the collection, so OBS never builds a default one while its control server answers.
  const scenes = byPath[`basic/scenes/${COLLECTION}.json`];
  assert.equal(scenes.when, 'missing');
  const collection = JSON.parse(scenes.text);
  assert.equal(collection.name, COLLECTION);
  assert.equal(collection.current_program_scene, SCENE);
  assert.deepEqual(collection.scene_order, [{ name: SCENE }]);
  assert.deepEqual(collection.sources.map(source => [source.name, source.id]), [[SCENE, 'scene']]);
  assert.throws(() => recorderConfigFiles({ port: 1, password: 'x', takesDir: 'C:/t', frame: '4k' }));
  assert.equal(FRAMES['720p'].outputHeight, 720);
});

test('first-run files are written once and the control settings every start', async (t) => {
  const dir = await folder(t);
  await writeRecorderConfig(dir, recorderConfigFiles({ port: 1111, password: 'one', takesDir: dir }));
  await writeFile(join(dir, 'user.ini'), 'kept');
  await writeRecorderConfig(dir, recorderConfigFiles({ port: 2222, password: 'two', takesDir: dir }));
  assert.equal(await readFile(join(dir, 'user.ini'), 'utf8'), 'kept');
  assert.equal(JSON.parse(await readFile(join(dir, 'plugin_config', 'obs-websocket', 'config.json'), 'utf8')).server_password, 'two');
});

test('a capture window value is read back with its escapes', () => {
  assert.deepEqual(parseWindowValue('Level#3A One #2242:UnrealWindow:App.exe'), { title: 'Level: One #42', class: 'UnrealWindow', exe: 'App.exe' });
  assert.equal(parseWindowValue('only:two'), null);
  assert.equal(parseWindowValue(undefined), null);
});

test('the window is chosen by executable, main Unreal window first', () => {
  const items = [
    { itemValue: `Output Log:SplashScreenClass:${UEFN}`, itemEnabled: true },
    { itemValue: `Widget Reflector:UnrealWindow:${UEFN}`, itemEnabled: true },
    { itemValue: `MyIsland - Unreal Editor for Fortnite:UnrealWindow:${UEFN}`, itemEnabled: true },
    { itemValue: `Fortnite  :UnrealWindow:${FORTNITE}`, itemEnabled: true },
    { itemValue: `Hidden:UnrealWindow:${FORTNITE}`, itemEnabled: false },
    { itemValue: 42 },
  ];
  assert.deepEqual(pickWindowItem(items, { exe: UEFN }), { value: items[2].itemValue, title: 'MyIsland - Unreal Editor for Fortnite', candidates: 3 });
  assert.equal(pickWindowItem(items, { exe: UEFN.toUpperCase(), titleHint: 'reflector' }).title, 'Widget Reflector');
  assert.equal(pickWindowItem(items, { exe: FORTNITE }).candidates, 1);
  assert.equal(pickWindowItem(items, { exe: 'obs64.exe' }), null);
  assert.equal(pickWindowItem(items, { exe: FORTNITE, titleHint: 'nothing like this' }), null);
  assert.equal(pickWindowItem(null, { exe: FORTNITE }), null);
});

test('a voice device is matched by name and never guessed', () => {
  assert.deepEqual(pickDeviceItem(deviceItems, CABLE), { value: '{0.0.1.00000000}.{cable}', name: CABLE });
  assert.equal(pickDeviceItem(deviceItems, CABLE.toLowerCase()).name, CABLE);
  // Some Windows device lists cut a name at 31 characters.
  assert.equal(pickDeviceItem(deviceItems, CABLE.slice(0, 31)).name, CABLE);
  assert.equal(pickDeviceItem(deviceItems, 'CABLE'), null);
  assert.equal(pickDeviceItem(deviceItems, ''), null);
  const twins = [{ itemName: 'CABLE Output (VB-Audio Virtual Cable A)', itemValue: 'a' }, { itemName: 'CABLE Output (VB-Audio Virtual Cable B)', itemValue: 'b' }];
  assert.equal(pickDeviceItem(twins, 'CABLE Output (VB-Audio Virtual '), null);
});

test('every take file names its audio streams and the clip check that fits', () => {
  assert.deepEqual(takeAudio(true, false), {
    streams: [{ stream: 0, name: 'game' }, { stream: 1, name: 'voice_in' }, { stream: 2, name: 'mix' }],
    check: { finalMixTrack: 2, stems: [{ track: 0, name: 'game' }, { track: 1, name: 'voice_in' }] },
  });
  assert.deepEqual(takeAudio(false, true), {
    streams: [{ stream: 0, name: 'mix' }, { stream: 1, name: 'game' }, { stream: 2, name: 'voice_in', silent_by_design: true }],
    check: { finalMixTrack: 0, stems: [{ track: 1, name: 'game' }] },
  });
});

test('a source kind resolves to the newest version this OBS has', () => {
  assert.equal(resolveKind(['color_source_v2', 'color_source_v3', 'window_capture'], 'color_source'), 'color_source_v3');
  assert.equal(resolveKind(['window_capture'], 'window_capture'), 'window_capture');
  assert.equal(resolveKind(['window_capture_extra'], 'window_capture'), null);
  assert.equal(resolveKind(undefined, 'window_capture'), null);
});

test('install is refused off Windows x64 and on a network folder', async () => {
  assert.equal((await installRecorder({}, { host: { platform: 'linux' } })).code, 'unsupported_platform');
  assert.equal((await installRecorder({}, { host: { platform: 'win32', arch: 'arm64' } })).code, 'unsupported_architecture');
  const share = { ...recorderPaths({ UEFN_RECORDER_DIR: join(tmpdir(), 'x') }), root: '\\\\server\\share\\recorder' };
  assert.equal((await installRecorder({}, { host: { platform: 'win32', arch: 'x64' }, paths: share })).code, 'network_folder');
});

test('a dry run names the download and fetches nothing', async (t) => {
  const paths = recorderPaths({ UEFN_RECORDER_DIR: await folder(t) });
  let downloads = 0;
  const result = await installRecorder({ dry_run: true }, { paths, host: { platform: 'win32', arch: 'x64', download: async () => { downloads++; } } });
  assert.deepEqual(result, {
    ok: true, installed: false, dry_run: true, version: OBS_VERSION, url: OBS_ZIP_URL, sha256: OBS_ZIP_SHA256,
    download_bytes: OBS_ZIP_BYTES, folder: paths.app, elevation: 'none',
  });
  assert.equal(downloads, 0);
  assert.equal((await installRecorder({ zip_path: 'relative.zip' }, { paths, host: { platform: 'win32', arch: 'x64' } })).code, 'invalid_zip_path');
});

function installHost(overrides = {}) {
  const log = { downloads: [], expands: [] };
  return {
    log,
    host: {
      platform: 'win32',
      arch: 'x64',
      async download(url, zipPath, { onProgress } = {}) {
        log.downloads.push(url);
        await writeFile(zipPath, 'zip');
        onProgress?.(OBS_ZIP_BYTES);
        return { bytes: OBS_ZIP_BYTES, sha256: OBS_ZIP_SHA256 };
      },
      async expand(zipPath, dir) {
        log.expands.push(zipPath);
        await mkdir(join(dir, 'bin', '64bit'), { recursive: true });
        await writeFile(join(dir, 'bin', '64bit', 'obs64.exe'), 'exe');
      },
      async sleep() { return new Promise(() => {}); },
      now: () => 1_800_000_000_000,
      ...overrides,
    },
  };
}

test('a verified download is unpacked, marked, and found again', async (t) => {
  const root = await folder(t);
  const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
  const { host, log } = installHost();
  const result = await installRecorder({}, { paths, host });
  assert.deepEqual(result, { ok: true, installed: true, already_present: false, version: OBS_VERSION, folder: paths.app, sha256: OBS_ZIP_SHA256, bytes: OBS_ZIP_BYTES });
  assert.deepEqual(log.downloads, [OBS_ZIP_URL]);
  assert.equal(await recorderInstalled(paths), true);
  assert.equal(JSON.parse(await readFile(paths.marker, 'utf8')).sha256, OBS_ZIP_SHA256);
  await assert.rejects(stat(join(root, `obs-${OBS_VERSION}.zip.partial`)));
  await assert.rejects(stat(`${paths.app}.partial`));

  const again = await installRecorder({}, { paths, host });
  assert.equal(again.already_present, true);
  assert.equal(log.downloads.length, 1);
});

test('a zip with another checksum is never unpacked', async (t) => {
  const root = await folder(t);
  const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
  const { host, log } = installHost({
    async download(_url, zipPath) { await writeFile(zipPath, 'other'); return { bytes: 5, sha256: 'f'.repeat(64) }; },
  });
  const result = await installRecorder({}, { paths, host });
  assert.equal(result.code, 'checksum_mismatch');
  assert.equal(result.expected_sha256, OBS_ZIP_SHA256);
  assert.equal(result.actual_sha256, 'f'.repeat(64));
  assert.deepEqual(log.expands, []);
  assert.equal(await recorderInstalled(paths), false);
  await assert.rejects(stat(join(root, `obs-${OBS_VERSION}.zip.partial`)));
});

test('a failed download and an incomplete unpack are reported and leave nothing installed', async (t) => {
  const paths = recorderPaths({ UEFN_RECORDER_DIR: await folder(t) });
  const offline = installHost({ async download() { throw new Error('HTTP 503'); } });
  const failed = await installRecorder({}, { paths, host: offline.host });
  assert.equal(failed.code, 'download_failed');
  assert.equal(failed.url, OBS_ZIP_URL);
  const empty = installHost({ async expand(_zip, dir) { await mkdir(dir, { recursive: true }); } });
  assert.equal((await installRecorder({}, { paths, host: empty.host })).code, 'unpack_incomplete');
  const broken = installHost({ async expand() { throw new Error('tar failed'); } });
  assert.equal((await installRecorder({}, { paths, host: broken.host })).code, 'unpack_failed');
  assert.equal(await recorderInstalled(paths), false);
  await assert.rejects(stat(`${paths.app}.partial`));
});

test('a zip already on the machine is checked, used, and left where it is', async (t) => {
  const root = await folder(t);
  const paths = recorderPaths({ UEFN_RECORDER_DIR: join(root, 'recorder') });
  const zip = join(root, 'OBS-Studio.zip');
  await writeFile(zip, 'zip');
  const { host, log } = installHost({ hashFile: async () => ({ bytes: 3, sha256: OBS_ZIP_SHA256 }) });
  const result = await installRecorder({ zip_path: zip }, { paths, host });
  assert.equal(result.installed, true);
  assert.deepEqual(log.downloads, []);
  assert.deepEqual(log.expands, [zip]);
  assert.equal(await readFile(zip, 'utf8'), 'zip');

  const other = recorderPaths({ UEFN_RECORDER_DIR: join(root, 'second') });
  const wrong = installHost({ hashFile: async () => ({ bytes: 3, sha256: '0'.repeat(64) }) });
  assert.equal((await installRecorder({ zip_path: zip }, { paths: other, host: wrong.host })).code, 'checksum_mismatch');
  assert.deepEqual(wrong.log.expands, []);
});

test('a long download returns progress and the next call follows the same job', async (t) => {
  const paths = recorderPaths({ UEFN_RECORDER_DIR: await folder(t) });
  let release;
  let underWay;
  const gate = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { underWay = resolve; });
  const { host, log } = installHost({
    async download(url, zipPath, { onProgress } = {}) {
      log.downloads.push(url);
      onProgress?.(1_000_000);
      underWay();
      await gate;
      await writeFile(zipPath, 'zip');
      return { bytes: OBS_ZIP_BYTES, sha256: OBS_ZIP_SHA256 };
    },
    // The first call's wait ends while the download is still running.
    sleep: () => started,
  });
  const first = await installRecorder({ wait_seconds: 1 }, { paths, host });
  assert.deepEqual(first, { ok: true, installed: false, state: 'downloading', bytes_done: 1_000_000, bytes_total: OBS_ZIP_BYTES, note: first.note });
  const status = await recordingStatus({}, { paths, host });
  assert.equal(status.install_state, 'downloading');
  assert.equal(status.installed, false);
  release();
  const second = await installRecorder({}, { paths, host: { ...host, sleep: () => new Promise(() => {}) } });
  assert.equal(second.installed, true);
  assert.equal(log.downloads.length, 1);
  assert.equal((await recordingStatus({}, { paths, host })).install_state, undefined);
});

test('a take is refused until the recorder is installed, and arguments are checked first', async (t) => {
  const paths = recorderPaths({ UEFN_RECORDER_DIR: await folder(t) });
  const { host, log } = fakeHost(paths, fakeObs());
  assert.equal((await startRecording({}, { paths, host: { ...host, platform: 'darwin' } })).code, 'unsupported_platform');
  assert.equal((await startRecording({ source: 'desktop' }, { paths, host })).code, 'invalid_arguments');
  assert.equal((await startRecording({ max_minutes: 0 }, { paths, host })).code, 'invalid_arguments');
  assert.equal((await startRecording({}, { paths, host })).code, 'recorder_not_installed');
  await installed(paths);
  assert.equal((await startRecording({ output_dir: 'takes' }, { paths, host })).code, 'invalid_output_dir');
  assert.equal((await startRecording({ output_dir: '\\\\nas\\takes' }, { paths, host })).code, 'invalid_output_dir');
  assert.deepEqual(log.spawns, []);
  assert.deepEqual(await recordingStatus({}, { paths, host }), { ok: true, installed: true, version: OBS_VERSION, folder: paths.app, running: false, recording: false });
});

test('a take records the game window with game, voice and mix on their own tracks', async (t) => {
  const root = await folder(t);
  const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
  await installed(paths);
  const obs = fakeObs({ special: { desktop1: 'Desktop Audio', desktop2: null, mic1: 'Mic/Aux', mic2: null } });
  const { host, log } = fakeHost(paths, obs);

  const result = await startRecording({ voice_device: CABLE.toLowerCase(), frame: '1080p', fps: 60 }, { paths, host });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(log.spawns, [{ exe: paths.exe, args: [...LAUNCH_ARGS], cwd: paths.bin }]);
  assert.deepEqual(result.tracks, ['game', 'voice_in', 'mix']);
  assert.equal(result.voice_device, CABLE);
  assert.equal(result.window_title, 'Fortnite  ');
  assert.equal(result.source_width, 2560);
  assert.deepEqual(result.silenced_global_sources, ['Desktop Audio', 'Mic/Aux']);
  assert.match(result.film_started_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.match(result.take_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  // The start is an estimate and says how it was made: OBS's own count, from the middle of the request that saw it.
  assert.equal(result.film_start.utc, result.film_started_at);
  assert.equal(result.film_start.method, 'obs_output_duration');
  assert.equal(result.film_start.estimate, true);
  assert.equal(result.film_start.observed.output_duration_ms, 1500);
  // The fake clocks move 250 ms on every read, so the request that saw the take spans two reads.
  assert.equal(result.film_start.observed.round_trip_ms, 500);
  assert.equal(result.film_start.uncertainty_ms, Math.ceil(250 + 1000 / 60));
  assert.equal(BigInt(result.film_start.observed.monotonic_ns) - BigInt(result.film_start.monotonic_ns), 1_500_000_000n);
  assert.match(result.clock.host_id, /^[0-9a-f]{32}$/);
  assert.equal(result.clock.monotonic, 'hrtime_ns');
  assert.equal(result.clock.monotonic_zero_utc, new Date(1_700_000_000_000 + 250).toISOString());
  assert.equal((await readFile(join(root, 'host-id'), 'utf8')).trim(), result.clock.host_id);

  // The control password lives in the recorder's own settings and nowhere a caller can read it.
  const password = JSON.parse(await readFile(join(paths.config, 'plugin_config', 'obs-websocket', 'config.json'), 'utf8')).server_password;
  assert.ok(password.length >= 24);
  assert.deepEqual(log.connects.at(-1), { port: 45_678, password });
  const stateText = await readFile(paths.state, 'utf8');
  assert.ok(!stateText.includes(password));
  assert.ok(!JSON.stringify(result).includes(password));
  const state = JSON.parse(stateText);
  assert.equal(state.pid, 4242);
  assert.equal(state.port, 45_678);
  assert.equal(state.take.voice_device, CABLE);

  const created = named(obs, 'CreateInput');
  assert.deepEqual(created.map(input => [input.inputName, input.inputKind]), [
    [INPUTS.window, 'window_capture'], [INPUTS.game, 'wasapi_process_output_capture'], [INPUTS.voice, 'wasapi_input_capture'],
  ]);
  assert.deepEqual(created[0].inputSettings, { method: 2, cursor: true, client_area: true, priority: 2, capture_audio: false });
  const settings = named(obs, 'SetInputSettings');
  assert.deepEqual(settings.map(entry => [entry.inputName, entry.inputSettings]), [
    [INPUTS.window, { window: windowItems[0].itemValue }], [INPUTS.game, { window: windowItems[0].itemValue }], [INPUTS.voice, { device_id: '{0.0.1.00000000}.{cable}' }],
  ]);
  const tracks = Object.fromEntries(named(obs, 'SetInputAudioTracks').map(entry => [entry.inputName,
    Object.entries(entry.inputAudioTracks).filter(([, on]) => on).map(([track]) => Number(track))]));
  assert.deepEqual(tracks, { [INPUTS.voice]: [2, 3], [INPUTS.game]: [1, 3], 'Desktop Audio': [], 'Mic/Aux': [] });
  assert.deepEqual(named(obs, 'SetInputMute').filter(entry => entry.inputMuted).map(entry => entry.inputName), ['Desktop Audio', 'Mic/Aux']);
  assert.deepEqual(named(obs, 'SetVideoSettings'), [{ ...FRAMES['1080p'], fpsNumerator: 60, fpsDenominator: 1 }]);
  assert.equal(named(obs, 'SetSceneItemTransform')[0].sceneItemTransform.boundsType, 'OBS_BOUNDS_SCALE_INNER');
  assert.deepEqual(named(obs, 'SetProfileParameter').map(entry => [entry.parameterName, entry.parameterValue]), [['RecFormat2', 'mkv'], ['RecTracks', String(TRACK_MASK)]]);
  assert.equal(named(obs, 'SetCurrentProgramScene')[0].sceneName, SCENE);
  assert.equal(named(obs, 'StartRecord').length, 1);
  assert.ok(obs.closed >= 1);

  const status = await recordingStatus({}, { paths, host });
  assert.equal(status.running, true);
  assert.equal(status.recording, true);
  assert.equal(status.duration_ms, 1500);
  assert.equal(status.take.source, 'fortnite');
  assert.equal(status.take.take_id, result.take_id);
  assert.ok(!JSON.stringify(status).includes(password));

  const second = await startRecording({}, { paths, host });
  assert.equal(second.code, 'already_recording');
  assert.equal(log.spawns.length, 1);
  assert.equal(named(obs, 'StartRecord').length, 1);

  // Stop: the MKV keeps OBS order, the MP4 copy puts the mix first, and only our own recorder is closed.
  const take = join(root, 'takes', 'uefnmcp-20261209-101500.mkv');
  await mkdir(dirname(take), { recursive: true });
  await writeFile(take, 'mkv take');
  obs.call = (original => async (type, data) => (type === 'StopRecord' ? (obs.state.recording = false, obs.calls.push([type, data]), { outputPath: take }) : original(type, data)))(obs.call);
  const stopped = await stopRecording({}, { paths, host });
  assert.equal(stopped.ok, true, JSON.stringify(stopped));
  assert.equal(stopped.source_path, take);
  assert.equal(stopped.path, take.replace(/\.mkv$/, '.mp4'));
  assert.equal(stopped.remuxed, true);
  assert.equal(stopped.duration_ms, 1500);
  assert.equal(stopped.film_started_at, result.film_started_at);
  assert.equal(stopped.take_id, result.take_id);
  assert.deepEqual(log.remuxes, [{ source: take, target: stopped.path, order: ['mix', 'game', 'voice_in'] }]);
  assert.deepEqual(log.probes, [take, stopped.path]);
  const sha = text => createHash('sha256').update(text).digest('hex');
  assert.equal(stopped.sha256, sha('mp4 copy'));
  // The timeline keeps the MKV's own timebase and says where the copy sits in it.
  const timeline = stopped.timeline;
  assert.equal(timeline.schema, TIMELINE_SCHEMA);
  assert.equal(timeline.take_id, result.take_id);
  assert.deepEqual(timeline.clock, result.clock);
  assert.deepEqual(timeline.film_start, { ...result.film_start, source_pts_ms: 400 });
  assert.deepEqual(timeline.source, { role: 'source', container: 'mkv', sha256: sha('mkv take'), bytes: 8, first_presented_pts_ms: 400, video_start_ms: 400, duration_ms: 8423 });
  assert.deepEqual(timeline.derivatives, [{
    role: 'mp4_copy', container: 'mp4', sha256: sha('mp4 copy'), bytes: 8, first_presented_pts_ms: 23, video_start_ms: 23, duration_ms: 8033.673,
    source_offset_ms: 377, source_interval_ms: [400, 8410.673],
  }]);
  const timelineText = JSON.stringify(timeline);
  assert.ok(!timelineText.includes(root) && !timelineText.includes('.mkv') && !timelineText.includes(password));
  assert.deepEqual(stopped.audio_streams, [{ stream: 0, name: 'mix' }, { stream: 1, name: 'game' }, { stream: 2, name: 'voice_in' }]);
  assert.deepEqual(stopped.check_clip, { path: stopped.path, finalMixTrack: 0, stems: [{ track: 1, name: 'game' }, { track: 2, name: 'voice_in' }] });
  assert.deepEqual(stopped.recorder, { closed: true });
  assert.deepEqual(log.kills, [[4242, false]]);
  const after = JSON.parse(await readFile(paths.state, 'utf8'));
  assert.equal(after.take, null);
  assert.deepEqual(after.last_take, { take_id: result.take_id, path: stopped.path, sha256: stopped.sha256, stopped_at: after.last_take.stopped_at, timeline });
  // With the recorder closed, recording_status still finds the last take, as it would after a stop on the time limit.
  const closedStatus = await recordingStatus({}, { paths, host });
  assert.equal(closedStatus.running, false);
  assert.equal(closedStatus.last_take.take_id, result.take_id);
  assert.equal((await stopRecording({}, { paths, host })).code, 'recorder_not_running');
});

test('a take without a voice device keeps three tracks and marks voice_in silent by design', async (t) => {
  const root = await folder(t);
  const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
  await installed(paths);
  const take = join(root, 'takes', 'take.mkv');
  const obs = fakeObs({ outputPath: take, inputs: [[INPUTS.voice, 'wasapi_input_capture'], [INPUTS.window, 'window_capture']], windowItems: [
    { itemValue: `MyIsland - Unreal Editor for Fortnite:UnrealWindow:${UEFN}`, itemEnabled: true },
  ] });
  const { host, log } = fakeHost(paths, obs);
  const started = await startRecording({ source: 'uefn' }, { paths, host });
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.equal(started.voice_device, null);
  assert.equal(started.window_title, 'MyIsland - Unreal Editor for Fortnite');
  // A voice source left from an earlier take is removed, and the existing window source is reused.
  assert.deepEqual(named(obs, 'RemoveInput'), [{ inputName: INPUTS.voice }]);
  assert.deepEqual(named(obs, 'CreateInput').map(input => input.inputName), [INPUTS.game]);
  assert.equal(named(obs, 'SetProfileParameter').at(-1).parameterValue, String(TRACK_MASK));

  await mkdir(dirname(take), { recursive: true });
  await writeFile(take, 'mkv take');
  const failing = { ...host, remux: async () => { throw Object.assign(new Error('spawn ffmpeg ENOENT'), { code: 'ENOENT' }); } };
  const stopped = await stopRecording({ keep_open: true }, { paths, host: failing });
  assert.equal(stopped.ok, true, JSON.stringify(stopped));
  assert.equal(stopped.remuxed, false);
  assert.match(stopped.remux_note, /FFmpeg was not found/);
  assert.equal(stopped.path, take);
  assert.deepEqual(stopped.audio_streams, [{ stream: 0, name: 'game' }, { stream: 1, name: 'voice_in', silent_by_design: true }, { stream: 2, name: 'mix' }]);
  assert.deepEqual(stopped.check_clip, { path: take, finalMixTrack: 2, stems: [{ track: 0, name: 'game' }] });
  assert.equal(stopped.recorder, undefined);
  assert.deepEqual(log.kills, []);

  // The recorder was kept open: the next take reuses it instead of starting a second one.
  const again = await startRecording({ source: 'uefn' }, { paths, host });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(log.spawns.length, 1);
  assert.equal((await stopRecording({ remux: false }, { paths, host })).recorder.closed, true);
});

test('a take scene that OBS made but did not list, or answered late, is used as it is', async (t) => {
  // Seen on Windows 11: the first create landed while OBS was still loading its collection and timed out,
  // and the next create was refused with 601 although the scene list did not show it.
  for (const failure of ['exists', 'late']) {
    const root = await folder(t);
    const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
    await installed(paths);
    const obs = fakeObs({ outputPath: join(root, 'take.mkv'), windowItems: [
      { itemValue: `MyIsland - Unreal Editor for Fortnite:UnrealWindow:${UEFN}`, itemEnabled: true },
    ], handlers: state => ({
      CreateScene: ({ sceneName }) => {
        if (failure === 'exists') throw new ObsRequestError('CreateScene', { code: 601, comment: 'A source already exists by that scene name.' });
        state.scenes.push(sceneName);
        throw Object.assign(new Error('CreateScene timed out'), { code: 'request_timeout' });
      },
    }) });
    const { host } = fakeHost(paths, obs);
    const started = await startRecording({ source: 'uefn' }, { paths, host });
    assert.equal(started.ok, true, `${failure}: ${JSON.stringify(started)}`);
    assert.deepEqual(named(obs, 'SetCurrentProgramScene'), [{ sceneName: SCENE }]);
    await stopRecording({ remux: false }, { paths, host });
  }

  const paths = recorderPaths({ UEFN_RECORDER_DIR: await folder(t) });
  await installed(paths);
  const lost = fakeObs({ handlers: () => ({
    CreateScene: () => { throw Object.assign(new Error('CreateScene timed out'), { code: 'request_timeout' }); },
  }) });
  const refused = await startRecording({ source: 'uefn' }, { paths, host: fakeHost(paths, lost).host });
  assert.equal(refused.ok, false);
  assert.match(refused.error, /CreateScene timed out/);
  assert.equal(named(lost, 'StartRecord').length, 0);
});

test('a missing window or voice device stops the take before anything is recorded', async (t) => {
  const paths = recorderPaths({ UEFN_RECORDER_DIR: await folder(t) });
  await installed(paths);
  const noWindow = fakeObs({ windowItems: [windowItems[1]] });
  const first = fakeHost(paths, noWindow);
  const missing = await startRecording({}, { paths, host: first.host });
  assert.equal(missing.code, 'window_not_found');
  assert.match(missing.error, new RegExp(FORTNITE.replace(/\./g, '\\.')));
  assert.equal(named(noWindow, 'StartRecord').length, 0);

  const noDevice = fakeObs();
  const second = fakeHost(paths, noDevice, { running: true });
  const voice = await startRecording({ voice_device: 'CABLE-B Output (VB-Audio Cable B)' }, { paths, host: second.host });
  assert.equal(voice.code, 'voice_device_not_found');
  assert.equal(named(noDevice, 'StartRecord').length, 0);

  const old = fakeObs({ kinds: ['window_capture', 'wasapi_input_capture'] });
  const third = fakeHost(paths, old, { running: true });
  assert.equal((await startRecording({}, { paths, host: third.host })).code, 'app_audio_unavailable');

  const minimized = fakeObs({ transform: { sourceWidth: 0, sourceHeight: 0 } });
  const fourth = fakeHost(paths, minimized, { running: true });
  assert.equal((await startRecording({}, { paths, host: fourth.host })).code, 'capture_not_ready');
  assert.equal(named(minimized, 'StartRecord').length, 0);

  const full = fakeObs({ freeMb: 500 });
  const fifth = fakeHost(paths, full, { running: true });
  assert.equal((await startRecording({}, { paths, host: fifth.host })).code, 'low_disk_space');
  assert.equal(named(full, 'StartRecord').length, 0);
});

test('a recorder that never answers or never starts recording is closed and reported', async (t) => {
  const paths = recorderPaths({ UEFN_RECORDER_DIR: await folder(t) });
  await installed(paths);
  const silent = fakeHost(paths, fakeObs(), { host: { async connect() { throw Object.assign(new Error('refused'), { code: 'connect_failed' }); } } });
  const unanswered = await startRecording({}, { paths, host: silent.host, startTimeoutMs: 2000 });
  assert.equal(unanswered.code, 'recorder_did_not_start');
  assert.deepEqual(silent.log.kills, [[4242, false]]);
  assert.equal(silent.isRunning(), false);

  const stuck = fakeObs({ startFails: true });
  const second = fakeHost(paths, stuck);
  const result = await startRecording({}, { paths, host: second.host });
  assert.equal(result.code, 'record_did_not_start');
  assert.deepEqual(second.log.kills, [[4242, false]]);

  const old = fakeHost(paths, fakeObs(), { host: { async connect() { throw Object.assign(new Error('needs Node.js 22'), { code: 'websocket_unavailable' }); } } });
  assert.equal((await startRecording({}, { paths, host: old.host, startTimeoutMs: 2000 })).code, 'node_too_old');
});

test('another OBS on the machine is never closed', async (t) => {
  const root = await folder(t);
  const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
  await installed(paths);
  const take = join(root, 'takes', 'take.mkv');
  const obs = fakeObs({ outputPath: take });
  const { host, log } = fakeHost(paths, obs);
  assert.equal((await startRecording({}, { paths, host })).ok, true);
  await mkdir(dirname(take), { recursive: true });
  await writeFile(take, 'mkv take');
  // The process id now belongs to an OBS the person installed.
  const foreign = { ...host, processPath: async () => 'C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe' };
  const stopped = await stopRecording({ remux: false }, { paths, host: foreign });
  assert.equal(stopped.ok, true, JSON.stringify(stopped));
  assert.deepEqual(stopped.recorder, { closed: true, reason: 'not_running' });
  assert.deepEqual(log.kills, []);
});

test('a recorder that ignores a normal close is ended by its own process id only', async (t) => {
  const root = await folder(t);
  const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
  await installed(paths);
  const take = join(root, 'takes', 'take.mkv');
  const obs = fakeObs({ outputPath: take });
  const kills = [];
  let alive = false;
  const { host } = fakeHost(paths, obs, { host: {
    spawnDetached() { alive = true; return 4242; },
    async processPath() { return alive ? paths.exe : null; },
    async kill(pid, force) { kills.push([pid, force]); if (force) alive = false; },
    async connect() { if (!alive) throw Object.assign(new Error('refused'), { code: 'connect_failed' }); return obs; },
  } });
  assert.equal((await startRecording({}, { paths, host })).ok, true);
  await mkdir(dirname(take), { recursive: true });
  await writeFile(take, 'mkv take');
  const stopped = await stopRecording({ remux: false }, { paths, host });
  assert.deepEqual(stopped.recorder, { closed: true, forced: true });
  assert.deepEqual(kills, [[4242, false], [4242, true]]);
});

test('a recorder that is alive but slow to answer is never closed while a take runs', async (t) => {
  const root = await folder(t);
  const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
  await installed(paths);
  const obs = fakeObs({ outputPath: join(root, 'takes', 'take.mkv') });
  let answering = true;
  const timeouts = [];
  const { host, log, isRunning } = fakeHost(paths, obs, { host: {
    async connect({ port, password, timeoutMs }) {
      log.connects.push({ port, password });
      timeouts.push(timeoutMs);
      if (!isRunning() || !answering) throw Object.assign(new Error('timed out'), { code: 'connect_failed' });
      return obs;
    },
  } });
  const started = await startRecording({}, { paths, host });
  assert.equal(started.ok, true);
  answering = false;
  timeouts.length = 0;
  const stopped = await stopRecording({}, { paths, host });
  assert.equal(stopped.code, 'recorder_unresponsive');
  assert.equal(stopped.take.take_id, started.take_id);
  // The first try, then a longer one because the process is still ours and alive.
  assert.deepEqual(timeouts, [3000, 15_000]);
  const again = await startRecording({}, { paths, host });
  assert.equal(again.code, 'recorder_unresponsive');
  const status = await recordingStatus({}, { paths, host });
  assert.equal(status.running, true);
  assert.equal(status.responsive, false);
  assert.equal(status.take.take_id, started.take_id);
  assert.deepEqual(log.kills, []);
  assert.equal(log.spawns.length, 1);
  answering = true;
  const late = await stopRecording({ remux: false, keep_open: true }, { paths, host });
  assert.equal(late.code, 'take_not_finalized', 'the take is still ours to stop once the recorder answers');
});

test('a recorder that does not answer and has no take is closed and started again', async (t) => {
  const root = await folder(t);
  const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
  await installed(paths);
  const obs = fakeObs({});
  let answering = false;
  const { host, log, isRunning } = fakeHost(paths, obs, { running: true, host: {
    async connect() {
      if (!isRunning() || !answering) throw Object.assign(new Error('timed out'), { code: 'connect_failed' });
      return obs;
    },
    async kill(pid, force) { log.kills.push([pid, force]); answering = true; },
  } });
  await mkdir(join(paths.config, 'plugin_config', 'obs-websocket'), { recursive: true });
  await writeFile(join(paths.config, 'plugin_config', 'obs-websocket', 'config.json'), JSON.stringify({ server_password: 'old' }));
  await writeFile(paths.state, JSON.stringify({ version: OBS_VERSION, pid: 4242, port: 45_000, take: null }));
  const started = await startRecording({}, { paths, host });
  assert.equal(started.ok, true, JSON.stringify(started));
  assert.deepEqual(log.kills[0], [4242, false]);
  assert.equal(log.spawns.length, 1);
});

test('a relative recorder folder is made absolute so the close check can match it', () => {
  const paths = recorderPaths({ UEFN_RECORDER_DIR: 'rec-folder' });
  assert.equal(paths.root, join(process.cwd(), 'rec-folder'));
});

test('max_minutes stops the take, and tries again when the recorder is busy at that moment', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const root = await folder(t);
  const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
  await installed(paths);
  const take = join(root, 'takes', 'take.mkv');
  const obs = fakeObs({ outputPath: take });
  let answering = true;
  let refused = 0;
  const { host, isRunning } = fakeHost(paths, obs, { host: {
    async connect() {
      if (!isRunning() || !answering) {
        if (!answering) refused += 1;
        throw Object.assign(new Error('timed out'), { code: 'connect_failed' });
      }
      return obs;
    },
  } });
  const deps = { paths, host, autoStopRetryMs: 30_000 };
  assert.equal((await startRecording({ max_minutes: 1 }, deps)).ok, true);
  await mkdir(dirname(take), { recursive: true });
  await writeFile(take, 'mkv take');
  // Wait on what happened, not on a count of turns: the stop reads and writes files, which can take longer under load.
  const turn = () => new Promise(r => setImmediate(r));
  const until = async (check, what) => {
    for (let i = 0; i < 20_000 && !(await check()); i++) await turn();
    assert.ok(await check(), what);
  };
  answering = false;
  t.mock.timers.tick(60_000);
  await until(() => refused >= 2, 'the first stop asked twice, the second time with the longer wait');
  for (let i = 0; i < 200; i++) await turn();
  assert.equal(obs.state.recording, true, 'the first stop found the recorder unresponsive');
  answering = true;
  t.mock.timers.tick(30_000);
  await until(() => !obs.state.recording, 'the retry stopped the take');
  await until(async () => Boolean((await recordingStatus({}, deps)).last_take?.take_id), 'the stopped take is kept as last_take');
});

test('a stop with nothing recording and a take with no file are both reported', async (t) => {
  const root = await folder(t);
  const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
  await installed(paths);
  const obs = fakeObs({ outputPath: join(root, 'takes', 'never-written.mkv') });
  const { host } = fakeHost(paths, obs);
  assert.equal((await startRecording({}, { paths, host })).ok, true);
  const lost = await stopRecording({ keep_open: true }, { paths, host });
  assert.equal(lost.code, 'take_not_finalized');
  assert.equal(lost.source_path, join(root, 'takes', 'never-written.mkv'));
  const idle = await stopRecording({}, { paths, host });
  assert.equal(idle.code, 'not_recording');
  assert.deepEqual(idle.recorder, { closed: true });
});

test('a take over the upload limit says so', async (t) => {
  const root = await folder(t);
  const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
  await installed(paths);
  const take = join(root, 'takes', 'long.mkv');
  const obs = fakeObs({ outputPath: take });
  const { host } = fakeHost(paths, obs);
  assert.equal((await startRecording({}, { paths, host })).ok, true);
  await mkdir(dirname(take), { recursive: true });
  await writeFile(take, 'mkv take');
  await truncate(take, UPLOAD_LIMIT_BYTES + 1);
  const noProbe = { ...host, probe: async () => { throw Object.assign(new Error('spawn ffprobe ENOENT'), { code: 'ENOENT' }); } };
  const stopped = await stopRecording({ remux: false }, { paths, host: noProbe });
  assert.equal(stopped.bytes, UPLOAD_LIMIT_BYTES + 1);
  // Without ffprobe the hash is still there, the timestamps are null, and the record says why.
  assert.match(stopped.sha256, /^[0-9a-f]{64}$/);
  assert.equal(stopped.timeline.source.sha256, stopped.sha256);
  assert.equal(stopped.timeline.source.first_presented_pts_ms, null);
  assert.match(stopped.timeline.source.probe_note, /ffprobe was not found/);
  assert.equal(stopped.timeline.film_start.source_pts_ms, null);
  assert.deepEqual(stopped.timeline.derivatives, []);
  assert.equal(stopped.over_upload_limit, true);
  assert.match(stopped.upload_note, /100 MB/);
});

test('a still at a film time is a JPEG with its measured frame time, and the codecs are recorded', async (t) => {
  const root = await folder(t);
  const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
  await installed(paths);
  const take = join(root, 'takes', 'still.mkv');
  const obs = fakeObs({ outputPath: take });
  const { host } = fakeHost(paths, obs);
  assert.equal((await startRecording({}, { paths, host })).ok, true);
  await mkdir(dirname(take), { recursive: true });
  await writeFile(take, 'mkv take');
  const asked = [];
  const codecs = { video: { codec: 'h264', pixel_format: 'yuv420p', width: 1280, height: 720 }, audio: ['aac', 'aac', 'aac'] };
  const withStill = {
    ...host,
    async probe(path) { return { ...(await host.probe(path)), codecs }; },
    // The frame written is the first one at or after the time asked: 2400 ms in the MKV lands on the frame at 2433.333.
    async still(source, target, sourceMs) { asked.push({ source, target, sourceMs }); await writeFile(target, 'jpeg still'); return { pts_ms: 2433.333 }; },
  };
  const stopped = await stopRecording({ still_at_ms: 2000 }, { paths, host: withStill });
  assert.equal(stopped.ok, true, JSON.stringify(stopped));
  // still_at_ms counts from the take's first frame (400 ms in the MKV's own timestamps).
  assert.deepEqual(asked, [{ source: take, target: take.replace(/\.mkv$/, '.still.jpg'), sourceMs: 2400 }]);
  const sha = text => createHash('sha256').update(text).digest('hex');
  assert.deepEqual(stopped.still, { path: take.replace(/\.mkv$/, '.still.jpg'), content_type: 'image/jpeg', bytes: 10, sha256: sha('jpeg still') });
  const still = stopped.timeline.derivatives.find(entry => entry.role === 'still');
  assert.deepEqual(still, { role: 'still', container: 'jpeg', sha256: sha('jpeg still'), bytes: 10, film_ms: 2000, source_pts_ms: 2433.333, film_pts_ms: 2033.333 });
  assert.deepEqual(stopped.timeline.source.codecs, codecs);
  assert.deepEqual(stopped.timeline.derivatives.find(entry => entry.role === 'mp4_copy').codecs, codecs);
  assert.doesNotMatch(JSON.stringify(stopped.timeline), /still\.jpg|takes/);
});

test('a still that cannot be written leaves the take intact and says why', async (t) => {
  const root = await folder(t);
  const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
  await installed(paths);
  const take = join(root, 'takes', 'short.mkv');
  const obs = fakeObs({ outputPath: take });
  const { host } = fakeHost(paths, obs);
  assert.equal((await startRecording({}, { paths, host })).ok, true);
  await mkdir(dirname(take), { recursive: true });
  await writeFile(take, 'mkv take');
  const late = { ...host, async still() { throw Object.assign(new Error('No video frame at or after that time'), { code: 'no_frame' }); } };
  const stopped = await stopRecording({ remux: false, still_at_ms: 60_000 }, { paths, host: late });
  assert.equal(stopped.ok, true);
  assert.equal(stopped.still, undefined);
  assert.match(stopped.still_note, /no video frame at or after still_at_ms/);
  assert.deepEqual(stopped.timeline.derivatives, []);
});

test('the start estimate takes the middle of the request and counts the frame time and half the round trip', () => {
  const start = estimateFilmStart({ sentUtc: 1_800_000_010_000, sentMono: 5_000_000_000n, gotMono: 5_040_000_000n }, 1200, 30);
  assert.equal(start.utc, new Date(1_800_000_010_000 + 20 - 1200).toISOString());
  assert.equal(start.monotonic_ns, String(5_020_000_000n - 1_200_000_000n));
  assert.equal(start.observed.monotonic_ns, '5020000000');
  assert.equal(start.observed.round_trip_ms, 40);
  assert.equal(start.uncertainty_ms, Math.ceil(20 + 1000 / 30));
  assert.equal(start.estimate, true);
  assert.match(start.note, /encoder delay/);
});

test('a clock identity is a random id kept in the recorder folder, never a machine name', async (t) => {
  const root = await folder(t);
  const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
  const host = { now: () => 1_800_000_000_000, monotonic: () => 3_600_000_000_000n };
  const first = await clockIdentity(paths, host);
  const again = await clockIdentity(paths, host);
  assert.match(first.host_id, /^[0-9a-f]{32}$/);
  assert.equal(again.host_id, first.host_id);
  assert.equal(first.monotonic_zero_utc, new Date(1_800_000_000_000 - 3_600_000).toISOString());
  await writeFile(join(root, 'host-id'), 'MY-PC\n');
  assert.notEqual((await clockIdentity(paths, host)).host_id, 'MY-PC');
});

test('the recorder and the runner starting together on an empty folder agree on one clock id', async (t) => {
  const base = await folder(t);
  const host = { now: () => 1_800_000_000_000, monotonic: () => 3_600_000_000_000n };
  for (let round = 0; round < 10; round++) {
    const root = join(base, `round-${round}`);
    const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
    // The recorder's clock and the runner's shared initializer, interleaved, as the two tools do on a first start.
    const ids = await Promise.all(Array.from({ length: 16 }, (_, i) => (i % 2
      ? clockIdentity(paths, host).then(clock => clock.host_id)
      : hostId({ env: { UEFN_RECORDER_DIR: root } }))));
    const persisted = (await readFile(join(root, 'host-id'), 'utf8')).trim();
    assert.match(persisted, /^[0-9a-f]{32}$/);
    assert.deepEqual(new Set(ids), new Set([persisted]), `round ${round}`);
  }
});

test('ffprobe output is read as the first presented frame, the stream start and the container duration', () => {
  const head = {
    frames: [{ best_effort_timestamp_time: '0.433333' }, { pts_time: '0.400000' }, { pts_time: 'N/A' }],
    streams: [{ start_time: '0.400000' }], format: { start_time: '0.377000', duration: '8.423000' },
  };
  // The tail's frames come in presentation order; the span ends where the last one's own duration ends.
  const tail = { frames: [{ pts_time: '1.320000', duration_time: '0.040000' }, { best_effort_timestamp_time: '1.360000', pkt_duration_time: '0.040000' }] };
  assert.deepEqual(readProbe(head, tail), {
    first_presented_pts_ms: 400, video_start_ms: 400, container_start_ms: 377, duration_ms: 8423, video_span_ms: [400, 1400],
  });
  // Without a measured end (no tail, or a final frame with no duration) the span is unknown, not the container duration.
  assert.equal(readProbe(head).video_span_ms, null);
  assert.equal(readProbe(head, { frames: [{ pts_time: '1.360000', duration_time: 'N/A' }] }).video_span_ms, null);
  assert.deepEqual(readProbe({ frames: [], streams: [{}], format: {} }), {
    first_presented_pts_ms: null, video_start_ms: null, container_start_ms: null, duration_ms: null, video_span_ms: null,
  });
  const copy = { sha256: 'b', bytes: 2, first_presented_pts_ms: null, video_start_ms: null, duration_ms: 10 };
  const line = takeTimeline(null, { sha256: 'a', bytes: 1, first_presented_pts_ms: 400, video_start_ms: 400, duration_ms: 20 }, copy);
  assert.equal(line.take_id, null);
  assert.equal(line.film_start, null);
  assert.equal(line.derivatives[0].source_offset_ms, null);
  assert.equal(line.derivatives[0].source_interval_ms, null);
});

test('a real take that starts 400 ms in keeps its timebase in the record and its copy maps a late frame back exactly', async (t) => {
  try {
    for (const bin of ['ffmpeg', 'ffprobe']) execFileSync(bin, ['-version']);
  } catch (err) {
    if (err.code === 'ENOENT') return t.skip('FFmpeg and ffprobe required');
    throw err;
  }
  const dir = await folder(t);
  const source = join(dir, 'take.mkv');
  const target = join(dir, 'take.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=25:duration=8',
    ...['300', '500', '700'].flatMap(f => ['-f', 'lavfi', '-i', `sine=f=${f}:d=8`]),
    '-map', '0:v', '-map', '1:a', '-map', '2:a', '-map', '3:a', '-c:v', 'mpeg4', '-c:a', 'aac', '-output_ts_offset', '0.4', source]);
  await remuxTake(source, target, ['mix', 'game', 'voice_in']);
  const describe = async path => ({ sha256: createHash('sha256').update(await readFile(path)).digest('hex'), bytes: (await stat(path)).size, ...await probeMedia(path) });
  const line = takeTimeline({ take_id: 'take-1' }, await describe(source), await describe(target));
  assert.equal(line.source.first_presented_pts_ms, 400);
  const [copy] = line.derivatives;
  assert.ok(Number.isFinite(copy.source_offset_ms) && copy.source_offset_ms > 0, JSON.stringify(copy));
  assert.equal(copy.source_interval_ms[0], 400);
  // The frame shown at 6.000 s of the MKV (frame 140) is found in the copy at 6.000 s minus the recorded offset.
  const frames = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'frame=pts_time', '-of', 'json', target], { encoding: 'utf8' })).frames;
  const late = Math.round(Number(frames[140].pts_time) * 1e6) / 1e3;
  assert.equal(Math.round((late + copy.source_offset_ms) * 1e3) / 1e3, 6000);
  assert.deepEqual(line.source.codecs, { video: { codec: 'mpeg4', pixel_format: 'yuv420p', width: 160, height: 90 }, audio: ['aac', 'aac', 'aac'] });
  assert.deepEqual(copy.codecs.audio, ['aac', 'aac', 'aac']);
  // A still asked for at 6.010 s of the MKV is the next frame, 6.040 s, and FFmpeg's own report of it is what is kept.
  const still = join(dir, 'take.still.jpg');
  assert.deepEqual(await exportStill(source, still, 6010), { pts_ms: 6040 });
  assert.deepEqual([...(await readFile(still)).subarray(0, 3)], [0xff, 0xd8, 0xff]);
  assert.deepEqual(await exportStill(source, join(dir, 'first.jpg'), 0), { pts_ms: 400 });
  await assert.rejects(exportStill(source, join(dir, 'late.jpg'), 60_000), { code: 'no_frame' });
});

test('a still frame time comes from showinfo\'s integer pts and time base, not its rounded pts_time', () => {
  const report = (pts, shown, base = '1/1000') => [
    `[Parsed_showinfo_1 @ 0x1] config in time_base: ${base}, frame_rate: 25/1`,
    '[Parsed_showinfo_1 @ 0x1] config out time_base: 0/0, frame_rate: 0/0',
    `[Parsed_showinfo_1 @ 0x1] n:   0 pts:${pts} pts_time:${shown}  duration:     40 duration_time:0.04`,
  ].join('\n');
  assert.equal(readShowinfo(report(12000040, '12000')), 12000040);
  assert.equal(readShowinfo(report(2433333, '2433.33', '1/1000000')), 2433.333);
  assert.equal(readShowinfo(report(900, '0.01', '1/90000')), 10);
  assert.equal(readShowinfo('[Parsed_showinfo_1 @ 0x1] config in time_base: 1/1000, frame_rate: 25/1'), null);
});

function needsFfmpeg(t) {
  try {
    for (const bin of ['ffmpeg', 'ffprobe']) execFileSync(bin, ['-version']);
    execFileSync('ffmpeg', ['-v', 'error', '-h', 'encoder=libx264']);
    return true;
  } catch (err) {
    if (err.code === 'ENOENT' || err.status) { t.skip('FFmpeg with libx264 and ffprobe required'); return false; }
    throw err;
  }
}

test('a still from a take whose container starts late is the frame asked for, and a long take keeps its exact frame time', async (t) => {
  if (!needsFfmpeg(t)) return;
  const dir = await folder(t);
  const make = (name, args) => { const path = join(dir, name); execFileSync('ffmpeg', ['-v', 'error', ...args, path]); return path; };
  for (const offset of [10, 5]) {
    // 25 fps H.264 with AAC that starts 23 ms before the video, as OBS writes it, the whole file moved to start late.
    const take = make(`start${offset}.mkv`, ['-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=25:duration=6', '-f', 'lavfi', '-i', 'sine=f=300:d=6',
      '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-output_ts_offset', String(offset)]);
    const start = offset * 1000;
    for (const [asked, frame] of [[start, start], [start + 10, start + 40], [start + 2000, start + 2000], [start + 5960, start + 5960]]) {
      assert.deepEqual(await exportStill(take, join(dir, `s${offset}-${asked}.jpg`), asked), { pts_ms: frame }, `offset ${offset}, asked ${asked}`);
    }
    await assert.rejects(exportStill(take, join(dir, `s${offset}-end.jpg`), start + 6000), { code: 'no_frame' });
  }
  // A take hours long: frames near 12,000 s on a 1/1000 time base. showinfo prints pts_time 12000 for pts 12000040.
  const long = make('long.mkv', ['-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=25:duration=4', '-vf', "setpts='if(eq(N,0),0,PTS+11998/TB)'",
    '-fps_mode', 'passthrough', '-c:v', 'libx264', '-pix_fmt', 'yuv420p']);
  assert.deepEqual(await exportStill(long, join(dir, 'long.jpg'), 12_000_001), { pts_ms: 12_000_040 });
});

test('a take whose sound outlasts its video records where the video ends, and no still is placed on the sound alone', async (t) => {
  if (!needsFfmpeg(t)) return;
  const dir = await folder(t);
  const source = join(dir, 'short.mkv');
  const target = join(dir, 'short.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=25:duration=1', '-f', 'lavfi', '-i', 'sine=f=300:d=3',
    '-map', '0:v', '-map', '1:a', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-output_ts_offset', '0.4', source]);
  execFileSync('ffmpeg', ['-v', 'error', '-i', source, '-map', '0', '-c', 'copy', '-movflags', '+faststart', target]);
  const mkv = await probeMedia(source);
  assert.deepEqual(mkv.video_span_ms, [400, 1400]);
  assert.ok(mkv.duration_ms > 3000, 'the container runs on with the sound');
  const mp4 = await probeMedia(target);
  const line = takeTimeline({ take_id: 'take-1' }, { sha256: 'a', bytes: 1, ...mkv }, { sha256: 'b', bytes: 2, ...mp4 });
  const [copy] = line.derivatives;
  // The copy's own video span, moved by the copy's offset, is the MKV's video span.
  assert.deepEqual(copy.video_span_ms.map(value => Math.round((value + copy.source_offset_ms) * 1e3) / 1e3), [400, 1400]);
  assert.ok(copy.source_interval_ms[1] > 3000, 'the copy covers the sound too');
  assert.deepEqual(await exportStill(source, join(dir, 'last.jpg'), 1360), { pts_ms: 1360 });
  await assert.rejects(exportStill(source, join(dir, 'tail.jpg'), 2000), { code: 'no_frame' });
});

test('only local stdio clients register the recorder tools, off until the playtest toolset is enabled', () => {
  const local = createUeFnMcpServer({ localClipInspection: true });
  const remote = createUeFnMcpServer({ toolsets: 'all' });
  for (const name of ['install_recorder', 'start_recording', 'stop_recording', 'recording_status']) {
    assert.equal(local._registeredTools[name].enabled, false, name);
    assert.equal(remote._registeredTools[name], undefined, name);
  }
});

test('exact window items match the whole trimmed title of one executable, never part of it', () => {
  const items = [
    { itemValue: `MyIsland - Unreal Editor for Fortnite:UnrealWindow:${UEFN}`, itemEnabled: true },
    { itemValue: `Output Log:UnrealWindow:${UEFN.toLowerCase()}`, itemEnabled: true },
    { itemValue: `Output Log  :UnrealWindow:${UEFN}`, itemEnabled: false },
    { itemValue: `Output Log:Qt691QWindowIcon:obs64.exe`, itemEnabled: true },
    { itemValue: `Island #3A Output Log:UnrealWindow:${UEFN}`, itemEnabled: true },
  ];
  assert.deepEqual(exactWindowItems(items, UEFN, ' Output Log ').map(item => item.value), [`Output Log:UnrealWindow:${UEFN.toLowerCase()}`]);
  assert.deepEqual(exactWindowItems(items, UEFN, 'Island : Output Log').map(item => item.title), ['Island : Output Log']);
  assert.deepEqual(exactWindowItems(items, UEFN, 'Output'), []);
  assert.deepEqual(exactWindowItems(items, UEFN, '  '), []);
  assert.deepEqual(exactWindowItems(items, UEFN, null), []);
  assert.deepEqual(exactWindowItems(null, UEFN, 'Output Log'), []);
});

test('a take held to an exact window records that window and its own sound, or refuses', async (t) => {
  const editor = `MyIsland - Unreal Editor for Fortnite:UnrealWindow:${UEFN}`;
  const log = `Output Log:UnrealWindow:${UEFN}`;
  const run = async ({ windows, audio = windows, title }) => {
    const root = await folder(t);
    const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
    await installed(paths);
    const obs = fakeObs({ handlers: () => ({
      GetInputPropertiesListPropertyItems: ({ inputName, propertyName }) => ({
        propertyItems: propertyName === 'window' ? (inputName === INPUTS.game ? audio : windows).map(itemValue => ({ itemValue, itemEnabled: true })) : deviceItems,
      }),
    }) });
    const { host } = fakeHost(paths, obs);
    const result = await startRecording({ source: 'uefn' }, { paths, host, take: { windowExactTitle: title } });
    return { result, obs };
  };

  // The fuzzy pick would take the editor window; the exact title takes the Output Log, for picture and sound.
  const held = await run({ windows: [editor, log], title: 'Output Log' });
  assert.equal(held.result.ok, true, JSON.stringify(held.result));
  assert.equal(held.result.window_title, 'Output Log');
  assert.deepEqual(named(held.obs, 'SetInputSettings').filter(entry => entry.inputSettings.window).map(entry => [entry.inputName, entry.inputSettings.window]),
    [[INPUTS.window, log], [INPUTS.game, log]]);

  const ambiguous = await run({ windows: [editor, log, `Output Log:UnrealWindow:${UEFN.toLowerCase()}`], title: 'Output Log' });
  assert.equal(ambiguous.result.code, 'window_ambiguous');
  assert.equal(named(ambiguous.obs, 'StartRecord').length, 0);

  const missing = await run({ windows: [editor], title: 'Output Log' });
  assert.equal(missing.result.code, 'window_not_found');

  // When the sound list does not have that window, no other window's sound is taken in its place.
  const silent = await run({ windows: [editor, log], audio: [editor], title: 'Output Log' });
  assert.equal(silent.result.code, 'app_audio_not_found');
  assert.equal(named(silent.obs, 'StartRecord').length, 0);
  assert.equal(named(silent.obs, 'SetInputSettings').filter(entry => entry.inputName === INPUTS.game).length, 0);
});

test('a clip-length copy is cut from the start of the take and the MKV keeps the whole take', async (t) => {
  const root = await folder(t);
  const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
  await installed(paths);
  const take = join(root, 'takes', 'take.mkv');
  const obs = fakeObs({ outputPath: take });
  const cuts = [];
  const { host } = fakeHost(paths, obs, { host: {
    async remux(source, target, order, options) { cuts.push({ order, options }); await writeFile(target, 'mp4 copy'); },
  } });
  assert.equal((await startRecording({}, { paths, host })).ok, true);
  await mkdir(dirname(take), { recursive: true });
  await writeFile(take, 'mkv take');
  const stopped = await stopRecording({}, { paths, host, copyDurationMs: 3000 });
  assert.equal(stopped.ok, true, JSON.stringify(stopped));
  assert.deepEqual(cuts, [{ order: ['mix', 'game', 'voice_in'], options: { durationMs: 3000 } }]);
  // stop_recording itself never cuts.
  assert.equal((await startRecording({}, { paths, host })).ok, true);
  assert.equal((await stopRecording({}, { paths, host })).ok, true);
  assert.equal(cuts[1].options, undefined);

  try {
    for (const bin of ['ffmpeg', 'ffprobe']) execFileSync(bin, ['-version']);
  } catch (err) {
    if (err.code === 'ENOENT') return t.skip('FFmpeg and ffprobe required');
    throw err;
  }
  const source = join(root, 'real.mkv');
  const target = join(root, 'real.mp4');
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=25:duration=8',
    ...['300', '500', '700'].flatMap(f => ['-f', 'lavfi', '-i', `sine=f=${f}:d=8`]),
    '-map', '0:v', '-map', '1:a', '-map', '2:a', '-map', '3:a', '-c:v', 'mpeg4', '-c:a', 'aac', '-output_ts_offset', '0.4', source]);
  const before = createHash('sha256').update(await readFile(source)).digest('hex');
  await remuxTake(source, target, ['mix', 'game', 'voice_in'], { durationMs: 3000 });
  const meta = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', target], { encoding: 'utf8' }));
  const seconds = Number(meta.format.duration);
  assert.ok(seconds >= 2.9 && seconds <= 3.05, String(seconds));
  assert.deepEqual(meta.streams.map(stream => stream.codec_type), ['video', 'audio', 'audio', 'audio']);
  assert.equal(createHash('sha256').update(await readFile(source)).digest('hex'), before);
});

test('stop_recording with a take_id stops only that take and leaves another one running untouched', async (t) => {
  const root = await folder(t);
  const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
  await installed(paths);
  const take = join(root, 'takes', 'take.mkv');
  const obs = fakeObs({ outputPath: take });
  const { host, log, isRunning } = fakeHost(paths, obs);
  const first = await startRecording({}, { paths, host });
  assert.equal(first.ok, true);
  // The first take is stopped by another call, and a new take starts before the clip's own stop.
  await mkdir(dirname(take), { recursive: true });
  await writeFile(take, 'mkv take');
  assert.equal((await stopRecording({ keep_open: true }, { paths, host })).ok, true);
  const second = await startRecording({}, { paths, host });
  assert.equal(second.ok, true);
  const stateBefore = await readFile(paths.state, 'utf8');

  const refused = await stopRecording({ take_id: first.take_id }, { paths, host });
  assert.equal(refused.code, 'take_mismatch');
  assert.equal(refused.take_id, second.take_id);
  assert.equal(obs.state.recording, true, 'the other take is still recording');
  assert.equal(isRunning(), true, 'the recorder was not closed');
  assert.equal(await readFile(paths.state, 'utf8'), stateBefore, 'the running take is still on record');
  assert.equal(named(obs, 'StopRecord').length, 1);
  assert.deepEqual(log.kills, []);

  const stopped = await stopRecording({ take_id: second.take_id }, { paths, host });
  assert.equal(stopped.ok, true, JSON.stringify(stopped));
  assert.equal(stopped.take_id, second.take_id);
  assert.equal(obs.state.recording, false);
});

test('a refused take_id stop keeps the running take\'s max_minutes limit', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const root = await folder(t);
  const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
  await installed(paths);
  const take = join(root, 'takes', 'take.mkv');
  const obs = fakeObs({ outputPath: take });
  const { host } = fakeHost(paths, obs);
  const deps = { paths, host };
  const first = await startRecording({}, deps);
  await mkdir(dirname(take), { recursive: true });
  await writeFile(take, 'mkv take');
  assert.equal((await stopRecording({ keep_open: true }, deps)).ok, true);
  const second = await startRecording({ max_minutes: 1 }, deps);
  assert.equal(second.ok, true);
  assert.equal((await stopRecording({ take_id: first.take_id }, deps)).code, 'take_mismatch');
  const turn = () => new Promise(r => setImmediate(r));
  t.mock.timers.tick(60_000);
  const stoppedAtLimit = async () => (await recordingStatus({}, deps)).last_take?.take_id === second.take_id;
  for (let i = 0; i < 20_000 && !(await stoppedAtLimit()); i++) await turn();
  assert.equal(obs.state.recording, false, 'the second take still stopped at its own limit');
  assert.ok(await stoppedAtLimit(), 'the second take is kept as last_take');
});

/** True once no recorder call holds the lock: the newest lock number has its done file. */
async function lockFree(paths) {
  const names = await readdir(paths.locks).catch(() => []);
  const top = names.filter(name => name.endsWith('.lock')).sort().at(-1);
  return !top || names.includes(top.replace(/\.lock$/, '.done'));
}

test('two clients sharing the recorder cannot run a stop and a stop or start at the same time', async (t) => {
  const root = await folder(t);
  const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
  await installed(paths);
  const take = join(root, 'takes', 'take.mkv');
  let hold = null;
  const obs = fakeObs({ outputPath: take, handlers: state => ({
    async GetRecordStatus() {
      if (hold) { const gate = hold; hold = null; await gate; }
      return { outputActive: state.recording, outputDuration: state.recording ? 1500 : 0, outputBytes: state.recording ? 4096 : 0 };
    },
  }) });
  // Two client processes on one PC: same recorder folder and recorder process, different process ids.
  const { host, log } = fakeHost(paths, obs, { host: { pid: 101, alive: () => true } });
  const other = { ...host, pid: 202 };
  const first = await startRecording({}, { paths, host });
  assert.equal(first.ok, true);
  await mkdir(dirname(take), { recursive: true });
  await writeFile(take, 'mkv take');

  // The first client's stop is held at its first status read, inside the lock, after it read take A's state.
  let open;
  hold = new Promise(resolve => { open = resolve; });
  const stopping = stopRecording({ take_id: first.take_id }, { paths, host });
  for (let i = 0; i < 20_000 && hold; i++) await new Promise(r => setImmediate(r));
  assert.equal(hold, null, 'the first stop reached its status read');

  // The other client can neither stop take A nor start take B meanwhile.
  const otherStop = await stopRecording({ keep_open: true }, { paths, host: other });
  assert.equal(otherStop.code, 'recorder_busy');
  assert.deepEqual({ pid: otherStop.holder.pid, op: otherStop.holder.op }, { pid: 101, op: 'stop_recording' });
  const otherStart = await startRecording({}, { paths, host: other });
  assert.equal(otherStart.code, 'recorder_busy');
  assert.equal(named(obs, 'StopRecord').length, 0);
  assert.equal(named(obs, 'StartRecord').length, 1);

  open();
  const stopped = await stopping;
  assert.equal(stopped.ok, true, JSON.stringify(stopped));
  assert.equal(stopped.take_id, first.take_id);
  assert.equal(named(obs, 'StopRecord').length, 1);
  assert.equal(log.kills.length, 1, 'the first stop closed the recorder it was asked to close');

  // Once the first call is done, the other client gets the recorder.
  const second = await startRecording({}, { paths, host: other });
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.notEqual(second.take_id, first.take_id);
  assert.equal(await lockFree(paths), true);
});

test('a time limit stops only the take that set it, never a take another client started later', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const root = await folder(t);
  const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
  await installed(paths);
  const obs = fakeObs({ outputPath: join(root, 'takes', 'take.mkv') });
  const { host, log, isRunning } = fakeHost(paths, obs, { host: { pid: 101, alive: () => true } });
  const deps = { paths, host };
  const first = await startRecording({ max_minutes: 1 }, deps);
  assert.equal(first.ok, true);
  // Another client process stopped take A and started take B. Its own module has its own timer, so this client's
  // timer for A is still armed: only the recorder and the shared state show the change.
  const state = JSON.parse(await readFile(paths.state, 'utf8'));
  await writeFile(paths.state, JSON.stringify({ ...state, take: { ...state.take, take_id: '00000000-0000-4000-8000-00000000000b' } }));
  const stateBefore = await readFile(paths.state, 'utf8');
  const reads = named(obs, 'GetRecordStatus').length;
  t.mock.timers.tick(60_000);
  const turn = () => new Promise(r => setImmediate(r));
  for (let i = 0; i < 20_000 && named(obs, 'GetRecordStatus').length === reads; i++) await turn();
  for (let i = 0; i < 20_000 && !(await lockFree(paths)); i++) await turn();
  assert.ok(named(obs, 'GetRecordStatus').length > reads, 'the time limit fired');
  assert.equal(obs.state.recording, true, 'take B is still recording');
  assert.equal(named(obs, 'StopRecord').length, 0);
  assert.equal(isRunning(), true);
  assert.deepEqual(log.kills, []);
  assert.equal(await readFile(paths.state, 'utf8'), stateBefore);
});

test('a stop that names a take when nothing is recording, or an idle-only close during a take, changes nothing', async (t) => {
  const root = await folder(t);
  const paths = recorderPaths({ UEFN_RECORDER_DIR: root });
  await installed(paths);
  const take = join(root, 'takes', 'take.mkv');
  const obs = fakeObs({ outputPath: take });
  const { host, log, isRunning } = fakeHost(paths, obs);
  const deps = { paths, host };
  const first = await startRecording({}, deps);

  const idle = await stopRecording({ keep_open: false, idle_only: true }, deps);
  assert.equal(idle.code, 'already_recording');
  assert.equal(idle.take_id, first.take_id);
  assert.equal(obs.state.recording, true);
  assert.equal(isRunning(), true);

  // Take A was stopped by another call that kept the recorder open.
  obs.state.recording = false;
  const stateBefore = await readFile(paths.state, 'utf8');
  const gone = await stopRecording({ take_id: first.take_id, keep_open: false }, deps);
  assert.equal(gone.code, 'not_recording');
  assert.equal(isRunning(), true, 'the recorder another call kept open is left open');
  assert.deepEqual(log.kills, []);
  assert.equal(await readFile(paths.state, 'utf8'), stateBefore);
  assert.equal(named(obs, 'StopRecord').length, 0);
});
