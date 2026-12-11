// Bind a Verse @editable OBJECT REFERENCE (trigger_device, button_device, …) on a
// placed Verse device, programmatically and verifiably.
//
// WHY THIS TOOL EXISTS
// --------------------
// A native creative-device @editable reference uses an INSTANCED WRAPPER. So
// A raw actor path is not a native wrapper binding. Depending on the setter's
// encoding/build it may be rejected, or accepted as a raw Actor reference that
// has no savedActor. Neither is proof that the Verse field is correctly bound.
//
// Existing references bind through `savedActor` on their wrapper subobject:
//     <device>.<verse_device>_0.__verse_0xHASH_<Prop>.savedActor = <target actor>
// A null field needs a schema-validated native wrapper under the actual script
// instance, attached with {refPath: wrapper_path}, then independently resolved
// through the field before savedActor read-back. No hashed property is guessed.
//
// 🔴 THE TRAP THIS TOOL EXISTS TO PREVENT
// For those native wrappers, GetDeviceProperties returns THE PROPERTY'S OWN
// refPath — NOT the bound target. Custom Verse device fields can instead return
// the actual inner Verse instance on another placed actor; they have no savedActor.
// Reading a native wrapper refPath back after a set looks like success and
// is not. A real char-claude incident on 2026-09-08: three pads reported "wired", the
// echo was the property address, nothing was bound, and it was only caught when a live
// read showed null. Hence: this tool NEVER reports success from a setter's return
// value. It re-reads `savedActor` through a different call and compares object identity.
//
// Reference implementation: codex-blender's bind_walk_on_triggers.py
// (B:/Brains/Characters/_animation_rebakes/native_library_20260908/review/).
// Background: B:/Brains/Skills/Unreal/UEFN-MCP-TOOLING.md section 3.

import { runEditorPython } from './editor-python-client.js';
import { SAFE_ACTORS_PY } from './safe-actors.js';

// Native Creative device wrapper classes (the type of a device @editable).
// Epic ships them from /CreativeCoreDevices/ and from one /CRD_<Name>/ game
// feature plugin per device family, e.g. /CRD_Switch/_Verse.switch_device.
// Wrapper names are snake_case identifiers; project Verse classes under
// /<Project>/_Verse. use hyphenated paths and never match.
export const NATIVE_WRAPPER_CLASS_PATTERN = '^/(?:CreativeCoreDevices|CRD_[A-Za-z0-9_]+)/_Verse\\.[A-Za-z_][A-Za-z0-9_]*$';
const NATIVE_WRAPPER_CLASS_RE = new RegExp(NATIVE_WRAPPER_CLASS_PATTERN);

export function isNativeDeviceWrapperClass(classPath) {
  return typeof classPath === 'string' && NATIVE_WRAPPER_CLASS_RE.test(classPath);
}

/**
 * Resolve a Verse @editable reference without assuming every type has savedActor.
 * Native-wrapper binding readback is preserved; custom Verse objects are observations.
 */
export async function inspectVerseEditableReference({
  deviceLabel = null,
  devicePath = null,
  field,
  timeoutMs = 30_000,
} = {}) {
  const code = buildInspectVerseEditableReference({ deviceLabel, devicePath, field });
  return unwrap(await runEditorPython(code, { timeoutMs }));
}

/** Pure snippet builder for offline inspector tests. Never connects to an editor. */
export function buildInspectVerseEditableReference({ deviceLabel = null, devicePath = null, field } = {}) {
  if (!field) throw new Error('field is required (camelCase @editable name, e.g. "deviceClipTrigger")');
  if (!deviceLabel && !devicePath) throw new Error('one of deviceLabel or devicePath is required');
  const resolvedInspection = `
reference_path = wrapper.get_path_name()
if reference_path != props[FIELD]['refPath']:
    raise Exception('Resolved editable reference path differs from its reported refPath')
native_wrapper = re.match(${JSON.stringify(NATIVE_WRAPPER_CLASS_PATTERN)}, wrapper_class) is not None
current = None
outer_actor = None
outer_chain = []
outer_status = 'not_inspected'
if native_wrapper:
    reference_kind = 'native_device_wrapper'
    # A native wrapper read failure must propagate, never fall back to custom metadata.
    current = wrapper.get_editor_property('savedActor')
elif 'VERSE_DEAD' in wrapper_class:
    reference_kind = 'stale_verse_instance'
elif '/_Verse.Verse-' in wrapper_class:
    reference_kind = 'custom_verse_instance'
    # Object.get_outer is documented; no class inheritance walk or guessed getter.
    cursor = wrapper
    seen = set()
    for hop in range(16):
        if cursor is None:
            outer_status = 'no_actor_outer'
            break
        cursor_path = cursor.get_path_name()
        if cursor_path in seen:
            outer_status = 'cycle'
            break
        seen.add(cursor_path)
        outer_chain.append(cursor_path)
        if isinstance(cursor, unreal.Actor):
            outer_actor = cursor
            outer_status = 'actor_found'
            break
        getter = getattr(cursor, 'get_outer', None)
        if not callable(getter):
            outer_status = 'get_outer_unavailable'
            break
        try:
            cursor = getter()
        except Exception as exc:
            outer_status = 'get_outer_failed: %s' % exc
            break
    else:
        outer_status = 'limit_exceeded'
else:
    reference_kind = 'unknown_reference_object'
RESULT = {
  'device': pad.get_path_name(),
  'device_label': pad.get_actor_label(),
  'field': FIELD,
  'wrapper': wrapper.get_path_name(),
  'wrapper_class': wrapper_class,
  'wrapper_class_ok': native_wrapper,
  'reference_kind': reference_kind,
  'reference_path': reference_path,
  'savedActor_applicable': native_wrapper,
  'savedActor': None if current is None else current.get_path_name(),
  'savedActor_label': None if current is None else current.get_actor_label(),
  'bound': (current is not None) if native_wrapper else None,
  'binding_verified': native_wrapper,
  'outer_actor': None if outer_actor is None else outer_actor.get_path_name(),
  'outer_actor_label': None if outer_actor is None else outer_actor.get_actor_label(),
  'outer_actor_class': None if outer_actor is None else outer_actor.get_class().get_path_name(),
  'outer_actor_in_loaded_level': None if outer_actor is None else _uefn_in_level(outer_actor),
  'outer_actor_distinct_from_device': None if outer_actor is None else outer_actor != pad,
  'outer_chain': outer_chain,
  'outer_status': outer_status,
  'scope': ('Native savedActor readback only; runtime behavior not tested.' if native_wrapper else
            'Resolved object/class and outer metadata only; custom binding and runtime behavior not verified.'),
}
`;
  return pythonPreamble({ deviceLabel, devicePath, field }, { readSavedActor: false }) + `
if wrapper is None:
    RESULT = {
        'device': pad.get_path_name(), 'device_label': pad.get_actor_label(), 'field': FIELD,
        'wrapper': None, 'wrapper_class': None, 'declared_wrapper_class': wrapper_class,
        'wrapper_class_ok': False, 'reference_kind': 'uninitialized_native_reference',
        'reference_path': None, 'savedActor_applicable': False,
        'savedActor': None, 'savedActor_label': None, 'bound': False, 'binding_verified': False,
        'outer_actor': None, 'outer_actor_label': None, 'outer_actor_class': None,
        'outer_actor_in_loaded_level': None, 'outer_actor_distinct_from_device': None,
        'outer_chain': [], 'outer_status': 'not_inspected',
        'scope': 'Declared native reference is null; no wrapper or savedActor binding was observed. Runtime behavior not tested.',
    }
else:
` + resolvedInspection.split('\n').map(line => '    ' + line).join('\n');
}

/**
 * Bind (or verify) a Verse @editable object reference.
 *
 * Always: discovery → wrapper type validation → existing-assignment check →
 *         transacted write → INDEPENDENT read-back → optional level save.
 *
 * Idempotent: if already bound to the requested target, performs no write.
 * Refuses to clobber a DIFFERENT existing assignment unless `force` is true.
 */
export async function bindVerseEditableReference({
  deviceLabel = null,
  devicePath = null,
  field,
  targetLabel = null,
  targetPath = null,
  expectedWrapperClass = null,   // e.g. '/CreativeCoreDevices/_Verse.trigger_device'
  expectedTargetClass = null,    // required when the wrapper type has no known mapping
  save = true,
  force = false,
  dryRun = false,
  timeoutMs = 60_000,
} = {}) {
  if (!field) throw new Error('field is required (camelCase @editable name)');
  if (!deviceLabel && !devicePath) throw new Error('one of deviceLabel or devicePath is required');
  if (!targetLabel && !targetPath) throw new Error('one of targetLabel or targetPath is required');
  const code = buildBindVerseEditableReference({
    deviceLabel, devicePath, field, targetLabel, targetPath,
    expectedWrapperClass, expectedTargetClass, save, force, dryRun,
  });
  return unwrap(await runEditorPython(code, { timeoutMs }));
}

/** Python source for bindVerseEditableReference (exported for offline tests). */
export function buildBindVerseEditableReference({
  deviceLabel = null,
  devicePath = null,
  field,
  targetLabel = null,
  targetPath = null,
  expectedWrapperClass = null,
  expectedTargetClass = null,
  save = true,
  force = false,
  dryRun = false,
} = {}) {
  return pythonPreamble({ deviceLabel, devicePath, field }) + `
EXPECTED_CLASS        = ${expectedWrapperClass ? JSON.stringify(expectedWrapperClass) : 'None'}
EXPECTED_TARGET_CLASS = ${expectedTargetClass ? JSON.stringify(expectedTargetClass) : 'None'}
TARGET_LABEL   = ${targetLabel ? JSON.stringify(targetLabel) : 'None'}
TARGET_PATH    = ${targetPath ? JSON.stringify(targetPath) : 'None'}
SAVE, FORCE, DRY_RUN = ${bool(save)}, ${bool(force)}, ${bool(dryRun)}

# Built-in wrapper -> required target class mapping. Verified live 2026-09-08 by
# codex-blender against Trigger3 in PID 105920. Wrapper types absent from this table
# REQUIRE an explicit expectedTargetClass — the tool will not guess.
KNOWN_TARGET_CLASS = {
    '/CreativeCoreDevices/_Verse.trigger_device':
        '/Game/Creative/Devices/Trigger/BP_Creative_Trigger.BP_Creative_Trigger_C',
}

def is_of_class(obj, class_path):
    """TRUE subclass-aware membership test.

    DO NOT reintroduce a superclass walk here. unreal.Class has NO get_super_class in
    this editor build. An earlier version walked the chain inside try/except Exception,
    which silently swallowed the AttributeError and stopped at the CONCRETE class - so
    it still passed exact matches and looked correct while subclass support was never
    actually established. Silent degradation, found by codex-blender live 2026-09-08.

    SystemLibrary.is_object_of_soft_class(object, soft_class) -> bool is the supported
    test in this build; it accepts a Class and includes child classes and interfaces.
    RAISES if unavailable rather than falling back to exact-match.
    """
    fn = getattr(unreal.SystemLibrary, 'is_object_of_soft_class', None)
    if fn is None:
        raise Exception(
            'No subclass-aware class check available: SystemLibrary.is_object_of_soft_class is '
            'missing in this editor build and unreal.Class has no get_super_class. Refusing to '
            'fall back to exact-class matching, which would silently accept or reject the wrong '
            'targets. Report the editor build so a supported test can be added.')
    expected_cls = unreal.load_class(None, class_path)
    if expected_cls is None:
        raise Exception('Required target class could not be loaded: %s' % class_path)
    return bool(fn(obj, expected_cls))

# --- 2. wrapper type validation -------------------------------------------------
if wrapper is not None and isinstance(wrapper, unreal.Actor):
    raise Exception('Editable reference %s resolves to a raw Actor, not an instanced native wrapper - refusing to write' % FIELD)
if re.match(${JSON.stringify(NATIVE_WRAPPER_CLASS_PATTERN)}, wrapper_class) is None:
    raise Exception('Wrapper class %s is not a native Creative device wrapper (/CreativeCoreDevices/_Verse.* or /CRD_*/_Verse.*) - refusing to write' % wrapper_class)
if EXPECTED_CLASS and wrapper_class != EXPECTED_CLASS:
    raise Exception('Wrapper class mismatch: field is %s but caller expected %s' % (wrapper_class, EXPECTED_CLASS))

initializing = wrapper is None
script = None
wrapper_type = None
wrapper_name = None
if initializing:
    # The script pointer is established by the existing Verse graph inspector.
    # Discover the real instance; never synthesize an inner/hashed property path.
    if not isinstance(pad, unreal.Actor) or not _uefn_in_level(pad):
        raise Exception('Device is not an Actor in the loaded level - refusing to initialize reference')
    script = pad.get_editor_property('script')
    if script is None or isinstance(script, unreal.Actor):
        raise Exception('Device has no valid script instance - refusing to initialize reference')
    if script.get_outer() != pad or not script.get_path_name().startswith(pad.get_path_name() + '.'):
        raise Exception('Script instance is not owned by the selected device - refusing to initialize reference')
    if 'VERSE_DEAD' in script.get_class().get_path_name() or 'TRASH_' in script.get_path_name():
        raise Exception('Script instance is stale - refusing to initialize reference')
    wrapper_type = unreal.load_class(None, wrapper_class)
    if wrapper_type is None or wrapper_type.get_path_name() != wrapper_class:
        raise Exception('Declared native wrapper class could not be loaded exactly: %s' % wrapper_class)
    base = 'UEFNMCP_' + re.sub('[^A-Za-z0-9_]', '_', FIELD)[:48]
    for index in range(128):
        name = '%s_%02d' % (base, index)
        if unreal.find_object(None, script.get_path_name() + '.' + name) is None:
            wrapper_name = name
            break
    if wrapper_name is None:
        raise Exception('No available wrapper object name - refusing to initialize reference')

required_target = EXPECTED_TARGET_CLASS or KNOWN_TARGET_CLASS.get(wrapper_class)
if required_target is None:
    raise Exception(
        'No known target class for wrapper %s. Pass expectedTargetClass explicitly - this tool will not '
        'bind an unvalidated actor into an unknown Verse reference type.' % wrapper_class)

# --- 3. resolve the target actor, then VALIDATE IT -------------------------------
if TARGET_PATH:
    target = unreal.find_object(None, TARGET_PATH)
    if target is None:
        raise Exception('Target not found by path: %s' % TARGET_PATH)
else:
    matches = [a for a in actors if a.get_actor_label() == TARGET_LABEL]
    if len(matches) != 1:
        raise Exception('Target label %r matched %d actors - need exactly 1' % (TARGET_LABEL, len(matches)))
    target = matches[0]

# 3a. must be an Actor. find_object() will happily return any UObject.
if not isinstance(target, unreal.Actor):
    raise Exception('Target %s is a %s, not an Actor - refusing to bind'
                    % (target.get_path_name(), target.get_class().get_path_name()))

# 3b. must live in the currently loaded editor world, not another package.
editor_world = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world()
target_world = target.get_world()
if editor_world is None or target_world is None or target_world != editor_world or not _uefn_in_level(target):
    raise Exception('Target %s is not in the current loaded world (%s) - refusing to bind'
                    % (target.get_path_name(),
                       'None' if editor_world is None else editor_world.get_path_name()))
if initializing and pad.get_world() != editor_world:
    raise Exception('Device is not in the current loaded world - refusing to initialize reference')

# 3c. SUBCLASS-AWARE class check. Not label text, not string equality, not a chain walk.
target_class_path = target.get_class().get_path_name()
if not is_of_class(target, required_target):
    raise Exception('Target class mismatch for wrapper %s: %s is not a %s'
                    % (wrapper_class, target_class_path, required_target))
# Exact vs subclass is recorded so a reviewer can see WHICH held, rather than assuming.
class_match = 'exact' if target_class_path == required_target else 'subclass'

# --- 4. existing-assignment safety ----------------------------------------------
already = (current is not None and current == target)
blocked = (current is not None and current != target and not FORCE)
if blocked:
    raise Exception('Field %s already bound to %s - refusing to replace it (pass force=true to override)'
                    % (FIELD, current.get_actor_label()))

wrote = False
if DRY_RUN or already:
    pass
else:
    with unreal.ScopedEditorTransaction('Bind Verse @editable ' + FIELD):
        pad.modify()
        if initializing:
            script.modify()
            wrapper = unreal.new_object(type=wrapper_type, outer=script, name=wrapper_name)
            if wrapper is None or wrapper.get_class().get_path_name() != wrapper_class or wrapper.get_outer() != script:
                raise Exception('Created wrapper has unexpected class or ownership - refusing to attach')
        else:
            wrapper.modify()
        wrapper.set_editor_property('savedActor', target)
        if initializing:
            tool.call_method('SetDeviceProperty', (pad, FIELD, json.dumps({'refPath': wrapper.get_path_name()})))
    wrote = True

# --- 5. INDEPENDENT READ-BACK. Not the setter's return value. -------------------
if wrote:
    attached_props = json.loads(tool.call_method('GetDeviceProperties', (pad, [FIELD])))
    attached_ref = attached_props.get(FIELD) if isinstance(attached_props, dict) else None
    if not isinstance(attached_ref, dict) or attached_ref.get('refPath') != wrapper.get_path_name():
        raise Exception('Read-back FAILED: field does not reference the bound wrapper; level not saved')
    attached = unreal.find_object(None, attached_ref['refPath'])
    if attached is None or attached != wrapper or attached.get_class().get_path_name() != wrapper_class:
        raise Exception('Read-back FAILED: attached wrapper identity or class differs; level not saved')
    measured = attached.get_editor_property('savedActor')
else:
    measured = None if wrapper is None else wrapper.get_editor_property('savedActor')
verified = (measured is not None and measured == target)
if wrote and not verified:
    raise Exception('Read-back FAILED: savedActor is %s after write, expected %s'
                    % ('None' if measured is None else measured.get_path_name(), target.get_path_name()))

saved = None
if SAVE and wrote:
    saved = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem).save_current_level()
    if not saved:
        raise Exception('Binding verified but save_current_level() returned False - change is NOT persisted')

# --- 6. truthful scope. Must describe THIS run, not the happy path. --------------
if DRY_RUN:
    scope = ('DRY RUN - nothing written. Resolution, wrapper type, target class and world membership '
             'validated only. Current binding: %s' % ('none' if current is None else current.get_actor_label()))
elif already:
    scope = ('No write - field was ALREADY bound to the requested target. Confirmed by read-back. '
             'Level NOT saved (nothing changed).')
elif wrote and verified and saved:
    scope = 'Bound, verified by independent read-back, and level saved. Runtime behaviour NOT tested.'
elif wrote and verified and not SAVE:
    scope = ('Bound and verified by independent read-back, but save=false - the change is IN MEMORY ONLY '
             'and will be lost unless the level is saved.')
else:
    scope = 'Indeterminate state - inspect wrote/verified_by_readback/level_saved individually.'

RESULT = {
  'device': pad.get_path_name(),
  'field': FIELD,
  'wrapper': None if wrapper is None else wrapper.get_path_name(),
  'wrapper_class': wrapper_class,
  'wrapper_created': initializing and wrote,
  'required_target_class': required_target,
  'target': target.get_path_name(),
  'target_label': target.get_actor_label(),
  'target_class': target_class_path,
  'class_match': class_match,
  'savedActor_before': None if current is None else current.get_path_name(),
  'savedActor_after': None if measured is None else measured.get_path_name(),
  'already_bound': already,
  'wrote': wrote,
  'dry_run': DRY_RUN,
  'verified_by_readback': verified,
  'level_saved': saved,
  'scope': scope,
}
`;
}

// ---------------------------------------------------------------------------
// ARRAY of native references: `@editable Field : []creative_prop = array{}` (or []trigger_device ...).
//
// Verified live 2026-10-30 (18 creative_props on one placed Verse device):
//   - SetDeviceProperty(field, [<actor paths>])            -> returns None, array stays EMPTY
//   - Epic ObjectTools.set_properties(component, {...})   -> returns False, array stays EMPTY
//   - the hashed __verse_0x..._Field name is unknowable while the array is empty (T3D omits defaults)
//   - WORKS: build one wrapper per target with unreal.new_object(<item wrapper class>, outer=<Verse
//     component>) + savedActor, then SetDeviceProperty(field, json.dumps([<WRAPPER paths>])).
//     GetDeviceProperties then lists the wrapper refPaths; each wrapper's savedActor is the
//     independent read-back. The third argument is a JSON array, the same encoding scalar sets use.
// The item wrapper class comes from ListDeviceProperties (field.items.title), for example
// /VerseDevices/_Verse/VNI/VerseDevices.Devices_creative_prop or /CreativeCoreDevices/_Verse.trigger_device.

// Item wrappers: the native device roots above plus Epic's VNI wrappers (/<Plugin>/_Verse/VNI/<Module>.<Name>).
export const ARRAY_ITEM_WRAPPER_CLASS_PATTERN =
  '^(?:/(?:CreativeCoreDevices|CRD_[A-Za-z0-9_]+)/_Verse\\.[A-Za-z_][A-Za-z0-9_]*|/[A-Za-z0-9_]+/_Verse/VNI/[A-Za-z0-9_]+\\.[A-Za-z_][A-Za-z0-9_]*)$';
const ARRAY_ITEM_WRAPPER_CLASS_RE = new RegExp(ARRAY_ITEM_WRAPPER_CLASS_PATTERN);

export function isArrayItemWrapperClass(classPath) {
  return typeof classPath === 'string' && ARRAY_ITEM_WRAPPER_CLASS_RE.test(classPath);
}

/**
 * Fill (or verify) a Verse @editable ARRAY of native object references.
 * Replaces the whole array by default; `append` adds the targets after the current entries.
 * Refuses to replace a non-empty, different array unless `force`. Idempotent.
 */
export async function bindVerseEditableReferenceArray({
  deviceLabel = null,
  devicePath = null,
  field,
  targetLabels = null,
  targetPaths = null,
  expectedTargetClass = null,
  verseComponentPath = null,
  append = false,
  save = true,
  force = false,
  dryRun = false,
  timeoutMs = 120_000,
} = {}) {
  const code = buildBindVerseEditableReferenceArray({
    deviceLabel, devicePath, field, targetLabels, targetPaths, expectedTargetClass,
    verseComponentPath, append, save, force, dryRun,
  });
  return unwrap(await runEditorPython(code, { timeoutMs }));
}

/** Python source for bindVerseEditableReferenceArray (exported for offline tests). */
export function buildBindVerseEditableReferenceArray({
  deviceLabel = null,
  devicePath = null,
  field,
  targetLabels = null,
  targetPaths = null,
  expectedTargetClass = null,
  verseComponentPath = null,
  append = false,
  save = true,
  force = false,
  dryRun = false,
} = {}) {
  if (typeof field !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(field)) {
    throw new Error('field must be a camelCase @editable name (letters, digits, underscore), for example "props"');
  }
  if (devicePath != null && (typeof devicePath !== 'string' || !devicePath.trim())) {
    throw new Error('devicePath must be a non-empty string');
  }
  if (deviceLabel != null && (typeof deviceLabel !== 'string' || !deviceLabel.trim())) {
    throw new Error('deviceLabel must be a non-empty string');
  }
  if (!deviceLabel && !devicePath) throw new Error('one of deviceLabel or devicePath is required');
  if (verseComponentPath != null && (typeof verseComponentPath !== 'string' || !verseComponentPath.trim())) {
    throw new Error('verseComponentPath must be a non-empty string');
  }
  if (targetPaths != null && !Array.isArray(targetPaths)) throw new Error('targetPaths must be an array of non-empty strings');
  if (targetLabels != null && !Array.isArray(targetLabels)) throw new Error('targetLabels must be an array of non-empty strings');
  const labels = Array.isArray(targetLabels) ? targetLabels : [];
  const paths = Array.isArray(targetPaths) ? targetPaths : [];
  if (!labels.length && !paths.length) throw new Error('targetPaths or targetLabels (non-empty arrays) is required');
  if (labels.length && paths.length) throw new Error('pass targetPaths OR targetLabels, not both');
  const chosenName = paths.length ? 'targetPaths' : 'targetLabels';
  const chosen = paths.length ? paths : labels;
  if (chosen.some((entry) => typeof entry !== 'string' || entry.trim() === '')) {
    throw new Error(`${chosenName} entries must be non-empty strings`);
  }
  if (typeof expectedTargetClass !== 'string' || !expectedTargetClass.trim()) {
    throw new Error('expectedTargetClass is required for arrays (subclass-checked), for example the targets\' BP class or a common base');
  }
  for (const [name, value] of [['append', append], ['save', save], ['force', force], ['dryRun', dryRun]]) {
    if (value != null && typeof value !== 'boolean') throw new Error(`${name} must be a boolean`);
  }
  return `
import json, re, unreal
${SAFE_ACTORS_PY}
FIELD = ${JSON.stringify(field)}
DEVICE_LABEL = ${deviceLabel ? JSON.stringify(deviceLabel) : 'None'}
DEVICE_PATH  = ${devicePath ? JSON.stringify(devicePath) : 'None'}
TARGET_LABELS = ${JSON.stringify(labels)}
TARGET_PATHS  = ${JSON.stringify(paths)}
EXPECTED_TARGET_CLASS = ${JSON.stringify(expectedTargetClass)}
COMPONENT_PATH = ${verseComponentPath ? JSON.stringify(verseComponentPath) : 'None'}
APPEND, SAVE, FORCE, DRY_RUN = ${bool(append)}, ${bool(save)}, ${bool(force)}, ${bool(dryRun)}

# UEFN 44.00 crashes on whole-level enumeration (FORT-1209377); this queries by class there.
actors = _uefn_level_actors()
if DEVICE_PATH:
    pad = unreal.find_object(None, DEVICE_PATH)
    if pad is None:
        raise Exception('Device not found by path: %s' % DEVICE_PATH)
else:
    hits = [a for a in actors if a.get_actor_label() == DEVICE_LABEL]
    if len(hits) != 1:
        raise Exception('Device label %r matched %d actors - need exactly 1' % (DEVICE_LABEL, len(hits)))
    pad = hits[0]
tool = unreal.DeviceToolset.get_default_object()

# --- 1. the field must be an array of native references; its item schema names the wrapper class
schema = json.loads(tool.call_method('ListDeviceProperties', (pad,)))
fields = schema.get('properties', schema) if isinstance(schema, dict) else {}
fs = fields.get(FIELD)
if not isinstance(fs, dict):
    raise Exception('No @editable named %r on %s. Use ListDeviceProperties for camelCase names.' % (FIELD, pad.get_actor_label()))
if fs.get('type') != 'array' or not isinstance(fs.get('items'), dict) or not fs['items'].get('title'):
    raise Exception('%s is not an array of object references (schema type %r) - use bind_verse_editable_reference for a single ref'
                    % (FIELD, fs.get('type')))
wrapper_class = fs['items']['title']
if re.match(${JSON.stringify(ARRAY_ITEM_WRAPPER_CLASS_PATTERN)}, wrapper_class) is None:
    raise Exception('Item class %s is not a native device/VNI wrapper - refusing to write' % wrapper_class)
wc = unreal.load_class(None, wrapper_class)
if wc is None:
    raise Exception('Item wrapper class could not be loaded: %s' % wrapper_class)

def is_of_class(obj, class_path):
    fn = getattr(unreal.SystemLibrary, 'is_object_of_soft_class', None)
    if fn is None:
        raise Exception('SystemLibrary.is_object_of_soft_class missing - refusing exact-class fallback')
    cls = unreal.load_class(None, class_path)
    if cls is None:
        raise Exception('Required target class could not be loaded: %s' % class_path)
    return bool(fn(obj, cls))

# --- 2. resolve and validate every target (Actor, current world, subclass of EXPECTED_TARGET_CLASS)
editor_world = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world()
targets = []
for key in (TARGET_PATHS or TARGET_LABELS):
    if TARGET_PATHS:
        t = unreal.find_object(None, key)
        if t is None:
            raise Exception('Target not found by path: %s' % key)
    else:
        m = [a for a in actors if a.get_actor_label() == key]
        if len(m) != 1:
            raise Exception('Target label %r matched %d actors - need exactly 1 (use targetPaths)' % (key, len(m)))
        t = m[0]
    if not isinstance(t, unreal.Actor):
        raise Exception('Target %s is not an Actor - refusing to bind' % t.get_path_name())
    if editor_world is None or t.get_world() != editor_world:
        raise Exception('Target %s is not in the current loaded world - refusing to bind' % t.get_path_name())
    if not is_of_class(t, EXPECTED_TARGET_CLASS):
        raise Exception('Target class mismatch: %s is not a %s' % (t.get_class().get_path_name(), EXPECTED_TARGET_CLASS))
    targets.append(t)
if len(set(t.get_path_name() for t in targets)) != len(targets):
    raise Exception('Duplicate targets in the request')

# --- 3. current entries (wrapper refPaths -> savedActor)
def read_entries():
    got = json.loads(tool.call_method('GetDeviceProperties', (pad, [FIELD])))
    refs = [e['refPath'] for e in (got.get(FIELD) or []) if isinstance(e, dict) and e.get('refPath')]
    out = []
    for r in refs:
        w = unreal.find_object(None, r)
        out.append((r, w, None if w is None else w.get_editor_property('savedActor')))
    return out
before = read_entries()
before_targets = [None if s is None else s.get_path_name() for (_, _, s) in before]
want_new = [t.get_path_name() for t in targets]
desired = (before_targets + [p for p in want_new if p not in before_targets]) if APPEND else want_new
already = before_targets == desired
if before and not APPEND and not already and not FORCE:
    raise Exception('%s already holds %d entries that differ from the request - pass force=true to replace, or append=true'
                    % (FIELD, len(before)))

# --- 4. the Verse component (outer of every wrapper): explicit, else the outer of any existing reference
comp = None
if COMPONENT_PATH:
    comp = unreal.find_object(None, COMPONENT_PATH)
    if comp is None:
        raise Exception('verseComponentPath not found: %s' % COMPONENT_PATH)
elif before and before[0][1] is not None:
    comp = before[0][1].get_outer()
else:
    for name, sch in fields.items():
        if isinstance(sch, dict) and sch.get('type') == 'object' and sch.get('title'):
            ref = json.loads(tool.call_method('GetDeviceProperties', (pad, [name]))).get(name)
            if isinstance(ref, dict) and ref.get('refPath'):
                o = unreal.find_object(None, ref['refPath'])
                if o is not None and o.get_outer() is not None:
                    comp = o.get_outer()
                    break
if comp is None:
    raise Exception('Could not resolve the Verse component of %s (no other object @editable to derive it from). Pass '
                    'verseComponentPath = <device path>.Verse-<...>-<class>_0' % pad.get_actor_label())
if not comp.get_path_name().startswith(pad.get_path_name() + '.'):
    raise Exception('Resolved component %s is not inside device %s' % (comp.get_path_name(), pad.get_path_name()))

wrote = False
made = []
if not (DRY_RUN or already):
    keep = [r for (r, _, _) in before] if APPEND else []
    add = [t for t in targets if t.get_path_name() not in before_targets] if APPEND else targets
    with unreal.ScopedEditorTransaction('Bind Verse @editable array ' + FIELD):
        pad.modify()
        comp.modify()
        base = FIELD[:1].upper() + FIELD[1:]
        k = 0
        for t in add:
            while unreal.find_object(None, '%s.%s_%02d' % (comp.get_path_name(), base, k)) is not None:
                k += 1
            w = unreal.new_object(type=wc, outer=comp, name='%s_%02d' % (base, k))
            w.set_editor_property('savedActor', t)
            made.append(w.get_path_name())
            k += 1
        # Property values are JSON. A list of actor paths leaves the array empty; this is wrapper paths.
        tool.call_method('SetDeviceProperty', (pad, FIELD, json.dumps(keep + made)))
    wrote = True

# --- 5. INDEPENDENT read-back through GetDeviceProperties + each wrapper's savedActor
after = read_entries()
after_targets = [None if s is None else s.get_path_name() for (_, _, s) in after]
verified = after_targets == desired
if wrote and not verified:
    raise Exception('Read-back FAILED: %s holds %r, expected %r' % (FIELD, after_targets, desired))

saved = None
if SAVE and wrote:
    saved = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem).save_current_level()
    if not saved:
        raise Exception('Array verified but save_current_level() returned False - change is NOT persisted')

if DRY_RUN:
    scope = 'DRY RUN - nothing written. Field type, item wrapper, %d targets and the component validated.' % len(targets)
elif already:
    scope = 'No write - the array already holds exactly the requested targets (read-back). Level NOT saved.'
elif wrote and verified and saved:
    scope = 'Array filled, verified by independent read-back, level saved. Runtime behaviour NOT tested.'
elif wrote and verified and not SAVE:
    scope = 'Array filled and verified, but save=false - the change is IN MEMORY ONLY and will be lost unless the level is saved.'
else:
    scope = 'Indeterminate state - inspect wrote/verified_by_readback/level_saved individually.'

RESULT = {
  'device': pad.get_path_name(),
  'field': FIELD,
  'item_wrapper_class': wrapper_class,
  'component': comp.get_path_name(),
  'required_target_class': EXPECTED_TARGET_CLASS,
  'append': APPEND,
  'targets_before': before_targets,
  'targets_after': after_targets,
  'wrappers_created': made,
  'already_bound': already,
  'wrote': wrote,
  'dry_run': DRY_RUN,
  'verified_by_readback': verified,
  'level_saved': saved,
  'scope': scope,
}
`;
}

function bool(v) { return v ? 'True' : 'False'; }

/** Shared discovery: resolve device, get the wrapper subobject, read current binding. */
function pythonPreamble({ deviceLabel, devicePath, field }, { readSavedActor = true } = {}) {
  return `
import json, re, unreal
${SAFE_ACTORS_PY}
FIELD = ${JSON.stringify(field)}
DEVICE_LABEL = ${deviceLabel ? JSON.stringify(deviceLabel) : 'None'}
DEVICE_PATH  = ${devicePath ? JSON.stringify(devicePath) : 'None'}

# UEFN 44.00 crashes on whole-level enumeration (FORT-1209377); this queries by class there.
actors = _uefn_level_actors()

# --- 1. discovery ---------------------------------------------------------------
if DEVICE_PATH:
    pad = unreal.find_object(None, DEVICE_PATH)
    if pad is None:
        raise Exception('Device not found by path: %s' % DEVICE_PATH)
else:
    hits = [a for a in actors if a.get_actor_label() == DEVICE_LABEL]
    if len(hits) != 1:
        raise Exception('Device label %r matched %d actors - need exactly 1' % (DEVICE_LABEL, len(hits)))
    pad = hits[0]

# Native wrappers return their own refPath; custom Verse instances can point elsewhere.
tool = unreal.DeviceToolset.get_default_object()
props = json.loads(tool.call_method('GetDeviceProperties', (pad, [FIELD])))
if not isinstance(props, dict):
    raise Exception('GetDeviceProperties returned a malformed object payload for %s' % FIELD)
if FIELD not in props:
    raise Exception('No @editable named %r on %s. Use ListDeviceProperties for camelCase names.'
                    % (FIELD, pad.get_actor_label()))
reference = props[FIELD]
if reference is None:
    schema = json.loads(tool.call_method('ListDeviceProperties', (pad,)))
    fields = schema.get('properties', schema) if isinstance(schema, dict) else None
    field_schema = fields.get(FIELD) if isinstance(fields, dict) else None
    ref_schema = field_schema.get('properties', {}).get('refPath') if isinstance(field_schema, dict) and isinstance(field_schema.get('properties'), dict) else None
    declared = field_schema.get('title') if isinstance(field_schema, dict) else None
    if not isinstance(field_schema, dict) or field_schema.get('type') != 'object' or not isinstance(declared, str) or re.match(${JSON.stringify(NATIVE_WRAPPER_CLASS_PATTERN)}, declared) is None or not isinstance(ref_schema, dict) or ref_schema.get('type') != 'string':
        raise Exception('Null reference %s has no supported native wrapper schema - refusing to initialize' % FIELD)
    wrapper = None
    wrapper_class = declared
else:
    if not isinstance(reference, dict) or not isinstance(reference.get('refPath'), str) or not reference['refPath'].strip():
        raise Exception('Malformed editable reference %s: expected an object with a non-empty refPath' % FIELD)
    wrapper = unreal.find_object(None, reference['refPath'])
    if wrapper is None:
        raise Exception('Could not resolve wrapper subobject for %s' % FIELD)
    wrapper_class = wrapper.get_class().get_path_name()
${readSavedActor ? `current = None
if wrapper is not None and not isinstance(wrapper, unreal.Actor) and re.match(${JSON.stringify(NATIVE_WRAPPER_CLASS_PATTERN)}, wrapper_class) is not None:
    current = wrapper.get_editor_property('savedActor')` : ''}
`;
}

function unwrap(res) {
  if (res && res.ok === false) throw new Error(res.error || 'editor relay reported failure');
  return res && Object.prototype.hasOwnProperty.call(res, 'result') ? res.result : res;
}
