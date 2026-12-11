// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Reads the summary of an editor (uncooked) Unreal package without an editor:
// object versions, custom versions, package name and package flags. It answers
// two questions a port between stock Unreal and UEFN depends on:
//   1. was the package saved by an engine newer than the destination can load?
//   2. is the package Private (PKG_NotExternallyReferenceable)?
// "Newer" is judged against a reference package the destination project
// already loads, or explicit limits, never against numbers baked in here:
// they change with every release.
//
// Layout (UE5 object version 1012 to 1018): tag, legacy version, UE3, UE4, UE5
// and licensee versions; from 1016 a 20-byte saved hash and the header size;
// the custom version list; the header size before 1016; the package name; the
// package flags. A newer layout is read the same way and reported with
// layout_verified false; if the fields do not make sense the file is
// "unreadable", which fails the check.
import { createHash } from 'node:crypto';

export const PACKAGE_TAG = 0x9E2A83C1;
export const PKG_NOT_EXTERNALLY_REFERENCEABLE = 0x00000800;
export const PKG_FILTER_EDITOR_ONLY = 0x80000000;
const VERIFIED_UE5 = [1012, 1018];
/** Custom version streams worth naming. GUIDs print as four little-endian words. */
export const KNOWN_STREAMS = Object.freeze({
  '601D1886-AC644F84-AA16D3DE-0DEAC7D6': 'FortniteMain',
  '697DD581-E64F41AB-AA4A51EC-BEB7B628': 'UE5MainStream',
  'D89B5E42-24BD4D46-8412ACA8-DF641779': 'UE5ReleaseStream',
  'E7086368-6B234C58-84391B70-16265E91': 'FortniteRelease',
});

function fail(code) { const error = new Error(code); error.unreadable = true; return error; }

export function parsePackageHeader(bytes) {
  const b = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const need = (p, n) => { if (p < 0 || p + n > b.length) throw fail('truncated_package'); };
  need(0, 24);
  if (b.readUInt32LE(0) !== PACKAGE_TAG) throw fail('not_an_unreal_package');
  const legacy = b.readInt32LE(4), ue4 = b.readInt32LE(12), ue5 = b.readInt32LE(16), licensee = b.readInt32LE(20);
  if (legacy > -8) throw fail('package_format_too_old');
  if (ue5 < VERIFIED_UE5[0] || ue5 > 100000) throw fail('unsupported_object_version');
  let p = 24;
  if (ue5 >= 1016) p += 24; // saved hash (20) + header size (4)
  need(p, 4);
  const count = b.readInt32LE(p); p += 4;
  if (count < 0 || count > 1000) throw fail('unexpected_custom_version_count');
  need(p, count * 20);
  const custom_versions = [];
  for (let i = 0; i < count; i++, p += 20) {
    const guid = [0, 4, 8, 12].map(o => b.readUInt32LE(p + o).toString(16).toUpperCase().padStart(8, '0')).join('-');
    custom_versions.push({ guid, ...(KNOWN_STREAMS[guid] ? { name: KNOWN_STREAMS[guid] } : {}), version: b.readInt32LE(p + 16) });
  }
  if (ue5 < 1016) p += 4;
  need(p, 4);
  const length = b.readInt32LE(p); p += 4;
  if (length === 0 || length < -1024 || length > 1024) throw fail('unexpected_package_name_length');
  const size = length > 0 ? length : -length * 2;
  need(p, size + 4);
  const package_name = length > 0 ? b.toString('latin1', p, p + size - 1) : b.toString('utf16le', p, p + size - 2);
  p += size;
  if (!/^\/[\x20-\x7E]{1,1000}$/.test(package_name)) throw fail('unexpected_package_name');
  const flags = b.readUInt32LE(p);
  return {
    object_versions: { ue4, ue5, licensee }, custom_versions, package_name,
    flags_hex: '0x' + flags.toString(16).padStart(8, '0'),
    private: Boolean(flags & PKG_NOT_EXTERNALLY_REFERENCEABLE),
    editor_only_filtered: Boolean(flags & PKG_FILTER_EDITOR_ONLY),
    layout_verified: ue5 >= VERIFIED_UE5[0] && ue5 <= VERIFIED_UE5[1],
  };
}

/** Limits from a reference header plus explicit overrides ({"FortniteMain": 271} or a GUID key). */
export function versionLimits(reference, explicit = {}) {
  const limits = { ...(reference ? { ue4: reference.object_versions.ue4, ue5: reference.object_versions.ue5 } : {}) };
  for (const row of reference?.custom_versions || []) limits[row.guid] = row.version;
  for (const [key, value] of Object.entries(explicit)) {
    const guid = Object.entries(KNOWN_STREAMS).find(([, label]) => label === key)?.[0] || key;
    limits[guid] = value;
  }
  return limits;
}

/** One file's verdict. `problems` empty means it passed every check that was asked for. */
export function checkPackageHeader(bytes, { limits = {}, requirePrivate = false, expectRoot } = {}) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  let header;
  try { header = parsePackageHeader(bytes); } catch (error) {
    if (!error.unreadable) throw error;
    return { ok: false, sha256, problems: [{ code: 'unreadable', detail: error.message }], warnings: [] };
  }
  const problems = [];
  for (const key of ['ue4', 'ue5']) if (limits[key] !== undefined && header.object_versions[key] > limits[key]) problems.push({ code: 'saved_by_newer_engine', stream: key, version: header.object_versions[key], limit: limits[key] });
  const unknown = [];
  for (const row of header.custom_versions) {
    const limit = limits[row.guid];
    if (limit === undefined) { unknown.push(row.name || row.guid); continue; }
    if (row.version > limit) problems.push({ code: 'saved_by_newer_engine', stream: row.name || row.guid, version: row.version, limit });
  }
  if (requirePrivate && !header.private) problems.push({ code: 'not_private', detail: 'PKG_NotExternallyReferenceable is not set' });
  if (header.editor_only_filtered) problems.push({ code: 'cooked_or_filtered_package' });
  if (expectRoot && !header.package_name.startsWith(expectRoot.replace(/\/?$/, '/'))) problems.push({ code: 'unexpected_mount_root', package_name: header.package_name, expected: expectRoot });
  const warnings = header.layout_verified ? [] : [{ code: 'layout_not_verified', detail: `object version ${header.object_versions.ue5} is newer than the layouts this reader was checked against` }];
  return { ok: problems.length === 0, sha256, ...header, custom_versions: header.custom_versions.filter(row => row.name), custom_version_count: header.custom_versions.length, streams_without_limit: unknown.length, problems, warnings };
}
