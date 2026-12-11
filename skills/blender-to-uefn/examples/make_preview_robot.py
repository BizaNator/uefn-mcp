"""Generate an original, asymmetric inspection robot entirely from Blender primitives."""

import argparse
import math
import sys
from pathlib import Path

import bpy

parser = argparse.ArgumentParser()
parser.add_argument("output", type=Path)
args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
bpy.ops.wm.read_factory_settings(use_empty=True)

COLORS = {
    "Enamel": (0.86, 0.32, 0.085),
    "Porcelain": (0.80, 0.79, 0.67),
    "Graphite": (0.035, 0.060, 0.071),
    "Glacier": (0.085, 0.65, 0.70),
}
materials = {}
for name, rgb in COLORS.items():
    material = bpy.data.materials.new(name)
    material.diffuse_color = (*rgb, 1)
    materials[name] = material


def box(name, pos, dimensions, color, radius=0.04):
    bpy.ops.mesh.primitive_cube_add(size=1, location=pos)
    obj = bpy.context.object
    obj.name = name
    obj.dimensions = dimensions
    bpy.ops.object.transform_apply(location=False, rotation=False, scale=True)
    bevel = obj.modifiers.new("Rounded edges", "BEVEL")
    bevel.width = radius
    bevel.segments = 4
    obj.modifiers.new("Face normals", "WEIGHTED_NORMAL")
    obj.data.materials.append(materials[color])
    return obj


def disc(name, pos, radius, depth, color, axis="Y"):
    rotation = {"X": (0, math.pi / 2, 0), "Y": (math.pi / 2, 0, 0), "Z": (0, 0, 0)}
    bpy.ops.mesh.primitive_cylinder_add(vertices=32, radius=radius, depth=depth,
                                       location=pos, rotation=rotation[axis])
    obj = bpy.context.object
    obj.name = name
    bevel = obj.modifiers.new("Rim", "BEVEL")
    bevel.width = min(0.022, depth / 4)
    bevel.segments = 3
    obj.modifiers.new("Face normals", "WEIGHTED_NORMAL")
    obj.data.materials.append(materials[color])


for side in (-1, 1):
    x = side * 0.37
    box("Tread", (x, -0.03, 0.12), (0.49, 0.77, 0.22), "Graphite", 0.09)
    box("Boot", (x, -0.06, 0.27), (0.47, 0.72, 0.28), "Porcelain", 0.10)
    box("Strut", (x, 0.05, 0.54), (0.24, 0.28, 0.40), "Graphite")
    disc("Knee", (side * 0.50, 0.04, 0.56), 0.13, 0.08, "Glacier", "X")

box("Gearbox", (0, 0.03, 0.92), (1.0, 0.71, 0.54), "Enamel", 0.12)
box("Control panel", (0, -0.34, 0.97), (0.68, 0.08, 0.22), "Graphite")
for x in (-0.19, -0.04, 0.11):
    box("Meter", (x, -0.388, 0.97), (0.075, 0.02, 0.10), "Glacier", 0.01)
box("Battery", (0, 0.43, 0.99), (0.70, 0.25, 0.41), "Graphite", 0.06)
for z in (0.92, 1.01, 1.10):
    box("Battery fin", (0, 0.565, z), (0.48, 0.035, 0.028), "Porcelain", 0.01)
disc("Neck", (0, 0.02, 1.27), 0.24, 0.24, "Graphite", "Z")

box("Optical housing", (0, 0.02, 1.68), (1.49, 0.86, 0.69), "Porcelain", 0.16)
box("Faceplate", (0, -0.403, 1.69), (1.28, 0.15, 0.54), "Enamel", 0.11)
for x, r in ((-0.27, 0.18), (0.26, 0.235)):
    disc("Lens hood", (x, -0.50, 1.70), r, 0.14, "Graphite")
    disc("Lens", (x, -0.578, 1.70), r * 0.74, 0.035, "Glacier")
    disc("Aperture", (x, -0.60, 1.70), r * 0.37, 0.02, "Graphite")
for side in (-1, 1):
    disc("Bearing", (side * 0.75, 0.04, 1.68), 0.18, 0.08, "Graphite", "X")
    disc("Bearing cap", (side * 0.796, 0.04, 1.68), 0.11, 0.04, "Enamel", "X")
box("Vent inset", (0, 0.455, 1.7), (0.85, 0.055, 0.37), "Graphite", 0.06)
for x in (-0.29, -0.145, 0, 0.145, 0.29):
    box("Vent grille", (x, 0.49, 1.70), (0.045, 0.035, 0.23), "Porcelain", 0.01)
disc("Mast", (-0.51, 0.13, 2.15), 0.035, 0.32, "Graphite", "Z")
disc("Beacon", (-0.51, 0.13, 2.32), 0.095, 0.10, "Enamel", "Z")

output = args.output.resolve()
output.parent.mkdir(parents=True, exist_ok=True)
bpy.ops.wm.save_as_mainfile(filepath=str(output))
