"""Preflight named skinned parts on one shared armature in a .blend file."""
import argparse
import json
import sys
from pathlib import Path

import bpy


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--blend', type=Path, required=True)
    parser.add_argument('--rig', required=True)
    parser.add_argument('--parts', nargs='+', required=True)
    parser.add_argument('--json', type=Path, required=True)
    args = parser.parse_args(sys.argv[sys.argv.index('--') + 1:])
    bpy.ops.wm.open_mainfile(filepath=str(args.blend.resolve()))
    rig = bpy.context.scene.objects.get(args.rig)
    if not rig or rig.type != 'ARMATURE':
        parser.error('Named rig absent')
    deform = {b.name for b in rig.data.bones if b.use_deform}
    errors, rows = [], []
    for name in args.parts:
        obj = bpy.context.scene.objects.get(name)
        if not obj or obj.type != 'MESH':
            errors.append(f'{name}: missing mesh')
            continue
        mods = [m for m in obj.modifiers if m.type == 'ARMATURE' and m.show_viewport]
        if len(mods) != 1 or mods[0].object != rig or not mods[0].use_vertex_groups:
            errors.append(f'{name}: expected one enabled armature modifier using weights on the named rig')
        groups = {g.index for g in obj.vertex_groups if g.name in deform}
        unweighted = sum(not any(g.group in groups and g.weight > 0 for g in v.groups)
                         for v in obj.data.vertices)
        if unweighted or not obj.data.vertices:
            errors.append(f'{name}: empty mesh or {unweighted} vertices without deform-bone weights')
        slots = [s.material.name if s.material else None for s in obj.material_slots]
        if not slots or None in slots or not obj.data.uv_layers:
            errors.append(f'{name}: expected populated material slots and a surface UV map for this workflow')
        rows.append(dict(part=name, vertices=len(obj.data.vertices), unweighted=unweighted,
                         slots=slots, uv=[u.name for u in obj.data.uv_layers],
                         colors=[c.name for c in obj.data.color_attributes]))
    args.json.write_text(json.dumps(dict(rig=args.rig,parts=rows,errors=errors), indent=2)+'\n')
    print('MODULAR_PARTS', len(rows), 'parts,', len(errors), 'errors')
    if errors:
        raise SystemExit(1)


if __name__ == '__main__':
    main()
