// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// World Outliner folder guard (FORT-1190867, Unconfirmed).
// In 43.00 the Outliner can drop actors to the root folder with no error.
// snapshot_outliner_folders records folder paths. restore_outliner_folders
// puts them back. Restore is one ScopedEditorTransaction, so it follows the
// autonomy default: no confirm. It does not create, delete, or save actors.
//
// Full guidance is the hosted outliner folder-loss guidance via
// get_skill('uefn-level-scripting') and get_skill('uefn-editor-production-pitfalls')
// (alias outliner-folders). This module is the editor-local guard only.

import path from 'node:path';
import { nativeDestructiveGate } from './autonomy-policy.js';
import { SAFE_ACTORS_PY } from './safe-actors.js';

export const OUTLINER_RESTORE_TOOL = 'restore_outliner_folders';
export const OUTLINER_SNAPSHOT_DIR_NAME = 'OutlinerFolders';

const OUTLINER_PY = `
import json, os
${SAFE_ACTORS_PY}

def _text(value):
    try:
        text = str(value)
    except Exception:
        return ""
    if text in ("None", "<none>"):
        return ""
    return text

def _level_path():
    world = None
    try:
        world = unreal.EditorLevelLibrary.get_editor_world()
    except Exception:
        world = None
    if world is None:
        try:
            world = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world()
        except Exception:
            world = None
    if world is None:
        return ""
    for _reader in ("get_path_name", "get_name"):
        try:
            return _text(getattr(world, _reader)())
        except Exception:
            continue
    return ""

def _folder_path(actor):
    return _text(actor.get_folder_path())

def _level_actors():
    # UEFN 44.00 crashes on whole-level enumeration (FORT-1209377), so this
    # queries by class there and keeps get_all_level_actors on older builds.
    return list(_uefn_level_actors() or [])
`;

export function outlinerTakenAt(value, now = new Date()) {
  const date = value == null || value === ''
    ? (now instanceof Date ? now : new Date(now))
    : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('takenAt is not a valid time');
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function outlinerSnapshotFileName(takenAt) {
  return `outliner-folders-${String(takenAt).replace(/[-:]/g, '')}.json`;
}

function rejectNul(value, label) {
  if (String(value).includes('\0')) throw new Error(`${label} is not a valid path`);
}

/**
 * Snapshot file location. outPath wins, then outDir, then
 * UEFN_OUTLINER_SNAPSHOT_DIR, then <UEFN_PROJECT_PATH>/Saved/OutlinerFolders.
 * An empty filePath means the editor snippet must use project Saved.
 */
export function resolveOutlinerSnapshotTarget({ outPath, outDir, takenAt, env = process.env } = {}) {
  const taken = outlinerTakenAt(takenAt);
  const fileName = outlinerSnapshotFileName(taken);
  const explicitFile = String(outPath || '').trim();
  if (explicitFile) {
    rejectNul(explicitFile, 'outPath');
    return { filePath: explicitFile, fileName, takenAt: taken, source: 'outPath' };
  }
  const explicitDir = String(outDir || env?.UEFN_OUTLINER_SNAPSHOT_DIR || '').trim();
  if (explicitDir) {
    rejectNul(explicitDir, 'outDir');
    return { filePath: path.join(explicitDir, fileName), fileName, takenAt: taken, source: 'outDir' };
  }
  const project = String(env?.UEFN_PROJECT_PATH || '').trim();
  if (project) {
    return {
      filePath: path.join(project, 'Saved', OUTLINER_SNAPSHOT_DIR_NAME, fileName),
      fileName,
      takenAt: taken,
      source: 'project',
    };
  }
  return { filePath: '', fileName, takenAt: taken, source: 'editor' };
}

export function buildSnapshotOutlinerFolders(options = {}, env = process.env) {
  const target = resolveOutlinerSnapshotTarget({ ...options, env });
  const filePath = JSON.stringify(target.filePath);
  const fileName = JSON.stringify(target.fileName);
  const taken = JSON.stringify(target.takenAt);
  return `import unreal
${OUTLINER_PY}
_file_path = ${filePath}
_file_name = ${fileName}
_taken = ${taken}
_error = None
if not _file_path:
    try:
        _saved = _text(unreal.Paths.project_saved_dir())
    except Exception as _exc:
        _saved = ""
        _error = "No snapshot path and the editor project Saved directory is unavailable: " + str(_exc)
    if not _error and not _saved:
        _error = "No snapshot path and the editor project Saved directory is unavailable"
    if not _error:
        _file_path = os.path.join(_saved, ${JSON.stringify(OUTLINER_SNAPSHOT_DIR_NAME)}, _file_name)

_rows = []
_unreadable = 0
if not _error:
    try:
        for _actor in _level_actors():
            try:
                _actor_id = _text(_actor.get_path_name())
                _label = _text(_actor.get_actor_label())
                _folder = _folder_path(_actor)
            except Exception:
                _unreadable += 1
                continue
            if not _actor_id:
                _unreadable += 1
                continue
            _rows.append({"id": _actor_id, "label": _label, "folderPath": _folder})
    except Exception as _exc:
        _error = "Could not read level actors: " + str(_exc)

if not _error:
    _doc = {"level": _level_path(), "takenAt": _taken, "actors": _rows}
    try:
        _parent = os.path.dirname(_file_path)
        if _parent:
            os.makedirs(_parent, exist_ok=True)
        with open(_file_path, "w", encoding="utf-8") as _handle:
            json.dump(_doc, _handle, indent=2)
            _handle.write("\\n")
    except Exception as _exc:
        _error = "Could not write snapshot: " + str(_exc)

if _error:
    RESULT = {"error": _error, "path": _file_path or None}
else:
    _with_folder = sum(1 for _row in _rows if _row["folderPath"])
    RESULT = {
        "path": _file_path,
        "level": _doc["level"],
        "takenAt": _doc["takenAt"],
        "counts": {
            "actors": len(_rows),
            "withFolder": _with_folder,
            "atRoot": len(_rows) - _with_folder,
            "unreadable": _unreadable,
        },
        "actorEnumeration": dict(_uefn_actor_enum_info),
    }
`;
}

export function buildRestoreOutlinerFolders({ snapshotPath, dryRun = true } = {}) {
  const filePath = String(snapshotPath || '').trim();
  if (!filePath) throw new Error('snapshotPath is required');
  rejectNul(filePath, 'snapshotPath');
  const dry = dryRun !== false ? 'True' : 'False';
  return `import unreal
${OUTLINER_PY}
_path = ${JSON.stringify(filePath)}
_dry = ${dry}
_error = None
_doc = None
try:
    with open(_path, "r", encoding="utf-8") as _handle:
        _doc = json.load(_handle)
except Exception as _exc:
    _error = "Could not read snapshot: " + str(_exc)

if not _error:
    if not isinstance(_doc, dict) or not isinstance(_doc.get("actors"), list):
        _error = "Snapshot is missing an actors array"
    elif _doc.get("actors") and isinstance(_doc["actors"][0], dict) and "folderPath" not in _doc["actors"][0] and "folder" in _doc["actors"][0]:
        _error = "This file is an actor-metadata snapshot. restore_outliner_folders expects folderPath from snapshot_outliner_folders."

_live = []
_unreadable = 0
if not _error:
    try:
        for _actor in _level_actors():
            try:
                _actor_id = _text(_actor.get_path_name())
                _label = _text(_actor.get_actor_label())
            except Exception:
                _unreadable += 1
                continue
            if not _actor_id:
                _unreadable += 1
                continue
            _live.append({"actor": _actor, "id": _actor_id, "label": _label})
    except Exception as _exc:
        _error = "Could not read level actors: " + str(_exc)

if _error:
    RESULT = {"error": _error, "snapshotPath": _path, "dryRun": bool(_dry)}
else:
    _by_id = {}
    _dup_ids = set()
    _by_label = {}
    for _row in _live:
        if _row["id"] in _by_id:
            _dup_ids.add(_row["id"])
        else:
            _by_id[_row["id"]] = _row
        _by_label.setdefault(_row["label"], []).append(_row)

    _grouped = {}
    _order = []
    _failures = []
    for _rec in _doc.get("actors", []):
        if not isinstance(_rec, dict):
            _failures.append({"id": "", "label": "", "error": "snapshot row is not an object"})
            continue
        if "folderPath" not in _rec:
            _failures.append({"id": _text(_rec.get("id")), "label": _text(_rec.get("label")), "error": "snapshot row has no folderPath"})
            continue
        _actor_id = _text(_rec.get("id"))
        _label = _text(_rec.get("label"))
        _folder = _text(_rec.get("folderPath"))
        if not _actor_id and not _label:
            _failures.append({"id": "", "label": "", "error": "snapshot row has no id or label"})
            continue
        _key = _actor_id or ("label:" + _label)
        if _key not in _grouped:
            _grouped[_key] = {"id": _actor_id, "label": _label, "folderPath": _folder, "conflict": False}
            _order.append(_key)
        elif _grouped[_key]["folderPath"] != _folder:
            _grouped[_key]["conflict"] = True

    _pending = []
    _already = []
    _missing = []
    _claimed = set()
    for _key in _order:
        _want = _grouped[_key]
        if _want["conflict"]:
            _failures.append({"id": _want["id"], "label": _want["label"], "error": "snapshot id has conflicting folder paths"})
            continue
        _match = None
        _how = ""
        if _want["id"] and _want["id"] in _dup_ids:
            _failures.append({"id": _want["id"], "label": _want["label"], "error": "more than one live actor has this id"})
            continue
        if _want["id"] and _want["id"] in _by_id:
            _match = _by_id[_want["id"]]
            _how = "id"
        elif _want["label"]:
            _cands = _by_label.get(_want["label"], [])
            _free = [ _row for _row in _cands if id(_row["actor"]) not in _claimed ]
            if len(_free) == 1:
                _match = _free[0]
                _how = "label"
            elif len(_free) > 1:
                _failures.append({"id": _want["id"], "label": _want["label"], "error": "label matches more than one live actor"})
                continue
            elif _cands:
                _failures.append({"id": _want["id"], "label": _want["label"], "error": "label already matched another snapshot row"})
                continue
        if _match is None:
            _missing.append({"id": _want["id"], "label": _want["label"]})
            continue
        _token = id(_match["actor"])
        if _token in _claimed:
            _failures.append({"id": _want["id"], "label": _want["label"], "error": "live actor already matched"})
            continue
        _claimed.add(_token)
        try:
            _current = _folder_path(_match["actor"])
        except Exception as _exc:
            _failures.append({"id": _match["id"], "label": _match["label"], "error": "could not read folder path: " + str(_exc)})
            continue
        _public = {"id": _match["id"], "label": _match["label"], "matchedBy": _how}
        if _current == _want["folderPath"]:
            _already.append(dict(_public, folderPath=_current))
        else:
            _pending.append(dict(_public, actor=_match["actor"], **{"from": _current, "to": _want["folderPath"]}))

    _moved = []
    if (not _dry) and _pending:
        with unreal.ScopedEditorTransaction("restore_outliner_folders"):
            for _move in _pending:
                try:
                    _move["actor"].set_folder_path(unreal.Name(_move["to"]))
                    _move["wrote"] = True
                except Exception as _exc:
                    _move["wrote"] = False
                    _move["error"] = str(_exc)
        for _move in _pending:
            _public = {"id": _move["id"], "label": _move["label"], "matchedBy": _move["matchedBy"], "from": _move["from"], "to": _move["to"]}
            if not _move.get("wrote"):
                _failures.append(dict(_public, error=_move.get("error") or "set_folder_path failed"))
                continue
            try:
                _after = _folder_path(_move["actor"])
            except Exception as _exc:
                _failures.append(dict(_public, error="re-read failed: " + str(_exc)))
                continue
            if _after == _move["to"]:
                _moved.append(dict(_public, folderPath=_after))
            else:
                _failures.append(dict(_public, error="folder path did not match after re-read", after=_after))

    _snap_level = _text(_doc.get("level"))
    _live_level = _level_path()
    _would = []
    if _dry:
        _would = [{"id": _move["id"], "label": _move["label"], "matchedBy": _move["matchedBy"], "from": _move["from"], "to": _move["to"]} for _move in _pending]
    _claimed_ids = set(_row["id"] for _row in _live if id(_row["actor"]) in _claimed)
    RESULT = {
        "dryRun": bool(_dry),
        "snapshotPath": _path,
        "level": {"snapshot": _snap_level, "live": _live_level, "mismatch": bool(_snap_level and _live_level and _snap_level != _live_level)},
        "counts": {
            "snapshotActors": len(_doc.get("actors") or []),
            "liveActors": len(_live),
            "unreadable": _unreadable,
            "wouldMove": len(_would) if _dry else 0,
            "moved": len(_moved),
            "alreadyCorrect": len(_already),
            "missing": len(_missing),
            "failures": len(_failures),
            "untrackedLive": sum(1 for _row in _live if _row["id"] not in _claimed_ids and _row["id"] not in _dup_ids),
        },
        "wouldMove": _would,
        "moved": _moved,
        "alreadyCorrect": _already,
        "missing": _missing,
        "failures": _failures,
        "note": "Does not create, delete, or save actors. dryRun writes nothing. A write is one undo transaction.",
    }
`;
}

/**
 * Folder restore is one undo step, so it does not ask for confirmation.
 * A destructive-native gate still refuses the write when it actually applies
 * (StartCapture, TakeSnapshot, StartSampling, Capture). This tool name does not.
 */
export function outlinerFolderWriteGate(env = process.env, toolName = OUTLINER_RESTORE_TOOL) {
  const destructive = nativeDestructiveGate(toolName, env);
  if (!destructive.allow) {
    return {
      allow: false,
      confirm: true,
      gate: destructive.gate,
      mode: destructive.mode,
      reason: destructive.reason,
    };
  }
  return {
    allow: true,
    confirm: false,
    gate: null,
    reason: 'Outliner folder restore is one ScopedEditorTransaction and can be undone. No confirm gate applies.',
  };
}

export function prepareRestoreOutlinerFolders(args = {}, env = process.env, toolName = OUTLINER_RESTORE_TOOL) {
  const dryRun = args.dryRun !== false;
  const autonomy = outlinerFolderWriteGate(env, toolName);
  const snapshotPath = String(args.snapshotPath || '').trim();
  if (!snapshotPath) {
    return { refused: true, dryRun, autonomy, error: 'snapshotPath is required' };
  }
  if (!dryRun && !autonomy.allow) {
    return { refused: true, dryRun, autonomy, error: 'restore_outliner_folders refused by autonomy gate' };
  }
  return {
    refused: false,
    dryRun,
    autonomy,
    code: buildRestoreOutlinerFolders({ snapshotPath, dryRun }),
  };
}
