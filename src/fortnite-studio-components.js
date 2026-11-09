// CLIENT doctor check fortnite-studio-components (FORT-1152398).
// Read-only. Reads the Epic launcher log and Fortnite_Studio manifest .item
// files. Does not edit, move, or delete launcher, manifest, or install files.
// The repair playbook stays hosted: get_skill('fortnite-studio-components').

import { closeSync, fstatSync, openSync, readSync, readdirSync, statSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

export const CHECK_NAME = 'fortnite-studio-components';
export const TICKET = 'FORT-1152398';
export const SKILL_POINTER = "get_skill('fortnite-studio-components')";
export const SYMPTOM = 'Failed to open descriptor file FortniteGame.uproject';
export const SCRIPT_REL = 'skills/uefn-epic-update-troubleshooting/scripts/Get-FortniteStudioComponents.ps1';
export const DEFAULT_TAIL = 20_000;
export const MAX_TAIL = 200_000;
export const MAX_LOG_BYTES = 8 * 1024 * 1024;
const STUDIO_APP = 'Fortnite_Studio';
const STUDIO_TOKEN = /(?:^|[^A-Za-z0-9_])Fortnite_Studio(?![A-Za-z0-9_])/;
const DROP_RE = /dropped\s+\d+\s+stale\s+DesiredComponents/i;
const EMPTY_DEFAULT_RE = /using default components:\s*(?:\[\s*\])?\s*$/i;

export function defaultPaths({ userProfile = '', programData = 'C:\\ProgramData' } = {}) {
  const root = programData || 'C:\\ProgramData';
  return {
    manifestDir: path.win32.join(root, 'Epic', 'EpicGamesLauncher', 'Data', 'Manifests'),
    launcherLog: userProfile
      ? path.win32.join(userProfile, 'AppData', 'Local', 'EpicGamesLauncher', 'Saved', 'Logs', 'EpicGamesLauncher.log')
      : '',
  };
}

function badPath(value) {
  return typeof value !== 'string' || /[\r\n\0]/.test(value);
}

export function resolveCheckPaths(opts = {}) {
  const useDefaults = opts.useDefaults === true;
  const defaults = useDefaults
    ? defaultPaths({
      userProfile: opts.userProfile || '',
      programData: opts.programData || 'C:\\ProgramData',
    })
    : { manifestDir: '', launcherLog: '' };
  return {
    manifestDir: opts.manifestDir ? opts.manifestDir : defaults.manifestDir,
    launcherLog: opts.launcherLog ? opts.launcherLog : defaults.launcherLog,
    tail: opts.tail == null || opts.tail === '' ? DEFAULT_TAIL : opts.tail,
  };
}

function base(extra) {
  return {
    check: CHECK_NAME,
    ticket: TICKET,
    skill: SKILL_POINTER,
    readOnly: true,
    writesFiles: false,
    stopsProcesses: false,
    ...extra,
  };
}

function skip(detail, evidence) {
  return base({ status: 'skip', detail, ...evidence });
}

function componentsState(item) {
  if (!Object.prototype.hasOwnProperty.call(item, 'InstallComponents')) return 'absent';
  const value = item.InstallComponents;
  if (value == null) return 'empty';
  if (Array.isArray(value)) return value.length === 0 ? 'empty' : 'present';
  if (typeof value === 'string') return value.trim() === '' || value.trim() === '[]' ? 'empty' : 'present';
  return 'present';
}

function componentCount(item, state) {
  if (state !== 'present' || !Array.isArray(item.InstallComponents)) return state === 'present' ? 1 : 0;
  return item.InstallComponents.length;
}

function hashEmpty(item) {
  if (!Object.prototype.hasOwnProperty.call(item, 'ManifestHash')) return true;
  const value = item.ManifestHash;
  return value == null || (typeof value === 'string' && value.trim() === '');
}

function incomplete(item) {
  return item.bIsIncompleteInstall === true || item.bIsIncompleteInstall === 'true';
}

function decodeItem(buf) {
  if (!buf || buf.length === 0) return { kind: 'empty' };
  let nonzero = false;
  for (let i = 0; i < buf.length; i++) {
    if (buf[i] !== 0) { nonzero = true; break; }
  }
  if (!nonzero) return { kind: 'null-filled' };
  let end = buf.length;
  while (end > 0 && buf[end - 1] === 0) end--;
  let text = buf.subarray(0, end).toString('utf8');
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  return { kind: 'text', text };
}

function readItem(file, io, counts) {
  let buf;
  try {
    buf = io.readFile(file);
  } catch {
    counts.unreadable += 1;
    return null;
  }
  if (!Buffer.isBuffer(buf)) buf = Buffer.from(String(buf));
  const decoded = decodeItem(buf);
  if (decoded.kind === 'null-filled' || decoded.kind === 'empty') {
    counts.nullFilled += 1;
    return null;
  }
  try {
    const item = JSON.parse(decoded.text);
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      counts.unparseable += 1;
      return null;
    }
    return item;
  } catch {
    counts.unparseable += 1;
    return null;
  }
}

function safeName(name) {
  return Boolean(name) && !name.includes('..') && !/[\\/]/.test(name) && name.toLowerCase().endsWith('.item');
}

function listItems(dir, io, counts) {
  let described;
  try {
    described = io.stat(dir);
  } catch (err) {
    const code = err && err.code;
    return { found: false, files: [], error: code === 'ENOENT' || code === 'ENOTDIR' ? 'not-found' : 'unreadable' };
  }
  if (described.isFile()) {
    return { found: true, files: [dir], file: true };
  }
  if (!described.isDirectory()) return { found: false, files: [], error: 'not-found' };
  let names;
  try {
    names = io.listDir(dir);
  } catch {
    return { found: true, files: [], error: 'unreadable' };
  }
  const files = [];
  for (const name of names) {
    if (!safeName(name)) continue;
    files.push(path.join(dir, name));
  }
  counts.itemsListed = files.length;
  return { found: true, files, error: null };
}

function summarizeManifest(manifestDir, io) {
  const counts = { itemsListed: 0, itemsRead: 0, unreadable: 0, unparseable: 0, nullFilled: 0 };
  if (!manifestDir) {
    return { checked: false, found: false, error: 'not-provided', studios: [], ...counts };
  }
  if (badPath(manifestDir)) {
    return { checked: true, found: false, error: 'bad-path', studios: [], ...counts };
  }
  const listed = listItems(manifestDir, io, counts);
  if (!listed.found) {
    return { checked: true, found: false, error: listed.error, studios: [], ...counts };
  }
  const studios = [];
  for (const file of listed.files) {
    const item = readItem(file, io, counts);
    if (!item) continue;
    counts.itemsRead += 1;
    if (item.AppName !== STUDIO_APP) continue;
    const state = componentsState(item);
    studios.push({
      componentsState: state,
      componentCount: componentCount(item, state),
      manifestHashEmpty: hashEmpty(item),
      incomplete: incomplete(item),
    });
  }
  return { checked: true, found: true, error: listed.error, studios, ...counts };
}

function analyzeLines(lines) {
  let dropped = false;
  let emptyDefault = false;
  let matched = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!STUDIO_TOKEN.test(line) || !DROP_RE.test(line)) continue;
    dropped = true;
    const end = Math.min(lines.length, i + 6);
    for (let j = i; j < end; j++) {
      if (EMPTY_DEFAULT_RE.test(lines[j])) {
        emptyDefault = true;
        matched = true;
        break;
      }
    }
  }
  return { dropped, emptyDefault, matched };
}

function summarizeLog(launcherLog, tail, io) {
  if (!launcherLog) {
    return { checked: false, found: false, error: 'not-provided', dropped: false, emptyDefault: false, matched: false };
  }
  if (badPath(launcherLog)) {
    return { checked: true, found: false, error: 'bad-path', dropped: false, emptyDefault: false, matched: false };
  }
  let text = '';
  let partial = false;
  try {
    const read = io.readLog(launcherLog);
    text = read.text;
    partial = read.partial;
  } catch (err) {
    const code = err && err.code;
    return {
      checked: true,
      found: false,
      error: code === 'ENOENT' || code === 'ENOTDIR' ? 'not-found' : 'unreadable',
      dropped: false,
      emptyDefault: false,
      matched: false,
    };
  }
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  if (partial) {
    const nl = text.indexOf('\n');
    text = nl === -1 ? '' : text.slice(nl + 1);
  }
  let lines = text.split(/\r?\n/);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  if (lines.length > tail) lines = lines.slice(lines.length - tail);
  const hit = analyzeLines(lines);
  return { checked: true, found: true, error: null, ...hit };
}

function logClause(log) {
  if (!log.checked || log.error === 'not-provided') return ' The launcher log was not provided.';
  if (!log.found) return ' The launcher log was not found.';
  if (log.matched) {
    return ' The launcher log shows Fortnite_Studio dropped stale DesiredComponents and using default components is empty.';
  }
  return ' The scanned launcher log does not show that drop.';
}

function failDetail(studio, log) {
  const hash = studio && studio.manifestHashEmpty ? ' ManifestHash is empty.' : '';
  const manifestSentence = studio && studio.componentsState === 'absent'
    ? 'The launcher manifest .item does not list InstallComponents.'
    : 'The launcher manifest .item has an empty InstallComponents list.';
  return `UEFN (Fortnite_Studio) is installed with no components (${TICKET}). ${manifestSentence}${hash}${logClause(log)} UEFN fails with ${SYMPTOM}. Playbook: ${SKILL_POINTER}.`;
}

function chooseStudio(studios) {
  const complete = studios.filter((s) => !s.incomplete);
  const pool = complete.length ? complete : studios;
  const present = pool.filter((s) => s.componentsState === 'present');
  if (present.length) {
    const best = present.reduce((a, b) => (b.componentCount > a.componentCount ? b : a));
    return { kind: 'present', studio: best };
  }
  if (studios.length && studios.every((s) => s.incomplete)) {
    return { kind: 'incomplete', studio: studios[0] };
  }
  const empty = pool.filter((s) => s.componentsState === 'empty');
  if (empty.length) return { kind: 'empty', studio: empty[0] };
  const absent = pool.filter((s) => s.componentsState === 'absent');
  if (absent.length) return { kind: 'absent', studio: absent[0] };
  return { kind: 'none', studio: null };
}

function manifestEvidence(manifest) {
  return {
    manifest: {
      checked: manifest.checked,
      found: manifest.found,
      error: manifest.error,
      studioCount: manifest.studios.length,
      itemsRead: manifest.itemsRead,
      unreadable: manifest.unreadable,
      unparseable: manifest.unparseable,
      nullFilled: manifest.nullFilled,
    },
  };
}

function logEvidence(log) {
  return {
    log: {
      checked: log.checked,
      found: log.found,
      error: log.error,
      dropped: log.dropped,
      emptyDefault: log.emptyDefault,
      matched: log.matched,
    },
  };
}

/**
 * Inspect a launcher manifest directory and launcher log.
 * `opts.manifestDir` / `opts.launcherLog` are explicit paths (tests, overrides).
 * Set `opts.useDefaults` to fill the standard Windows launcher locations.
 * Never writes. Missing paths return status "skip".
 */
export function inspectFortniteStudioComponents(opts = {}) {
  const paths = resolveCheckPaths(opts);
  if (badPath(paths.manifestDir) || badPath(paths.launcherLog)) {
    return skip('A launcher path was not a single-line path. Skipped.', {
      manifest: { checked: false, found: false, error: 'bad-path', studioCount: 0 },
      log: { checked: false, found: false, error: 'bad-path', matched: false },
    });
  }
  const tail = paths.tail;
  if (!Number.isInteger(tail) || tail < 1 || tail > MAX_TAIL) {
    return skip(`tail must be an integer from 1 to ${MAX_TAIL}. Skipped.`, {
      manifest: { checked: false, found: false, error: 'bad-tail', studioCount: 0 },
      log: { checked: false, found: false, error: 'bad-tail', matched: false },
    });
  }
  const io = opts.io || defaultIo();
  const manifest = summarizeManifest(paths.manifestDir, io);
  const log = summarizeLog(paths.launcherLog, tail, io);
  const evidence = { ...manifestEvidence(manifest), ...logEvidence(log) };
  const choice = chooseStudio(manifest.studios);

  if (choice.kind === 'present') {
    const n = choice.studio.componentCount;
    const noun = n === 1 ? 'component' : 'components';
    return base({
      status: 'ok',
      detail: `Fortnite_Studio manifest lists ${n} install ${noun}.`,
      ...evidence,
    });
  }
  if (choice.kind === 'empty') {
    return base({ status: 'fail', detail: failDetail(choice.studio, log), ...evidence });
  }
  if (choice.kind === 'absent' && choice.studio.manifestHashEmpty && log.matched) {
    return base({ status: 'fail', detail: failDetail(choice.studio, log), ...evidence });
  }
  if (choice.kind === 'incomplete') {
    return skip(
      'Fortnite_Studio is marked an incomplete install. This check does not treat that as the empty-component failure. Skipped.',
      evidence,
    );
  }
  if (log.matched && choice.kind === 'none') {
    return base({
      status: 'warn',
      detail: `The launcher log shows Fortnite_Studio dropped stale DesiredComponents and using default components is empty, but no Fortnite_Studio .item with an empty InstallComponents list was found. UEFN can fail with ${SYMPTOM} (${TICKET}). Playbook: ${SKILL_POINTER}.`,
      ...evidence,
    });
  }
  if (manifest.error === 'unreadable' && !log.matched) {
    return skip('Launcher manifest directory could not be read. Skipped.', evidence);
  }
  if (!manifest.checked && !log.checked) {
    return skip('Launcher manifest directory and launcher log were not provided. Skipped.', evidence);
  }
  if (!manifest.found && !log.found) {
    return skip('Launcher manifest directory and launcher log were not found. Skipped.', evidence);
  }
  if (manifest.found && manifest.studios.length === 0 && manifest.unreadable > 0 && manifest.itemsRead === 0) {
    return skip('Launcher manifest .item files could not be read. Skipped.', evidence);
  }
  if (!manifest.found && log.found && !log.matched) {
    return skip('Launcher manifest directory was not found. The scanned launcher log does not show an empty Fortnite_Studio component install. Skipped.', evidence);
  }
  if (manifest.found && manifest.studios.length === 0) {
    return skip('No Fortnite_Studio manifest .item in the launcher manifest directory. Skipped.', evidence);
  }
  if (choice.kind === 'absent') {
    return skip('Fortnite_Studio manifest does not list InstallComponents. Empty-component signature not confirmed. Skipped.', evidence);
  }
  return skip('Fortnite_Studio empty-component signature not confirmed. Skipped.', evidence);
}

function defaultIo() {
  return {
    stat: statSync,
    listDir(dir) {
      return readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => entry.name);
    },
    readFile(file) {
      const fd = openSync(file, 'r');
      try {
        const size = fstatSync(fd).size;
        const buf = Buffer.alloc(size);
        let off = 0;
        while (off < size) {
          const n = readSync(fd, buf, off, size - off, off);
          if (n <= 0) break;
          off += n;
        }
        return buf.subarray(0, off);
      } finally {
        closeSync(fd);
      }
    },
    readLog(file) {
      const fd = openSync(file, 'r');
      try {
        const size = fstatSync(fd).size;
        const start = size > MAX_LOG_BYTES ? size - MAX_LOG_BYTES : 0;
        const len = size - start;
        const buf = Buffer.alloc(len);
        let off = 0;
        while (off < len) {
          const n = readSync(fd, buf, off, len - off, start + off);
          if (n <= 0) break;
          off += n;
        }
        return { text: buf.subarray(0, off).toString('utf8'), partial: start > 0 };
      } finally {
        closeSync(fd);
      }
    },
  };
}

function parseArgs(argv) {
  const opts = { useDefaults: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => {
      const value = argv[i + 1];
      if (value == null || value.startsWith('--')) throw new Error(`missing value for ${arg}`);
      i += 1;
      return value;
    };
    if (arg === '--manifest-dir') opts.manifestDir = next();
    else if (arg === '--launcher-log') opts.launcherLog = next();
    else if (arg === '--user-profile') opts.userProfile = next();
    else if (arg === '--program-data') opts.programData = next();
    else if (arg === '--tail') opts.tail = Number(next());
    else if (arg === '--use-defaults') opts.useDefaults = true;
    else if (arg === '--json') opts.json = true;
    else throw new Error(`unknown argument ${arg}`);
  }
  if (opts.manifestDir == null && opts.launcherLog == null) opts.useDefaults = true;
  return opts;
}

function main(argv) {
  try {
    const opts = parseArgs(argv);
    const result = inspectFortniteStudioComponents(opts);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exit(result.status === 'fail' ? 3 : result.status === 'warn' ? 2 : 0);
  } catch (err) {
    const result = skip(err.message || 'fortnite-studio-components could not start. Skipped.');
    process.stdout.write(`${JSON.stringify(result)}\n`);
    process.exit(1);
  }
}

const invokedDirectly = process.argv[1]
  && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) main(process.argv.slice(2));
