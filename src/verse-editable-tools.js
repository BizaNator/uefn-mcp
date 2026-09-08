// Bind a Verse @editable OBJECT REFERENCE (trigger_device, button_device, …) on a
// placed Verse device, programmatically and verifiably.
//
// WHY THIS TOOL EXISTS
// --------------------
// A Verse @editable object reference is an INSTANCED SUBOBJECT, not a pointer. So
// `DeviceToolset.SetDeviceProperty(device, "myTrigger", "<actor path>")` ALWAYS fails
// with "<path> is not valid trigger_device for property '__verse_0xHASH_MyTrigger'",
// on both optional (?trigger_device) and ordinary (trigger_device) fields.
//
// The only working route is to set `savedActor` on the wrapper subobject:
//     <device>.<verse_device>_0.__verse_0xHASH_<Prop>.savedActor = <target actor>
//
// 🔴 THE TRAP THIS TOOL EXISTS TO PREVENT
// `DeviceToolset.GetDeviceProperties(device, [field])` returns THE PROPERTY'S OWN
// refPath — NOT the bound target. Reading that back after a set looks like success and
// is not. A real char-claude incident on 2026-09-08: three pads reported "wired", the
// echo was the property address, nothing was bound, and it was only caught when a live
// read showed null. Hence: this tool NEVER reports success from a setter's return
// value. It re-reads `savedActor` through a different call and compares object identity.
//
// Reference implementation: codex-blender's bind_walk_on_triggers.py
// (B:/Brains/Characters/_animation_rebakes/native_library_20260908/review/).
// Background: B:/Brains/Skills/Unreal/UEFN-MCP-TOOLING.md section 3.

import { runEditorPython } from './editor-python-client.js';

const VERSE_WRAPPER_PREFIX = '/CreativeCoreDevices/_Verse.';

/**
 * Discover the wrapper subobject for a Verse @editable and report what it is bound to.
 * Read-only. Never writes.
 */
export async function inspectVerseEditableReference({
  deviceLabel = null,
  devicePath = null,
  field,
  timeoutMs = 30_000,
} = {}) {
  if (!field) throw new Error('field is required (camelCase @editable name, e.g. "deviceClipTrigger")');
  if (!deviceLabel && !devicePath) throw new Error('one of deviceLabel or devicePath is required');
  const code = pythonPreamble({ deviceLabel, devicePath, field }) + `
RESULT = {
  'device': pad.get_path_name(),
  'device_label': pad.get_actor_label(),
  'field': FIELD,
  'wrapper': wrapper.get_path_name(),
  'wrapper_class': wrapper_class,
  'wrapper_class_ok': wrapper_class.startswith(${JSON.stringify(VERSE_WRAPPER_PREFIX)}),
  'savedActor': None if current is None else current.get_path_name(),
  'savedActor_label': None if current is None else current.get_actor_label(),
  'bound': current is not None,
}
`;
  return unwrap(await runEditorPython(code, { timeoutMs }));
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

  const code = pythonPreamble({ deviceLabel, devicePath, field }) + `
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

def class_chain(obj):
    """Full superclass chain as path strings — for SUBCLASS checking, not name text."""
    chain, cls = [], obj.get_class()
    while cls is not None:
        chain.append(cls.get_path_name())
        try: nxt = cls.get_super_class()
        except Exception: nxt = None
        if nxt is None or nxt == cls: break
        cls = nxt
    return chain

# --- 2. wrapper type validation -------------------------------------------------
if not wrapper_class.startswith(${JSON.stringify(VERSE_WRAPPER_PREFIX)}):
    raise Exception('Wrapper class %s is not a Verse device wrapper - refusing to write' % wrapper_class)
if EXPECTED_CLASS and wrapper_class != EXPECTED_CLASS:
    raise Exception('Wrapper class mismatch: field is %s but caller expected %s' % (wrapper_class, EXPECTED_CLASS))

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
if editor_world is None or target_world is None or target_world != editor_world:
    raise Exception('Target %s is not in the current loaded world (%s) - refusing to bind'
                    % (target.get_path_name(),
                       'None' if editor_world is None else editor_world.get_path_name()))

# 3c. SUBCLASS check against the required target class - not label text, not string equality.
target_chain = class_chain(target)
if required_target not in target_chain:
    raise Exception('Target class mismatch for wrapper %s: %s is not a %s (chain: %s)'
                    % (wrapper_class, target.get_class().get_path_name(), required_target,
                       ' -> '.join(target_chain[:4])))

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
        wrapper.modify()
        wrapper.set_editor_property('savedActor', target)
    wrote = True

# --- 5. INDEPENDENT READ-BACK. Not the setter's return value. -------------------
measured = wrapper.get_editor_property('savedActor')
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
  'wrapper': wrapper.get_path_name(),
  'wrapper_class': wrapper_class,
  'required_target_class': required_target,
  'target': target.get_path_name(),
  'target_label': target.get_actor_label(),
  'target_class': target.get_class().get_path_name(),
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
  return unwrap(await runEditorPython(code, { timeoutMs }));
}

// ---------------------------------------------------------------------------

function bool(v) { return v ? 'True' : 'False'; }

/** Shared discovery: resolve device, get the wrapper subobject, read current binding. */
function pythonPreamble({ deviceLabel, devicePath, field }) {
  return `
import json, unreal
FIELD = ${JSON.stringify(field)}
DEVICE_LABEL = ${deviceLabel ? JSON.stringify(deviceLabel) : 'None'}
DEVICE_PATH  = ${devicePath ? JSON.stringify(devicePath) : 'None'}

actors = unreal.get_editor_subsystem(unreal.EditorActorSubsystem).get_all_level_actors()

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

# GetDeviceProperties returns THE PROPERTY'S OWN refPath, not the bound target.
tool = unreal.DeviceToolset.get_default_object()
props = json.loads(tool.call_method('GetDeviceProperties', (pad, [FIELD])))
if FIELD not in props:
    raise Exception('No @editable named %r on %s. Use ListDeviceProperties for camelCase names.'
                    % (FIELD, pad.get_actor_label()))
wrapper = unreal.find_object(None, props[FIELD]['refPath'])
if wrapper is None:
    raise Exception('Could not resolve wrapper subobject for %s' % FIELD)
wrapper_class = wrapper.get_class().get_path_name()
current = wrapper.get_editor_property('savedActor')
`;
}

function unwrap(res) {
  if (res && res.ok === false) throw new Error(res.error || 'editor relay reported failure');
  return res && Object.prototype.hasOwnProperty.call(res, 'result') ? res.result : res;
}
