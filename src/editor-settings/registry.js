// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Capability registry for editor_settings_*. Only settings listed here are
// writable. Reflected discovery (editor_settings_list discover=true) may show
// more properties, but every discovered property is read-only until it has
// been verified and added here.
//
// Each entry records what has actually been verified and on which UEFN
// version. Do not widen verified_versions without testing on that version.

export const DEFAULT_INI_FILE = 'EditorPerProjectUserSettings.ini';
export const DEFAULT_INI_RELATIVE = 'UnrealEditorFortnite/Saved/Config/WindowsEditor/EditorPerProjectUserSettings.ini';

/** Support levels for one path (live read, live apply, INI patch). */
export const SUPPORT = Object.freeze({
  verified: 'verified',
  experimental: 'experimental',
  unsupported: 'unsupported',
});

export const EDITOR_SETTINGS = Object.freeze([
  Object.freeze({
    id: 'autosave.periodic',
    property: 'bAutoSaveEnable',
    class_path: '/Script/UnrealEd.EditorLoadingSavingSettings',
    section: '/Script/UnrealEd.EditorLoadingSavingSettings',
    ini_file: DEFAULT_INI_FILE,
    type: 'bool',
    category: 'loading-saving',
    label: 'Enable periodic autosave',
    description:
      'Periodic editor autosave of dirty packages. Turning it off does not stop packages from being marked dirty when a level loads, and explicit saves still work.',
    engine_default: true,
    engine_default_source: 'stock Unreal Engine editor default; not verified for UEFN',
    verified_versions: Object.freeze(['42.40']),
    writable: true,
    live_read: SUPPORT.verified,
    live_apply: SUPPORT.verified,
    ini_patch: SUPPORT.verified,
    restart: 'INI patch: read at the next editor start. Live apply changes the running editor only and is not persisted.',
    notes:
      'Live read/write uses unreal.get_default_object(unreal.load_class(None, class_path)) with the reflected name bAutoSaveEnable. The direct Python class and snake_case guesses were not available, and save_config was not available on the object, so persistence goes through the closed-editor INI patch.',
  }),
  Object.freeze({
    id: 'testing.save_on_launch',
    property: 'bAutoSaveOnLaunch',
    class_path: '/Script/ValkyrieEditor.ValkyrieEditorConfig',
    section: '/Script/ValkyrieEditor.ValkyrieEditorConfig',
    ini_file: DEFAULT_INI_FILE,
    type: 'bool',
    category: 'testing',
    label: 'Save on launch session',
    description:
      'Save-on-launch preference used when starting a test session. Its exact behavior is untested: do not assume that turning it off skips saves the editor requires before a session can launch, or that unsaved changes reach the client.',
    engine_default: null,
    engine_default_source: 'not documented',
    verified_versions: Object.freeze(['42.40']),
    writable: true,
    live_read: SUPPORT.experimental,
    live_apply: SUPPORT.experimental,
    ini_patch: SUPPORT.verified,
    restart: 'INI patch: read at the next editor start. Live apply is experimental and not persisted.',
    notes:
      'Section and key observed in the UEFN 42.40 user INI. Live setters on the Valkyrie config object are unverified: live apply needs allow_experimental_live and is checked by readback only.',
  }),
  Object.freeze({
    id: 'testing.auto_launch_client',
    property: 'bAutomaticallyLaunchClientWhenTesting',
    class_path: '/Script/ValkyrieEditor.ValkyrieEditorConfig',
    section: '/Script/ValkyrieEditor.ValkyrieEditorConfig',
    ini_file: DEFAULT_INI_FILE,
    type: 'bool',
    category: 'testing',
    label: 'Automatically launch client when testing',
    description:
      'Whether starting a test session launches the Fortnite client automatically. This is client launching only; it says nothing about whether the session then connects or starts.',
    engine_default: null,
    engine_default_source: 'not documented',
    verified_versions: Object.freeze(['42.40']),
    writable: true,
    live_read: SUPPORT.experimental,
    live_apply: SUPPORT.experimental,
    ini_patch: SUPPORT.verified,
    restart: 'INI patch: read at the next editor start. Live apply is experimental and not persisted.',
    notes:
      'Section and key observed in the UEFN 42.40 user INI. Live setters on the Valkyrie config object are unverified: live apply needs allow_experimental_live and is checked by readback only.',
  }),
]);

export const CATEGORIES = Object.freeze([...new Set(EDITOR_SETTINGS.map((s) => s.category))]);

/** Python attribute name UE generates for a reflected property (bFooBar -> foo_bar). */
export function pythonNameFor(property) {
  let p = String(property || '');
  if (/^b[A-Z]/.test(p)) p = p.slice(1);
  return p
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();
}

/**
 * Resolve a setting reference: registry id, property name, or
 * "<section>:<property>". Returns { entry } or { error, code }.
 */
export function resolveSetting(ref) {
  const raw = String(ref ?? '').trim();
  if (!raw) return { error: 'setting is required', code: 'unknown_setting' };
  let hit = EDITOR_SETTINGS.find((s) => s.id === raw);
  if (!hit) {
    const idx = raw.lastIndexOf(':');
    if (idx > 0 && raw.startsWith('/')) {
      const section = raw.slice(0, idx);
      const prop = raw.slice(idx + 1);
      hit = EDITOR_SETTINGS.find((s) => s.section === section && s.property.toLowerCase() === prop.toLowerCase());
    }
  }
  if (!hit) {
    const matches = EDITOR_SETTINGS.filter((s) => s.property.toLowerCase() === raw.toLowerCase());
    if (matches.length === 1) hit = matches[0];
    else if (matches.length > 1) {
      return { error: `ambiguous setting ${raw}; use <section>:<property> or the id`, code: 'ambiguous_setting', candidates: matches.map((m) => m.id) };
    }
  }
  if (!hit) {
    return {
      error: `unknown setting ${raw}. Only registered settings can be read with get or written. Call editor_settings_list.`,
      code: 'unknown_setting',
      known: EDITOR_SETTINGS.map((s) => s.id),
    };
  }
  return { entry: hit };
}

/** Extract "42.40" from an engine version string such as "...+Fortnite+Release-42.40-CL-...". */
export function parseUefnVersion(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  const rel = /Release-(\d+)\.(\d+)/i.exec(s);
  if (rel) return `${Number(rel[1])}.${rel[2].padEnd(2, '0').slice(0, 2)}`;
  const plain = /^v?(\d+)\.(\d+)(?:\.\d+)?$/.exec(s);
  if (plain) return `${Number(plain[1])}.${plain[2].padEnd(2, '0').slice(0, 2)}`;
  return '';
}

export function versionSupported(entry, version) {
  const v = parseUefnVersion(version);
  if (!v) return { status: 'unknown', version: '' };
  return { status: entry.verified_versions.includes(v) ? 'verified' : 'mismatch', version: v };
}

/** Public shape of a registry entry (no values). */
export function describeEntry(entry) {
  return {
    id: entry.id,
    property: entry.property,
    python_name: pythonNameFor(entry.property),
    class_path: entry.class_path,
    section: entry.section,
    ini_file: entry.ini_file,
    type: entry.type,
    category: entry.category,
    label: entry.label,
    description: entry.description,
    registered: true,
    writable: entry.writable,
    support: { live_read: entry.live_read, live_apply: entry.live_apply, ini_patch: entry.ini_patch },
    verified_versions: [...entry.verified_versions],
    restart: entry.restart,
    notes: entry.notes,
  };
}
