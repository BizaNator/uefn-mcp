// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// spawn_actor_class — drop an engine actor (PointLight, CameraActor, …)
// by class name. Not place_device / place_prop (those take Fortnite content
// paths). A raw StaticMesh path is the wrong tool and will fail validation.
// Runs inside the live editor via editor-python-client / uefn_pyrelay.

import { withEditorPrelude } from './editor-prelude.js';

const ACTOR_CLASS_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function buildSpawnActorClass({ actorClass, location = [0, 0, 0], rotation = [0, 0, 0], label }) {
  const cls = String(actorClass || '');
  if (!ACTOR_CLASS_RE.test(cls)) {
    return withEditorPrelude(`RESULT = {"error": "Invalid actor_class (expected an Unreal class name like PointLight or CameraActor)."}`);
  }
  const loc = JSON.stringify(location);
  const rot = JSON.stringify(rotation);
  const lbl = label ? JSON.stringify(label) : 'None';
  return withEditorPrelude(`
_cls = getattr(unreal, ${JSON.stringify(cls)}, None)
if _cls is None:
    RESULT = {"error": "unreal.${cls} is not available in this editor."}
else:
    _l = ${loc}; _r = ${rot}
    _loc = unreal.Vector(float(_l[0]), float(_l[1]), float(_l[2]))
    _rot = unreal.Rotator(pitch=float(_r[0]), yaw=float(_r[1]), roll=float(_r[2]))
    _actor = _EAS.spawn_actor_from_class(_cls, _loc, _rot)
    if _actor is None:
        RESULT = {"error": "spawn_actor_from_class returned None for ${cls}"}
    else:
        _lbl = ${lbl}
        if _lbl:
            _actor.set_actor_label(_lbl)
        RESULT = {"spawned": _actor_full(_actor), "actor_class": ${JSON.stringify(cls)}}
`);
}
