"""Run with blender -b --factory-startup --python-exit-code 1 --python roundtrip_static.py."""
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import bpy


def check(work):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.mesh.primitive_cube_add()
    crate = bpy.context.object
    crate.name = "SM_Crate"
    shared = bpy.data.materials.new("SharedBase")
    crate.data.materials.append(shared)
    lid = bpy.data.objects.new("SM_Crate_Lid", crate.data)
    bpy.context.scene.collection.objects.link(lid)
    crate.material_slots[0].link = "OBJECT"
    crate.material_slots[0].material = bpy.data.materials.new("RedOverride")
    expected = {crate.name: "RedOverride", lid.name: shared.name}
    for name in expected:
        bpy.ops.mesh.primitive_cube_add()
        bpy.context.object.name = f"UCX_{name}_00"
    source = work / "fixture.blend"
    bpy.ops.wm.save_as_mainfile(filepath=str(source))
    exporter = Path(__file__).resolve().parents[1] / "scripts/export_uefn_fbx.py"
    subprocess.run([bpy.app.binary_path, "-b", "--factory-startup", "-t", "1",
                    "--python-exit-code", "1", "--python", str(exporter), "--",
                    "--strict", "--blend", str(source), "--out", str(work)], check=True)
    failures = []
    for name, material in expected.items():
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.import_scene.fbx(filepath=str(work / f"{name}.fbx"))
        names = set(bpy.context.scene.objects.keys())
        if names != {name, f"UCX_{name}_00"}:
            failures.append(f"{name} imported objects: {sorted(names)}")
        slots = [slot.material.name for slot in bpy.data.objects[name].material_slots]
        if slots != [material]:
            failures.append(f"{name} expected {material}, imported {slots}")
    if failures:
        raise AssertionError("\n".join(failures))


with TemporaryDirectory() as directory:
    check(Path(directory))
