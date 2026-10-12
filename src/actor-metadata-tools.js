// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// Actor METADATA tools — outliner folders and gameplay tags, in bulk, with
// snapshot/restore.
//
// WHY THIS EXISTS
// ---------------
// On 2026-09-08 a CCA project lost its outliner folder tree and actor tags:
// every device and location ended up unfoldered, turning a organised level into
// a flat mess. Nothing was corrupt — the actors were intact and the level still
// compiled and played. Only the METADATA was gone, and metadata is exactly the
// thing nobody has a backup of, because it lives in the level rather than in a
// file anyone thinks to copy.
//
// Folders are reconstructable from labels/classes. TAGS ARE NOT — a cleared tag
// leaves no trace to infer it from. So the load-bearing tool here is the one you
// run BEFORE anything goes wrong: snapshot_actor_metadata. Run it on a healthy
// level, keep the JSON, and a future loss becomes a restore instead of an
// archaeology exercise.
//
// SAFETY POSTURE
//   * snapshot is READ-ONLY.
//   * both mutating tools default to dryRun:true. You must ask for the write.
//   * every tool reports UNMATCHED actors explicitly. A restore that silently
//     matched nothing would look identical to a successful one, and that class
//     of false pass has bitten this project repeatedly.
//   * matching prefers the stable object PATH, falling back to label. Labels are
//     not unique — two actors can share one — so path-first avoids writing a
//     folder onto the wrong twin.

import { withAssetPrelude } from './editor-prelude.js';

// ---------------------------------------------------------------------------
// snapshot_actor_metadata (READ-ONLY)
// Capture label/class/path/folder/tags for every actor, optionally to a file.
// ---------------------------------------------------------------------------
export function buildSnapshotActorMetadata({ filter = '', outPath = '' } = {}) {
  const f = JSON.stringify((filter || '').toLowerCase());
  const out = JSON.stringify(outPath || '');
  return withAssetPrelude(`
import json, os
_filter = ${f}
_out = ${out}
_rows = []
for _a in _all_actors():
    try:
        _lbl = str(_a.get_actor_label())
        _cls = str(_a.get_class().get_name())
    except Exception:
        continue
    if _filter and _filter not in _lbl.lower() and _filter not in _cls.lower():
        continue
    try:
        _folder = str(_a.get_folder_path())
    except Exception:
        _folder = ""
    try:
        _tags = [str(_t) for _t in _a.get_editor_property("tags")]
    except Exception:
        _tags = []
    _rows.append({
        "label": _lbl,
        "class": _cls,
        "path": str(_a.get_path_name()),
        "folder": _folder,
        "tags": _tags,
    })

_foldered = sum(1 for _r in _rows if _r["folder"])
_tagged   = sum(1 for _r in _rows if _r["tags"])
_doc = {
    "_what": "UEFN actor metadata snapshot (outliner folders + actor tags).",
    "actor_count": len(_rows),
    "with_folder": _foldered,
    "without_folder": len(_rows) - _foldered,
    "with_tags": _tagged,
    "actors": _rows,
}
_written = None
if _out:
    try:
        _d = os.path.dirname(_out)
        if _d:
            os.makedirs(_d, exist_ok=True)
        with open(_out, "w", encoding="utf-8") as _fh:
            json.dump(_doc, _fh, indent=1)
        _written = _out
    except Exception as _e:
        _written = "ERROR: " + str(_e)

RESULT = {
    "actor_count": _doc["actor_count"],
    "with_folder": _doc["with_folder"],
    "without_folder": _doc["without_folder"],
    "with_tags": _doc["with_tags"],
    "written": _written,
    "sample": _rows[:15],
}
`);
}

// ---------------------------------------------------------------------------
// restore_actor_metadata (MUTATING — dryRun defaults TRUE)
// Re-apply folders and/or tags from a snapshot file produced above.
// ---------------------------------------------------------------------------
export function buildRestoreActorMetadata({
  snapshotPath,
  restoreFolders = true,
  restoreTags = true,
  dryRun = true,
} = {}) {
  const sp = JSON.stringify(snapshotPath);
  const rf = restoreFolders ? 'True' : 'False';
  const rt = restoreTags ? 'True' : 'False';
  const dr = dryRun ? 'True' : 'False';
  return withAssetPrelude(`
import json
_path = ${sp}
_do_folders = ${rf}
_do_tags = ${rt}
_dry = ${dr}
try:
    with open(_path, "r", encoding="utf-8") as _fh:
        _doc = json.load(_fh)
except Exception as _e:
    RESULT = {"error": "Could not read snapshot: " + str(_e), "path": _path}
else:
    # index the LIVE level by path and by label
    _by_path, _by_label = {}, {}
    for _a in _all_actors():
        try:
            _by_path[str(_a.get_path_name())] = _a
            _by_label.setdefault(str(_a.get_actor_label()), []).append(_a)
        except Exception:
            pass

    _folder_changes, _tag_changes, _unmatched, _ambiguous = [], [], [], []
    for _rec in _doc.get("actors", []):
        _a = _by_path.get(_rec.get("path"))
        _how = "path"
        if _a is None:
            _cands = _by_label.get(_rec.get("label"), [])
            if len(_cands) == 1:
                _a, _how = _cands[0], "label"
            elif len(_cands) > 1:
                _ambiguous.append({"label": _rec.get("label"), "candidates": len(_cands)})
                continue
        if _a is None:
            _unmatched.append({"label": _rec.get("label"), "path": _rec.get("path")})
            continue

        if _do_folders:
            try:
                _cur = str(_a.get_folder_path())
            except Exception:
                _cur = ""
            _want = _rec.get("folder", "") or ""
            if _cur != _want:
                _folder_changes.append({"label": _rec.get("label"), "matched_by": _how,
                                        "from": _cur, "to": _want})
                if not _dry:
                    try:
                        _a.set_folder_path(unreal.Name(_want))
                    except Exception as _e:
                        _folder_changes[-1]["error"] = str(_e)[:80]

        if _do_tags:
            try:
                _cur_t = [str(_t) for _t in _a.get_editor_property("tags")]
            except Exception:
                _cur_t = []
            _want_t = list(_rec.get("tags", []))
            if sorted(_cur_t) != sorted(_want_t):
                _tag_changes.append({"label": _rec.get("label"), "matched_by": _how,
                                     "from": _cur_t, "to": _want_t})
                if not _dry:
                    try:
                        _a.set_editor_property("tags", [unreal.Name(_t) for _t in _want_t])
                    except Exception as _e:
                        _tag_changes[-1]["error"] = str(_e)[:80]

    RESULT = {
        "dry_run": bool(_dry),
        "snapshot_actors": len(_doc.get("actors", [])),
        "live_actors": len(_by_path),
        "folder_changes": len(_folder_changes),
        "tag_changes": len(_tag_changes),
        "unmatched": len(_unmatched),
        "ambiguous_labels": len(_ambiguous),
        "folder_sample": _folder_changes[:12],
        "tag_sample": _tag_changes[:12],
        "unmatched_sample": _unmatched[:10],
        "ambiguous_sample": _ambiguous[:6],
        "note": "dry_run=True changed NOTHING. Unmatched/ambiguous are reported so an empty change set cannot be mistaken for success.",
    }
`);
}

// ---------------------------------------------------------------------------
// set_actor_folders_bulk (MUTATING — dryRun defaults TRUE)
// Rule-driven foldering: ordered [{match, matchOn, folder}] rules, first wins.
// This is the rebuild path when no snapshot exists.
// ---------------------------------------------------------------------------
export function buildSetActorFoldersBulk({ rules = [], onlyUnfoldered = true, dryRun = true } = {}) {
  const rs = JSON.stringify(rules);
  const ou = onlyUnfoldered ? 'True' : 'False';
  const dr = dryRun ? 'True' : 'False';
  return withAssetPrelude(`
import re
_rules = ${rs}
_only_unfoldered = ${ou}
_dry = ${dr}
_applied, _skipped, _errors = [], 0, []
for _a in _all_actors():
    try:
        _lbl = str(_a.get_actor_label())
        _cls = str(_a.get_class().get_name())
        _cur = str(_a.get_folder_path())
    except Exception:
        continue
    if _only_unfoldered and _cur:
        _skipped += 1
        continue
    for _r in _rules:
        _on = (_r.get("matchOn") or "label").lower()
        _hay = _cls if _on == "class" else (_lbl + " " + _cls if _on == "both" else _lbl)
        try:
            _hit = re.search(_r.get("match", ""), _hay, re.IGNORECASE) is not None
        except Exception as _e:
            _errors.append({"rule": _r.get("match"), "error": str(_e)[:60]})
            _hit = False
        if _hit:
            _dest = _r.get("folder", "")
            if _cur != _dest:
                _applied.append({"label": _lbl, "class": _cls, "from": _cur, "to": _dest,
                                 "rule": _r.get("match")})
                if not _dry:
                    try:
                        _a.set_folder_path(unreal.Name(_dest))
                    except Exception as _e:
                        _applied[-1]["error"] = str(_e)[:80]
            break   # first matching rule wins

RESULT = {
    "dry_run": bool(_dry),
    "rules": len(_rules),
    "would_move" if _dry else "moved": len(_applied),
    "skipped_already_foldered": _skipped,
    "rule_errors": _errors[:5],
    "sample": _applied[:20],
    "note": "Rules are ordered; the FIRST match wins. Run with dryRun before writing.",
}
`);
}
