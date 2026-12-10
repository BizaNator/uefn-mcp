"""Render four labeled views and/or a square MP4 of the evaluated meshes of a model."""

import argparse
import json
import math
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

import bpy
from mathutils import Vector
from PIL import Image, ImageDraw, ImageFont

VIEWS = (("Front", 0, 0), ("Three-quarter", 35, 12),
         ("Side (+X)", 90, 0), ("Back", 180, 0))
BACKGROUND = (231, 234, 230)
INK = (31, 45, 47)


def arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", type=Path, help="Source .blend or .fbx")
    parser.add_argument("--sheet", type=Path, help="Output PNG")
    parser.add_argument("--video", type=Path, help="Output H.264 MP4 (requires ffmpeg)")
    parser.add_argument("--collection", help="Limit meshes to this .blend collection and children")
    parser.add_argument("--title", help="Sheet heading (defaults to the input filename stem)")
    parser.add_argument("--size", type=int, default=512, help="Square view size in pixels")
    parser.add_argument("--fps", type=int, default=24)
    parser.add_argument("--seconds", type=int, default=3)
    parser.add_argument("--frame", type=int, help="Source pose frame (default: current frame)")
    args = parser.parse_args(sys.argv[sys.argv.index("--") + 1:])
    if not (args.sheet or args.video):
        parser.error("request at least one of --sheet or --video")
    if args.size < 128 or args.size % 2 or min(args.fps, args.seconds) < 1:
        parser.error("size must be even and >=128; fps and seconds must be positive")
    if args.video and args.fps * args.seconds < 2:
        parser.error("a turntable requires at least two frames")
    for path, suffix in ((args.sheet, ".png"), (args.video, ".mp4")):
        if path and path.suffix.lower() != suffix:
            parser.error(f"{path} needs a {suffix} extension")
    if args.video and not shutil.which("ffmpeg"):
        parser.error("install ffmpeg with the libx264 encoder for --video")
    return args


def load_meshes(args):
    path = args.model.resolve(strict=True)
    if path.suffix.lower() == ".blend":
        bpy.ops.wm.open_mainfile(filepath=str(path))
    elif path.suffix.lower() == ".fbx":
        bpy.ops.wm.read_factory_settings(use_empty=True)
        bpy.ops.import_scene.fbx(filepath=str(path))
    else:
        raise ValueError("Expected a .blend or .fbx file")
    if args.frame is not None:
        bpy.context.scene.frame_set(args.frame)
    collection = bpy.data.collections[args.collection] if args.collection else bpy.context.scene.collection
    graph = bpy.context.evaluated_depsgraph_get()
    snapshots = []
    corners = []
    for obj in collection.all_objects:
        if obj.type != "MESH" or obj.hide_render or not obj.visible_get():
            continue
        if obj.name.startswith(("UCX_", "UBX_", "USP_", "UCP_")) or re.search(r"_LOD[1-9]\d*$", obj.name, re.I):
            continue
        evaluated = obj.evaluated_get(graph)
        mesh = bpy.data.meshes.new_from_object(evaluated, depsgraph=graph)
        if not mesh.polygons:
            bpy.data.meshes.remove(mesh)
            continue
        copy = bpy.data.objects.new(obj.name + " preview", mesh)
        copy.matrix_world = evaluated.matrix_world.copy()
        for i, slot in enumerate(evaluated.material_slots):
            if slot.link == "OBJECT":
                mesh.materials[i] = slot.material
        snapshots.append(copy)
        corners.extend(copy.matrix_world @ Vector(p) for p in evaluated.bound_box)
    if not snapshots:
        raise ValueError("No visible mesh faces found in the source selection")
    return snapshots, corners


def make_scene(meshes, size):
    scene = bpy.data.scenes.new("Mesh preview")
    bpy.context.window.scene = scene
    for mesh in meshes:
        scene.collection.objects.link(mesh)
    camera = bpy.data.cameras.new("Preview orthographic lens")
    obj = bpy.data.objects.new("Preview camera", camera)
    scene.collection.objects.link(obj)
    scene.camera = obj
    camera.type = "ORTHO"
    scene.render.engine = "BLENDER_WORKBENCH"
    shading = scene.display.shading
    shading.light = "STUDIO"
    shading.color_type = "MATERIAL"
    shading.show_shadows = True
    shading.show_cavity = False
    scene.display.render_aa = "8"
    scene.render.film_transparent = True
    scene.render.resolution_x = scene.render.resolution_y = size
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.view_settings.view_transform = "Standard"
    return scene


def angle_direction(azimuth, elevation):
    az, el = map(math.radians, (azimuth, elevation))
    return Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))


def render_view(scene, target, radius, azimuth, elevation, path):
    direction = angle_direction(azimuth, elevation)
    camera = scene.camera
    camera.location = target + direction * (4 * radius)
    camera.rotation_euler = (-direction).to_track_quat("-Z", "Y").to_euler()
    scene.render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
    with Image.open(path) as rgba:
        rgb = Image.new("RGB", rgba.size, BACKGROUND)
        rgb.paste(rgba, mask=rgba.getchannel("A"))
    return rgb


def make_sheet(tiles, size, title):
    gap, header, label = size // 32, size // 7, size // 10
    sheet = Image.new("RGB", (2 * size + 3 * gap, header + 2 * (size + label) + 2 * gap), "white")
    draw = ImageDraw.Draw(sheet)
    title_font = ImageFont.load_default(size=max(14, header // 2))
    while title_font.getlength(title) > sheet.width - gap * 2 and title_font.size > 10:
        title_font = ImageFont.load_default(size=title_font.size - 1)
    draw.text((gap, header // 2), title, fill=INK, font=title_font, anchor="lm")
    label_font = ImageFont.load_default(size=max(12, label // 2))
    for index, ((name, _, _), tile) in enumerate(zip(VIEWS, tiles)):
        x = gap + index % 2 * (size + gap)
        y = header + index // 2 * (size + label + gap)
        sheet.paste(tile, (x, y))
        draw.text((x, y + size + label // 2), name, fill=INK, font=label_font, anchor="lm")
    return sheet


def main():
    args = arguments()
    meshes, corners = load_meshes(args)
    scene = make_scene(meshes, args.size)
    target = Vector([(min(p[i] for p in corners) + max(p[i] for p in corners)) / 2 for i in range(3)])
    radius = max((p - target).length for p in corners)
    scene.camera.data.clip_start = max(1e-6, radius * 0.005)
    scene.camera.data.clip_end = radius * 8
    scene.camera.data.ortho_scale = radius * 2.18
    report = {"mesh_count": len(meshes), "source": args.model.name}
    for output in (args.sheet, args.video):
        if output:
            output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="mesh-preview-") as tmp:
        temp = Path(tmp)
        frame_path = temp / "view.png"
        if args.sheet:
            tiles = [render_view(scene, target, radius, az, el, frame_path) for _, az, el in VIEWS]
            sheet = make_sheet(tiles, args.size, args.title or args.model.stem)
            sheet.save(args.sheet)
            report["sheet"] = {"file": str(args.sheet), "pixels": sheet.size, "views": len(tiles)}
        if args.video:
            count = args.fps * args.seconds
            for index in range(count):
                rgb = render_view(scene, target, radius, 35 + 360 * index / count, 12, frame_path)
                rgb.save(temp / f"frame-{index:05d}.png")
            # Encoding in the destination directory keeps the final rename on one filesystem.
            with tempfile.TemporaryDirectory(dir=args.video.parent, prefix=".encode-") as encode_dir:
                encoded = Path(encode_dir) / "video.mp4"
                subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-framerate", str(args.fps),
                                "-i", str(temp / "frame-%05d.png"), "-frames:v", str(count),
                                "-c:v", "libx264", "-threads", "2", "-crf", "18", "-pix_fmt", "yuv420p",
                                "-movflags", "+faststart", str(encoded)], check=True)
                encoded.replace(args.video)
            report["video"] = {"file": str(args.video), "pixels": [args.size, args.size],
                               "frames": count, "fps": args.fps, "seconds": args.seconds}
    print("PREVIEW_REPORT", json.dumps(report))


if __name__ == "__main__":
    main()
