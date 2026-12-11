"""Compare named garment UVs on a homologous, persistently labeled face patch."""
import argparse
import json
import math
from pathlib import Path
import sys

import bpy


def layer(mesh, name, domain, kind):
    attr = mesh.attributes.get(name)
    if attr is None or (attr.domain, attr.data_type) != (domain, kind):
        raise ValueError(f"{mesh.name}: expected {domain}/{kind} attribute {name!r}")
    return attr


def read_patch(path, obj_name, args):
    bpy.ops.wm.open_mainfile(filepath=str(path.resolve(strict=True)), load_ui=False, use_scripts=False)
    obj = bpy.data.objects.get(obj_name)
    if obj is None or obj.type != "MESH":
        raise ValueError(f"{path}: expected mesh object {obj_name!r}")
    mesh = obj.data
    family = mesh.get("logo_template")
    if not isinstance(family, str) or not family.strip():
        raise ValueError(f"{obj_name}: missing mesh string property logo_template")
    ids = layer(mesh, args.point_ids, "POINT", "INT")
    mask = layer(mesh, args.patch, "FACE", "BOOLEAN")
    uv = mesh.uv_layers.get(args.uv)
    if uv is None:
        raise ValueError(f"{obj_name}: missing UV map {args.uv!r}")
    faces = {}
    id_to_vertex = {}
    for face in mesh.polygons:
        if not mask.data[face.index].value:
            continue
        keys, values = [], []
        for loop in face.loop_indices:
            vertex = mesh.loops[loop].vertex_index
            key = ids.data[vertex].value
            if key < 0 or id_to_vertex.setdefault(key, vertex) != vertex:
                raise ValueError(f"{obj_name}: ambiguous persistent point ID {key}")
            keys.append(key)
            value = tuple(uv.uv[loop].vector)
            if not all(math.isfinite(v) for v in value):
                raise ValueError(f"{obj_name}: nonfinite UV at point ID {key}")
            values.append(value)
        if len(set(keys)) != len(keys):
            raise ValueError(f"{obj_name}: repeated vertex within a patch polygon")
        # Rotate to a stable first corner, preserving polygon winding and per-face seams.
        offset = keys.index(min(keys))
        face_key = tuple(keys[offset:] + keys[:offset])
        if face_key in faces:
            raise ValueError(f"{obj_name}: duplicate patch polygon {face_key}")
        faces[face_key] = values[offset:] + values[:offset]
    if not faces:
        raise ValueError(f"{obj_name}: empty patch {args.patch!r}")
    return family, mesh.uv_layers.find(args.uv), faces


def compare(args):
    family, channel, baseline = read_patch(args.template, args.template_object, args)
    other_family, other_channel, candidate = read_patch(args.candidate, args.candidate_object, args)
    if family != other_family:
        raise ValueError(f"template provenance differs: {family!r} vs {other_family!r}")
    missing = baseline.keys() - candidate.keys()
    extra = candidate.keys() - baseline.keys()
    if missing or extra:
        return dict(status="MISMATCH", missing_faces=len(missing), extra_faces=len(extra),
                    first_missing=min(missing, default=None), first_extra=min(extra, default=None))
    max_error = 0.0
    worst = None
    corners = 0
    for face, uvs in baseline.items():
        for key, ref, test in zip(face, uvs, candidate[face]):
            corners += 1
            delta = max(abs(a - b) for a, b in zip(ref, test))
            if delta > max_error:
                max_error, worst = delta, dict(face=face, vertex_id=key, template=ref, candidate=test)
    matches = max_error <= args.tolerance and channel == other_channel
    return dict(status="MATCH" if matches else "MISMATCH", family=family, faces=len(baseline),
                corners=corners, template_channel=channel, candidate_channel=other_channel,
                max_component_error=max_error, worst_corner=worst, tolerance=args.tolerance)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    for key in ("template", "candidate"):
        p.add_argument("--" + key, type=Path, required=True)
        p.add_argument("--" + key + "-object", required=True)
    p.add_argument("--uv", default="LogoUV")
    p.add_argument("--point-ids", default="logo_vid")
    p.add_argument("--patch", default="logo_patch")
    p.add_argument("--tolerance", type=float, default=1e-5)
    args = p.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
    if not math.isfinite(args.tolerance) or args.tolerance < 0:
        p.error("tolerance must be finite and non-negative")
    try:
        result = compare(args)
    except (OSError, RuntimeError, ValueError) as exc:
        result = dict(status="INDETERMINATE", reason=str(exc))
    print("LOGO_UV " + json.dumps(result, sort_keys=True), flush=True)
    return {"MATCH": 0, "MISMATCH": 1, "INDETERMINATE": 2}[result["status"]]


if __name__ == "__main__":
    raise SystemExit(main())
