"""
convert_mesh_to_vcol — standalone UEFN convert (no Blender). CLIENT MCP payload.

Inject CONFIG (camelCase) from uefn-mcp convert_mesh_to_vcol, or call convert_one().

Pipeline:
  1. Copy original SM (never overwrite the source).
  2. Split UV seams + split-normal seams, bake atlas, split by color.
  3. MASK vcol (largest=BASE 0,0,0,0 then R/G/B). Cap 4 channels.
  4. Assign family MI (or mint one MI from master).
  5. Optional CreativeProp: duplicate a BuildingProp template, assign the
     vcol mesh + family MI, stamp original atlas colors onto Details pickers
     (BaseColor/Primary/Secondary/Accent) AND CP_* Custom Primitive Data A=1.
  6. Optional world replace of placed static meshes.

Do not call recompile_material(). Do not overwrite source pack meshes.
"""
from __future__ import annotations

import json
import os
import random
from collections import Counter, namedtuple

import unreal

# UEFN 44.00 crashes when editor Python enumerates every actor of a large level
# (FORT-1209377), so the placed-actor sweeps below use _uefn_level_actors().
# vcol-convert.js injects that helper. When this file is run on its own
# (runpy), load it from the sibling uefn_safe_actors.py.
if "_uefn_level_actors" not in globals():
    import runpy
    globals().update(runpy.run_path(os.path.join(
        os.path.dirname(os.path.abspath(__file__)), "uefn_safe_actors.py")))

# ---------------------------------------------------------------------------
# Defaults — MCP injects CONFIG = {meshPath, destDir, familyMi, ...}
# ---------------------------------------------------------------------------
MESH_PATH = ""
MODE = "MASK"  # AUTO | MASK | BAKE
DRY_RUN = False
REPLACE_PLACED = False
COLOR_APPLY = "CPD"  # MI | CPD
DEST_DIR = ""
MASTER = ""  # unversioned defaults instance (pass master); never the Material graph
FAMILY_MI = ""  # shared look family; empty = mint unique MI
MAKE_CREATIVE_PROP = False
TEMPLATE_PROP = ""  # BuildingProp to duplicate (required when MAKE_CREATIVE_PROP)
CREATIVE_PROP_DIR = ""
CREATIVE_PROP_NAME = ""
DECORATIONS_MESH_DIR = ""  # optional copy of the vcol SM next to the CP
SKIP_LABELS = ("handle", "utility")
STAMP_COLORS = True
SAVE_LEVEL = True
K = 5
MIN_TRIS_FOR_BAKE = 80
QUANTIZE = 32  # 8 collapsed toolbox latch into body grey
FACE_BASED = True
SEED = 42
WIND_ON_LEAVES = False  # foliage: A=1 on canopy islands, A=0 on trunk/stem
WIND_PAINTER = "plant"  # plant | reed | auto (auto: reed when no canopy and no fruit)
STATUS = None
FLAT_REGION_PLAN = None
EXPORT_FLAT_INPUT = None

CHANNEL_MASKS = {
    "BASE": (0.0, 0.0, 0.0, 0.0),
    "PRIMARY": (1.0, 0.0, 0.0, 0.0),
    "SECONDARY": (0.0, 1.0, 0.0, 0.0),
    "ACCENT": (0.0, 0.0, 1.0, 0.0),
    "EMISSIVE": (0.0, 0.0, 0.0, 1.0),
}
# Props (not clothing): the dominant *chromatic* region is PRIMARY so an
# umbrella pink lands on R / PrimaryColor (owner: "sample pink → primary").
# Near-black / low-value clusters (poles, ribs) fall through to unmasked BASE.
# Clothing characters keep the opposite map in vcol_material_contract.md.

# CPD index layout for the MASK family. Projects pass their own master that
# uses these same indices.
CPD_BASECOLOR = 0
CPD_PRIMARY = 4
CPD_ACCENT = 20
CPD_SECONDARY = 32

ColorCluster = namedtuple("ColorCluster", "centroid indices count percentage")

status = {"phase": "init", "mesh": MESH_PATH, "mode": MODE, "dry_run": DRY_RUN}


def dump():
    if not STATUS:
        return
    os.makedirs(os.path.dirname(STATUS), exist_ok=True)
    with open(STATUS, "w", encoding="utf-8") as handle:
        json.dump(status, handle, indent=2, default=str)


def apply_config(cfg):
    """Map MCP camelCase CONFIG onto module globals."""
    if not isinstance(cfg, dict):
        return
    global MESH_PATH, MODE, DRY_RUN, REPLACE_PLACED, COLOR_APPLY, DEST_DIR
    global MASTER, FAMILY_MI, MAKE_CREATIVE_PROP, TEMPLATE_PROP
    global CREATIVE_PROP_DIR, CREATIVE_PROP_NAME, DECORATIONS_MESH_DIR
    global SKIP_LABELS, STAMP_COLORS, SAVE_LEVEL, STATUS, QUANTIZE, WIND_ON_LEAVES, FLAT_REGION_PLAN
    global WIND_PAINTER
    global EXPORT_FLAT_INPUT
    MESH_PATH = cfg.get("meshPath") or cfg.get("mesh_path") or MESH_PATH
    MODE = cfg.get("mode") or MODE
    if "dryRun" in cfg:
        DRY_RUN = bool(cfg.get("dryRun"))
    if "replacePlaced" in cfg:
        REPLACE_PLACED = bool(cfg.get("replacePlaced"))
    COLOR_APPLY = cfg.get("colorApply") or COLOR_APPLY
    DEST_DIR = cfg.get("destDir") or cfg.get("dest_dir") or DEST_DIR
    MASTER = cfg.get("master") or MASTER
    FAMILY_MI = cfg.get("familyMi") or cfg.get("family_mi") or FAMILY_MI
    MAKE_CREATIVE_PROP = bool(cfg.get("makeCreativeProp") or cfg.get("make_creative_prop"))
    TEMPLATE_PROP = cfg.get("templateProp") or cfg.get("template_prop") or TEMPLATE_PROP
    CREATIVE_PROP_DIR = cfg.get("creativePropDir") or cfg.get("creative_prop_dir") or CREATIVE_PROP_DIR
    CREATIVE_PROP_NAME = cfg.get("creativePropName") or cfg.get("creative_prop_name") or CREATIVE_PROP_NAME
    DECORATIONS_MESH_DIR = (
        cfg.get("decorationsMeshDir") or cfg.get("decorations_mesh_dir") or DECORATIONS_MESH_DIR
    )
    skip = cfg.get("skipLabels") or cfg.get("skip_labels")
    if skip:
        SKIP_LABELS = tuple(str(x).lower() for x in skip)
    if "stampColors" in cfg:
        STAMP_COLORS = bool(cfg.get("stampColors"))
    if "saveLevel" in cfg:
        SAVE_LEVEL = bool(cfg.get("saveLevel"))
    FLAT_REGION_PLAN = cfg.get("flatRegionPlan")
    EXPORT_FLAT_INPUT = cfg.get("exportFlatRegionInput") or None
    if EXPORT_FLAT_INPUT:
        DRY_RUN = True
    STATUS = cfg.get("statusPath") or STATUS
    if cfg.get("quantize"):
        QUANTIZE = int(cfg.get("quantize"))
    if "windOnLeaves" in cfg or "wind_on_leaves" in cfg:
        WIND_ON_LEAVES = bool(cfg.get("windOnLeaves", cfg.get("wind_on_leaves")))
    wp = str(cfg.get("windPainter") or cfg.get("wind_painter") or "plant").lower()
    WIND_PAINTER = wp if wp in ("plant", "reed", "auto") else "plant"
    status["mesh"] = MESH_PATH
    status["mode"] = MODE
    status["dry_run"] = DRY_RUN


def material_recipe(chosen_mode, mi_pkg):
    """The stack that makes MASK/BAKE + CPD actually render."""
    return {
        "graph": "versioned Material (graph) — never assign to a mesh",
        "defaults": MASTER or "unversioned defaults instance (pass master)",
        "family_mi": mi_pkg or FAMILY_MI,
        "switches": {
            "UseAlbedoTexture": False,
            "UseChannelMasks": chosen_mode != "BAKE",
        },
        "vcol": {
            "MASK": "R=Primary G=Secondary B=Accent A=wind 0-1 on foliage; 0,0,0,0=Base",
            "BAKE": "vertex RGB is the paint; BaseColor tints the whole mesh",
        }.get(chosen_mode, "MASK"),
        "cpd": {
            "0-3": "CP_BaseColor (unmasked / body) A=1 override",
            "4-7": "CP_PrimaryColor (vcol.R)",
            "20-23": "CP_AccentColor (vcol.B)",
            "32-35": "CP_SecondaryColor (vcol.G)",
        },
        "creative_prop": (
            "Duplicate a BuildingProp template. Assign the vcol StaticMesh + family MI. "
            "Stamp sampled original atlas colors onto Details pickers "
            "(BaseColor/PrimaryColor/SecondaryColor/AccentColor) AND the same RGB on "
            "CP_* with A=1. Never write those colors onto the shared family MI."
        ),
        "do_not": [
            "recompile_material()",
            "overwrite the source pack mesh",
            "mint MI_SM_<mesh>_Vcol when a family MI exists",
            "version MM_ / MI_ names",
        ],
    }


def qcolor(c, levels):
    if levels <= 0:
        return (c[0], c[1], c[2])
    return tuple(round(v * levels) / levels for v in c[:3])


def dist(a, b):
    return sum((x - y) ** 2 for x, y in zip(a[:3], b[:3])) ** 0.5


def lin_tuple(col):
    return (float(col.r), float(col.g), float(col.b), float(col.a))


def hex_srgb(rgb):
    def to_s(c):
        c = max(0.0, min(1.0, c))
        return c if c <= 0.0031308 else 1.055 * (c ** (1.0 / 2.4)) - 0.055

    s = [to_s(c) for c in rgb[:3]]
    return "#%02x%02x%02x" % tuple(round(c * 255) for c in s)


def kmeans(colors, k, iterations=20):
    unique = list({qcolor(c, QUANTIZE) for c in colors})
    k = min(k, max(1, len(unique)))
    random.seed(SEED)
    centroids = random.sample(unique, k)
    assignments = None
    for _ in range(iterations):
        buckets = [[] for _ in range(k)]
        for i, c in enumerate(colors):
            best = min(range(k), key=lambda ci: dist(c, centroids[ci]))
            buckets[best].append(i)
        if assignments is not None and all(set(a) == set(b) for a, b in zip(assignments, buckets)):
            break
        assignments = buckets
        for ci in range(k):
            if assignments[ci]:
                centroids[ci] = tuple(
                    sum(colors[i][ch] for i in assignments[ci]) / len(assignments[ci])
                    for ch in range(3)
                )
    clusters = []
    n = len(colors)
    for ci in range(k):
        idxs = assignments[ci] if assignments else []
        clusters.append(
            ColorCluster(
                centroid=centroids[ci],
                indices=idxs,
                count=len(idxs),
                percentage=(100.0 * len(idxs) / n) if n else 0.0,
            )
        )
    clusters.sort(key=lambda c: c.count, reverse=True)
    return clusters


def albedo_texture(mesh):
    """First albedo-like texture on LOD0 slot 0 material."""
    mat = None
    try:
        mat = mesh.get_material(0)
    except Exception:
        mat = None
    if not mat:
        try:
            slots = mesh.static_materials
            if slots:
                mat = slots[0].material_interface
        except Exception:
            pass
    if not mat:
        return None, None
    mat_path = mat.get_path_name()
    texs = []
    try:
        texs = list(unreal.MaterialEditingLibrary.get_used_textures(mat) or [])
    except Exception:
        texs = []
    prefer = []
    for t in texs:
        if not t:
            continue
        name = t.get_name().lower()
        path = t.get_path_name()
        if any(k in name or k in path.lower() for k in ("emissive", "normal", "rough", "metal", "mask", "spec")):
            continue
        prefer.append(t)
    pick = prefer[0] if prefer else (texs[0] if texs else None)
    return mat_path, pick


def _unpack_mesh_sel(got):
    if isinstance(got, tuple) and len(got) >= 2:
        return got[0], got[1]
    return got, got


def _disconnect_along(dm, sel):
    got = unreal.GeometryScript_MeshModeling.apply_mesh_disconnect_faces_along_edges(dm, sel)
    if isinstance(got, tuple):
        return got[0]
    return got if got is not None else dm


def copy_dynamic(mesh):
    """Copy SM → DynamicMesh, then Modeling Mode split at UV + normal seams."""
    dm = unreal.DynamicMesh()
    opts = unreal.GeometryScriptCopyMeshFromAssetOptions()
    lod = unreal.GeometryScriptMeshReadLOD()
    if FLAT_REGION_PLAN is not None:
        # Plans are pinned to source triangle/UV order, never render-data order.
        opts.apply_build_settings = False
        opts.use_build_scale = False
        lod.lod_type = unreal.GeometryScriptLODType.SOURCE_MODEL
        lod.lod_index = 0
    dm, outcome = unreal.GeometryScript_AssetUtils.copy_mesh_from_static_mesh(mesh, dm, opts, lod)
    dm, uvsel = _unpack_mesh_sel(
        unreal.GeometryScript_MeshSelection.select_mesh_uv_seam_edges(dm, 0)
    )
    dm, nsel = _unpack_mesh_sel(
        unreal.GeometryScript_MeshSelection.select_mesh_split_normal_edges(dm)
    )
    combined = unreal.GeometryScript_MeshSelection.combine_mesh_selections(
        uvsel, nsel, unreal.GeometryScriptCombineSelectionMode.ADD
    )
    dm = _disconnect_along(dm, combined)
    return dm, str(outcome)


def split_by_baked_color(dm, vert_cols, tris, levels=QUANTIZE):
    """Disconnect along quantized bake-color borders (Modeling Mode split-by-color)."""
    if not tris or not vert_cols:
        return dm
    face_q = []
    for a, b, c in tris:
        rgb = [vert_cols[i][:3] for i in (a, b, c) if 0 <= i < len(vert_cols)]
        if not rgb:
            face_q.append((0.0, 0.0, 0.0))
        else:
            face_q.append(Counter(qcolor(x, levels) for x in rgb).most_common(1)[0][0])
    groups = {}
    for fi, q in enumerate(face_q):
        groups.setdefault(q, []).append(fi)
    if len(groups) <= 1:
        return dm
    ids = list(range(len(tris)))
    try:
        got = unreal.GeometryScript_MeshQueries.get_all_triangle_i_ds(dm)
        rest = got[1] if isinstance(got, tuple) else got
        try:
            arr = list(unreal.GeometryScript_List.convert_index_list_to_array(rest) or [])
        except Exception:
            arr = list(rest or [])
        if len(arr) == len(tris):
            ids = [int(x) for x in arr]
    except Exception:
        pass
    pg = unreal.GeometryScript_PolyGroups
    layer = unreal.GeometryScriptGroupLayer()
    got = pg.enable_polygroups(dm)
    dm = got[0] if isinstance(got, tuple) else got
    for gid, (_q, faces) in enumerate(groups.items(), start=1):
        tri_ids = [int(ids[i]) for i in faces if i < len(ids)]
        if not tri_ids:
            continue
        dm, sel = _unpack_mesh_sel(
            unreal.GeometryScript_MeshSelection.convert_index_array_to_mesh_selection(
                dm, tri_ids, unreal.GeometryScriptMeshSelectionType.TRIANGLES
            )
        )
        gotp = pg.set_polygroup_for_mesh_selection(dm, layer, sel, gid)
        dm = gotp[0] if isinstance(gotp, tuple) else gotp
    dm, bsel = _unpack_mesh_sel(
        unreal.GeometryScript_MeshSelection.select_mesh_poly_group_boundary_edges(
            dm, layer, False
        )
    )
    return _disconnect_along(dm, bsel)


def read_vertex_colors(dm):
    got = unreal.GeometryScript_VertexColors.get_mesh_per_vertex_colors(dm)
    clist = got[1] if isinstance(got, tuple) else got
    arr = list(unreal.GeometryScript_List.convert_color_list_to_array(clist) or [])
    return [lin_tuple(c) for c in arr]


def sample_vertex_colors(dm, texture):
    n = int(unreal.GeometryScript_MeshQueries.get_vertex_count(dm))
    if not texture:
        return [(0.0, 0.0, 0.0, 1.0)] * n
    _dm, uvlist, *_ = unreal.GeometryScript_UVs.get_mesh_per_vertex_u_vs(dm, 0)
    sopts = unreal.GeometryScriptSampleTextureOptions()
    clist = unreal.GeometryScript_TextureUtils.sample_texture2d_at_uv_positions(uvlist, texture, sopts)
    arr = list(unreal.GeometryScript_List.convert_color_list_to_array(clist) or [])
    colors = [lin_tuple(c) for c in arr]
    if len(colors) < n:
        colors = colors + [(0.0, 0.0, 0.0, 1.0)] * (n - len(colors))
    elif len(colors) > n:
        colors = colors[:n]
    return colors


def triangle_vertex_ids(dm):
    _dm, tlist, _ = unreal.GeometryScript_MeshQueries.get_all_triangle_indices(dm, False)
    arr = list(unreal.GeometryScript_List.convert_triangle_list_to_array(tlist) or [])
    out = []
    for t in arr:
        out.append((int(t.x), int(t.y), int(t.z)))
    return out


def vertex_positions(dm, n):
    """Mesh-space (x,y,z) per vertex id 0..n-1. None if GeometryScript has no positions."""
    queries = unreal.GeometryScript_MeshQueries
    lst = unreal.GeometryScript_List
    for skip in (False, True):
        try:
            got = queries.get_all_vertex_positions(dm, skip)
        except TypeError:
            try:
                got = queries.get_all_vertex_positions(dm)
            except Exception:
                got = None
        except Exception:
            got = None
        if got is None:
            continue
        vlist = got[1] if isinstance(got, tuple) else got
        try:
            arr = list(lst.convert_vector_list_to_array(vlist) or [])
        except Exception:
            arr = list(vlist or [])
        if len(arr) >= n:
            out = []
            for v in arr[:n]:
                try:
                    out.append((float(v.x), float(v.y), float(v.z)))
                except Exception:
                    out.append((float(v[0]), float(v[1]), float(v[2])))
            return out
    getter = getattr(queries, "get_vertex_position", None)
    if not getter:
        return None
    out = []
    for i in range(n):
        try:
            got = getter(dm, i)
            p = got[1] if isinstance(got, tuple) else got
            out.append((float(p.x), float(p.y), float(p.z)))
        except Exception:
            out.append((0.0, 0.0, 0.0))
    return out


def connected_vert_islands(n, tris):
    parent = list(range(n))
    rank = [0] * n

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra == rb:
            return
        if rank[ra] < rank[rb]:
            parent[ra] = rb
        elif rank[ra] > rank[rb]:
            parent[rb] = ra
        else:
            parent[rb] = ra
            rank[ra] += 1

    for a, b, c in tris:
        if 0 <= a < n and 0 <= b < n:
            union(a, b)
        if 0 <= b < n and 0 <= c < n:
            union(b, c)
        if 0 <= c < n and 0 <= a < n:
            union(c, a)
    groups = {}
    for i in range(n):
        groups.setdefault(find(i), []).append(i)
    return list(groups.values())


def _chroma(rgb):
    return max(rgb[:3]) - min(rgb[:3])


def _height_t(z, min_z, span):
    t = (z - min_z) / span
    if t < 0.0:
        return 0.0
    if t > 1.0:
        return 1.0
    return t * t


def apply_plant_wind_alpha(vert_mask, tris, positions, atlas_cols=None):
    """Vertex A is SimpleGrassWind weight: 0 = rigid, 1 = full sway.

    Not CPD A (that is color-override). Stalk/base ~0, ramp up, fruit/heavy ~0
    with a proximity falloff so the mesh does not tear at the join.
    """
    n = len(vert_mask)
    zs = [positions[i][2] for i in range(n)]
    min_z = min(zs)
    span = max(max(zs) - min_z, 1.0)
    ground = min_z + max(5.0, 0.08 * span)
    islands = connected_vert_islands(n, tris)
    groups = {}
    for i, (r, g, b, _a) in enumerate(vert_mask):
        groups.setdefault((round(r, 2), round(g, 2), round(b, 2)), []).append(i)

    def atlas_mean(vs):
        if not atlas_cols:
            return (0.0, 0.0, 0.0)
        acc = [0.0, 0.0, 0.0]
        c = 0
        for i in vs:
            if i < len(atlas_cols):
                acc[0] += atlas_cols[i][0]
                acc[1] += atlas_cols[i][1]
                acc[2] += atlas_cols[i][2]
                c += 1
        if not c:
            return (0.0, 0.0, 0.0)
        return (acc[0] / c, acc[1] / c, acc[2] / c)

    nonground = 0
    for isl in islands:
        if min(zs[v] for v in isl) > ground:
            nonground += len(isl)
    canopy_frac = nonground / float(n) if n else 0.0

    fruit = set()
    cattail = set()
    trunk = set()
    for k, vs in groups.items():
        cz = [zs[i] for i in vs]
        mean = sum(cz) / float(len(cz))
        zsp = max(cz) - min(cz)
        compact = zsp < 0.45 * span
        high = mean >= min_z + 0.45 * span
        am = atlas_mean(vs)
        ch = _chroma(am)
        redish = am[0] > 0.14 and am[0] > am[1] * 1.35 and am[0] > am[2] * 1.35
        orangish = am[0] > 0.25 and am[1] < 0.45 and am[2] < 0.12 and am[0] > am[1]
        # Leaf cards on a tree are compact+high — that is NOT a cattail.
        if compact and high and canopy_frac <= 0.5:
            cattail.update(vs)
        elif (redish or orangish) and not high:
            fruit.update(vs)
        elif ch < 0.12 and mean < min_z + 0.45 * span and zsp >= 0.25 * span:
            trunk.update(vs)

    if canopy_frac > 0.5:
        for isl in islands:
            iz = [zs[v] for v in isl]
            if min(iz) <= ground and (max(iz) - min(iz)) >= 0.25 * span:
                trunk.update(isl)
        if len(groups) >= 2:
            mean_z = {
                k: sum(zs[i] for i in vs) / float(len(vs))
                for k, vs in groups.items()
            }
            low = min(mean_z, key=mean_z.get)
            high = max(mean_z, key=mean_z.get)
            if mean_z[high] - mean_z[low] > 0.12 * span:
                trunk.update(groups[low])

    fruit_pts = [(positions[i][0], positions[i][1], positions[i][2]) for i in fruit]
    fruit_r = max(8.0, 0.07 * span)
    fruit_r2 = fruit_r * fruit_r

    if len(groups) == 1:
        fruit.clear()
        cattail.clear()
        trunk.clear()
        fruit_pts = []
        leaf_max, trunk_max = 1.0, 1.0
    elif fruit:
        leaf_max, trunk_max = 0.62, 0.18
    elif canopy_frac > 0.5:
        leaf_max, trunk_max = 0.28, 0.0
    else:
        leaf_max, trunk_max = 0.05, 0.4

    out = []
    n_fruit = n_cattail = n_trunk = 0
    a_sum = 0.0
    for i, (r, g, b, _a) in enumerate(vert_mask):
        t = _height_t(zs[i], min_z, span)
        if i in fruit:
            a = 0.0
            n_fruit += 1
        elif i in cattail:
            a = max(0.7, t)
            n_cattail += 1
        elif i in trunk and i not in cattail:
            a = t * trunk_max
            n_trunk += 1
        elif canopy_frac <= 0.5 and not cattail:
            a = max(0.0, min(1.0, (t ** 0.5 - 0.35) / 0.65))
        else:
            a = t * leaf_max
        if fruit_pts and a > 0.0:
            px, py, pz = positions[i]
            d2 = fruit_r2
            for fx, fy, fz in fruit_pts:
                dx = px - fx
                dy = py - fy
                dz = pz - fz
                dd = dx * dx + dy * dy + dz * dz
                if dd < d2:
                    d2 = dd
            a *= (d2 ** 0.5) / fruit_r
        if a < 0.0:
            a = 0.0
        elif a > 1.0:
            a = 1.0
        a_sum += a
        out.append((r, g, b, a))
    stats = {
        "method": "plant-ramp-fruit",
        "canopy_frac": round(canopy_frac, 3),
        "n_fruit": n_fruit,
        "n_cattail": n_cattail,
        "n_trunk": n_trunk,
        "leaf_max": leaf_max,
        "trunk_max": trunk_max,
        "a_mean": round(a_sum / float(n), 3) if n else 0.0,
        "rigid_verts": sum(1 for _r, _g, _b, a in out if a <= 0.01),
        "sway_verts": sum(1 for _r, _g, _b, a in out if a >= 0.99),
        "z_span": round(span, 2),
    }
    return out, stats


def apply_reed_wind_alpha(vert_mask, positions):
    """Blades rigid, stalk 0→1 by height, cattail (high compact cluster) A=1.

    Used when there is no tree canopy (reeds/grass). RGB MASK is unchanged.
    """
    n = len(vert_mask)
    zs = [positions[i][2] for i in range(n)]
    min_z = min(zs)
    span = max(max(zs) - min_z, 1.0)
    groups = {}
    for i, (r, g, b, _a) in enumerate(vert_mask):
        groups.setdefault((round(r, 2), round(g, 2), round(b, 2)), []).append(i)

    cattail = set()
    compact_high = []
    for _k, vs in groups.items():
        cz = [zs[i] for i in vs]
        zsp = max(cz) - min(cz)
        mean = sum(cz) / float(len(cz))
        if zsp < 0.45 * span and mean >= min_z + 0.45 * span:
            compact_high.append((mean, vs))
    if compact_high:
        compact_high.sort(key=lambda t: t[0])
        cattail.update(compact_high[-1][1])

    largest_key = max(groups, key=lambda k: len(groups[k]))
    stalk = set()
    for k, vs in groups.items():
        if k == largest_key:
            continue
        if cattail and all(i in cattail for i in vs):
            continue
        cz = [zs[i] for i in vs]
        if max(cz) - min(cz) >= 0.6 * span:
            stalk.update(vs)

    cattail_lo = min((zs[i] for i in cattail), default=min_z + 0.65 * span)
    denom = max(cattail_lo - min_z, 1.0)
    out = []
    n_cattail = n_stalk = n_blade = 0
    a_sum = 0.0
    single = len(groups) == 1 or not cattail
    for i, (r, g, b, _a) in enumerate(vert_mask):
        if single:
            t = (zs[i] - min_z) / span
            a = max(0.0, min(1.0, (t - 0.65) / 0.35))
        elif i in cattail:
            a = 1.0
            n_cattail += 1
        elif i in stalk:
            a = max(0.0, min(1.0, (zs[i] - min_z) / denom))
            n_stalk += 1
        else:
            a = 0.0
            n_blade += 1
        a_sum += a
        out.append((r, g, b, a))
    stats = {
        "method": "reed-height-top" if single else "reed-blade0-stalk-ramp-cattail1",
        "rigid_verts": sum(1 for _r, _g, _b, a in out if a <= 0.01),
        "sway_verts": sum(1 for _r, _g, _b, a in out if a >= 0.99),
        "n_cattail": n_cattail,
        "n_stalk": n_stalk,
        "n_blade": n_blade,
        "a_mean": round(a_sum / float(n), 3) if n else 0.0,
        "cattail_z": round(cattail_lo, 2),
    }
    return out, stats


def apply_wind_alpha(vert_mask, tris, positions=None, atlas_cols=None):
    """Paint vertex A as 0–1 SimpleGrassWind weight. RGB MASK unchanged.

    0 = rigid, 1 = full sway. This is NOT CPD A (CPD A=1 means color override).
    """
    n = len(vert_mask)
    if not positions or len(positions) < n:
        status["wind_alpha"] = {"method": "no-positions", "rigid_verts": n, "sway_verts": 0}
        return [(r, g, b, 0.0) for (r, g, b, _a) in vert_mask]
    painter = WIND_PAINTER
    if painter == "reed":
        out, stats = apply_reed_wind_alpha(vert_mask, positions)
    else:
        out, stats = apply_plant_wind_alpha(vert_mask, tris, positions, atlas_cols)
        if painter == "auto" and stats.get("canopy_frac", 1.0) <= 0.5 and not stats.get("n_fruit"):
            out, stats = apply_reed_wind_alpha(vert_mask, positions)
    stats["painter"] = painter
    status["wind_alpha"] = stats
    return out


def decide_mode(n_unique, n_tris, requested):
    if requested in ("MASK", "BAKE"):
        return requested
    if n_unique <= 4:
        return "MASK"
    if n_tris >= MIN_TRIS_FOR_BAKE:
        return "BAKE"
    return "MASK"


def build_masks(vert_cols, tris, mode, positions=None):
    """Return per-vertex LinearColor list + sampled channel colors."""
    n = len(vert_cols)
    if mode == "BAKE":
        colors = [unreal.LinearColor(c[0], c[1], c[2], 1.0) for c in vert_cols]
        mean = tuple(sum(c[i] for c in vert_cols) / max(1, n) for i in range(3))
        return colors, {
            "mode": "BAKE",
            "base_color": {"rgb_linear": [round(x, 5) for x in mean], "hex_srgb": hex_srgb(mean)},
            "channels": {},
        }

    # face colors
    face_cols = []
    for a, b, c in tris:
        rgb = [
            tuple(vert_cols[i][:3])
            for i in (a, b, c)
            if 0 <= i < n
        ]
        if not rgb:
            face_cols.append((0.0, 0.0, 0.0))
            continue
        if FACE_BASED:
            q = [qcolor(x, QUANTIZE) for x in rgb]
            face_cols.append(Counter(q).most_common(1)[0][0])
        else:
            face_cols.append(tuple(sum(x[i] for x in rgb) / len(rgb) for i in range(3)))

    clusters = kmeans(face_cols, K)
    # Cap at 4 MASK channels: extras join the nearest kept centroid.
    if len(clusters) > 4:
        keep = []
        for cl in clusters[:4]:
            keep.append({"centroid": cl.centroid, "indices": list(cl.indices)})
        for cl in clusters[4:]:
            for fi in cl.indices:
                best = min(keep, key=lambda k: dist(face_cols[fi], k["centroid"]))
                best["indices"].append(fi)
        n_faces = len(face_cols)
        rebuilt = []
        for k in keep:
            rebuilt.append(
                ColorCluster(
                    centroid=k["centroid"],
                    indices=k["indices"],
                    count=len(k["indices"]),
                    percentage=(100.0 * len(k["indices"]) / n_faces) if n_faces else 0.0,
                )
            )
        rebuilt.sort(key=lambda c: c.count, reverse=True)
        clusters = rebuilt
    # Match MaskColors_v1 CHANNEL_MAPPING: largest = BASE (unmasked), then P/S/A.
    rank_to_ch = {0: "BASE", 1: "PRIMARY", 2: "SECONDARY", 3: "ACCENT"}
    channel_of_cluster = {}
    for i, cl in enumerate(clusters):
        channel_of_cluster[i] = rank_to_ch.get(i, "BASE")
    face_rank = {}
    for ci, cl in enumerate(clusters):
        for fi in cl.indices:
            face_rank[fi] = ci

    # sampled original color per rank (mean of source verts on those faces)
    acc = [[0.0, 0.0, 0.0] for _ in clusters]
    cnt = [0] * len(clusters)
    for fi, (a, b, c) in enumerate(tris):
        rank = face_rank.get(fi, 0)
        for vi in (a, b, c):
            if 0 <= vi < n:
                for ch in range(3):
                    acc[rank][ch] += vert_cols[vi][ch]
                cnt[rank] += 1

    sampled = []
    for i, cl in enumerate(clusters):
        rgb = tuple(acc[i][ch] / cnt[i] for ch in range(3)) if cnt[i] else cl.centroid
        sampled.append({
            "rank": i,
            "channel": channel_of_cluster.get(i, "BASE"),
            "centroid": [round(x, 5) for x in cl.centroid],
            "rgb_linear": [round(x, 5) for x in rgb],
            "hex_srgb": hex_srgb(rgb),
            "face_share_pct": round(cl.percentage, 1),
            "n_faces": cl.count,
        })

    vert_mask = [(0.0, 0.0, 0.0, 0.0)] * n
    for fi, (a, b, c) in enumerate(tris):
        ch = channel_of_cluster.get(face_rank.get(fi, 0), "BASE")
        rgba = CHANNEL_MASKS[ch]
        for vi in (a, b, c):
            if 0 <= vi < n:
                vert_mask[vi] = rgba
    if WIND_ON_LEAVES:
        vert_mask = apply_wind_alpha(vert_mask, tris, positions, vert_cols)
    colors = [unreal.LinearColor(*rgba) for rgba in vert_mask]

    def chan(name):
        for s in sampled:
            if s["channel"] == name:
                return {
                    "rgb_linear": s["rgb_linear"],
                    "hex_srgb": s["hex_srgb"],
                    "face_share_pct": s["face_share_pct"],
                }
        return None

    params = {
        "mode": "MASK",
        "contract": "vcol_material_contract v1 (props): Mask.R=primary G=secondary B=accent A=emissive; unmasked=BaseColor",
        "base_color": chan("BASE") or {
            "rgb_linear": sampled[0]["rgb_linear"] if sampled else [1, 1, 1],
            "hex_srgb": sampled[0]["hex_srgb"] if sampled else "#ffffff",
        },
        "channels": {
            "primary_r": chan("PRIMARY"),
            "secondary_g": chan("SECONDARY"),
            "accent_b": chan("ACCENT"),
            "emissive_a": chan("EMISSIVE"),
        },
        "clusters": sampled,
        "wind_alpha": status.get("wind_alpha") if WIND_ON_LEAVES else None,
    }
    return colors, params


def write_vertex_colors(dm, colors):
    nverts = int(unreal.GeometryScript_MeshQueries.get_vertex_count(dm))
    if len(colors) < nverts:
        fill = unreal.LinearColor(0.0, 0.0, 0.0, 0.0)
        colors = list(colors) + [fill] * (nverts - len(colors))
    elif len(colors) > nverts:
        colors = list(colors)[:nverts]
    clist = unreal.GeometryScript_List.convert_array_to_color_list(colors)
    return unreal.GeometryScript_VertexColors.set_mesh_per_vertex_colors(dm, clist)


def duplicate_and_commit(src_mesh, dm, dest_name):
    if not unreal.EditorAssetLibrary.does_directory_exist(DEST_DIR):
        unreal.EditorAssetLibrary.make_directory(DEST_DIR)
    dest_pkg = DEST_DIR + "/" + dest_name
    src_path = src_mesh.get_path_name().split(".")[0]
    if not unreal.EditorAssetLibrary.does_asset_exist(dest_pkg):
        ok = unreal.EditorAssetLibrary.duplicate_asset(src_path, dest_pkg)
        if not ok:
            raise RuntimeError("duplicate_asset failed %s -> %s" % (src_path, dest_pkg))
    dest = unreal.EditorAssetLibrary.load_asset(dest_pkg)
    to_opts = unreal.GeometryScriptCopyMeshToAssetOptions()
    try:
        to_opts.set_editor_property("enable_recompute_normals", False)
        to_opts.set_editor_property("enable_recompute_tangents", FLAT_REGION_PLAN is not None)
        to_opts.set_editor_property("use_original_vertex_order", False)
        to_opts.set_editor_property("emit_transaction", False)
    except Exception:
        pass
    write_lod = unreal.GeometryScriptMeshWriteLOD()
    _dm, outcome = unreal.GeometryScript_AssetUtils.copy_mesh_to_static_mesh(
        dm, dest, to_opts, write_lod
    )
    unreal.EditorAssetLibrary.save_asset(dest_pkg)
    return dest_pkg, str(outcome)


def make_mi(parent_path, name, params, use_masks):
    pkg = DEST_DIR + "/" + name
    if unreal.EditorAssetLibrary.does_asset_exist(pkg):
        return pkg, "exists"
    at = unreal.AssetToolsHelpers.get_asset_tools()
    inst = at.create_asset(
        name, DEST_DIR, unreal.MaterialInstanceConstant,
        unreal.MaterialInstanceConstantFactoryNew(),
    )
    parent = unreal.EditorAssetLibrary.load_asset(parent_path)
    mel = unreal.MaterialEditingLibrary
    mel.set_material_instance_parent(inst, parent)
    try:
        mel.set_material_instance_static_switch_parameter_value(
            inst, unreal.Name("UseAlbedoTexture"), False
        )
        mel.set_material_instance_static_switch_parameter_value(
            inst, unreal.Name("UseChannelMasks"), bool(use_masks)
        )
    except Exception as exc:
        status["mi_switch"] = str(exc)

    def set_vec(pname, rgb, a=1.0):
        if not rgb:
            return
        mel.set_material_instance_vector_parameter_value(
            inst, unreal.Name(pname),
            unreal.LinearColor(rgb[0], rgb[1], rgb[2], a),
        )

    base = (params.get("base_color") or {}).get("rgb_linear")
    set_vec("BaseColor", base)
    ch = params.get("channels") or {}
    if use_masks:
        set_vec("PrimaryColor", (ch.get("primary_r") or {}).get("rgb_linear"))
        set_vec("SecondaryColor", (ch.get("secondary_g") or {}).get("rgb_linear"))
        set_vec("AccentColor", (ch.get("accent_b") or {}).get("rgb_linear"))
        em = (ch.get("emissive_a") or {}).get("rgb_linear")
        if em:
            set_vec("Emissive_ColorTint", em)
            mel.set_material_instance_scalar_parameter_value(
                inst, unreal.Name("Emissive_Multiply"), 1.0
            )
    unreal.EditorAssetLibrary.save_asset(pkg)
    return pkg, "created"


def assign_mesh_material(mesh_path, mi_path):
    mesh = unreal.EditorAssetLibrary.load_asset(mesh_path)
    mi = unreal.EditorAssetLibrary.load_asset(mi_path)
    try:
        mesh.set_material(0, mi)
    except Exception as exc:
        status["set_material_err"] = str(exc)
        try:
            smes = unreal.get_editor_subsystem(unreal.StaticMeshEditorSubsystem)
            smes.set_lod_material_slot(mesh, 0, 0)
        except Exception as exc2:
            status["set_material_err2"] = str(exc2)
    unreal.EditorAssetLibrary.save_asset(mesh_path)


def remap_placed(src_mesh_path, dest_mesh, mi, params, apply):
    """Swap StaticMesh on actors still using the source mesh. Optional CPD."""
    n = 0
    src = unreal.EditorAssetLibrary.load_asset(src_mesh_path)
    for actor in _uefn_level_actors():
        try:
            comps = actor.get_components_by_class(unreal.StaticMeshComponent)
        except Exception:
            continue
        for comp in comps:
            try:
                if comp.static_mesh != src:
                    continue
            except Exception:
                continue
            comp.set_editor_property("static_mesh", dest_mesh)
            try:
                comp.set_material(0, mi)
            except Exception:
                pass
            if apply == "CPD":
                stamp_original_look(comp, params, actor)
            n += 1
    return n


def _cluster_rgb(params):
    """Sampled original atlas colors keyed by visible MI param name."""
    ch = params.get("channels") or {}
    colors = {
        "BaseColor": (params.get("base_color") or {}).get("rgb_linear"),
        "PrimaryColor": (ch.get("primary_r") or {}).get("rgb_linear"),
        "SecondaryColor": (ch.get("secondary_g") or {}).get("rgb_linear"),
        "AccentColor": (ch.get("accent_b") or {}).get("rgb_linear"),
    }
    alias = {
        "BASE": "BaseColor",
        "PRIMARY": "PrimaryColor",
        "SECONDARY": "SecondaryColor",
        "ACCENT": "AccentColor",
    }
    for c in params.get("clusters") or []:
        name = alias.get(c.get("channel"))
        if name and not colors.get(name):
            colors[name] = c.get("rgb_linear") or c.get("centroid")
    return colors


def stamp_original_look(comp, params, actor=None):
    """Stamp sampled atlas colors onto the placed CP / mesh so it looks original.

    MASK vcol is R/G/B channels (looks red/green in vcol view). The CreativeProp
    must still carry the *original* section colors:

      * BuildingProp Details: editor_only_set_instance_material_vector_parameter
        on BaseColor / PrimaryColor / SecondaryColor / AccentColor.
      * Runtime: CP_* Custom Primitive Data with A=1.

    Never write these onto the shared family MI.
    """
    vis_to_cp = {
        "BaseColor": ("CP_BaseColor", CPD_BASECOLOR),
        "PrimaryColor": ("CP_PrimaryColor", CPD_PRIMARY),
        "SecondaryColor": ("CP_SecondaryColor", CPD_SECONDARY),
        "AccentColor": ("CP_AccentColor", CPD_ACCENT),
    }
    colors = _cluster_rgb(params)
    for vis, (cp_name, index) in vis_to_cp.items():
        rgb = colors.get(vis)
        if rgb and len(rgb) >= 3:
            lc = unreal.LinearColor(float(rgb[0]), float(rgb[1]), float(rgb[2]), 1.0)
            v4 = unreal.Vector4(float(rgb[0]), float(rgb[1]), float(rgb[2]), 1.0)
            if actor and hasattr(actor, "editor_only_set_instance_material_vector_parameter"):
                try:
                    actor.editor_only_set_instance_material_vector_parameter(
                        unreal.Name(vis), lc
                    )
                except Exception as exc:
                    status.setdefault("stamp_err", []).append(str(exc)[:120])
            try:
                comp.set_vector_parameter_for_default_custom_primitive_data(
                    unreal.Name(cp_name), v4
                )
            except Exception:
                pass
            for fn in (
                "set_default_custom_primitive_data_vector4",
                "set_custom_primitive_data_vector4",
            ):
                if hasattr(comp, fn):
                    try:
                        getattr(comp, fn)(int(index), v4)
                    except Exception:
                        pass
        else:
            z = unreal.Vector4(0.0, 0.0, 0.0, 0.0)
            try:
                comp.set_vector_parameter_for_default_custom_primitive_data(
                    unreal.Name(cp_name), z
                )
            except Exception:
                pass
            for fn in (
                "set_default_custom_primitive_data_vector4",
                "set_custom_primitive_data_vector4",
            ):
                if hasattr(comp, fn):
                    try:
                        getattr(comp, fn)(int(index), z)
                    except Exception:
                        pass


def _apply_cpd(comp, params, actor=None):
    stamp_original_look(comp, params, actor)


def skip_label(label):
    low = (label or "").lower()
    return any(x in low for x in SKIP_LABELS)


def default_prop_name(mesh_name):
    n = mesh_name or "Prop"
    if n.startswith("SM_"):
        n = n[3:]
    for suffix in ("_01", "_02", "_03"):
        if n.endswith(suffix):
            n = n[: -len(suffix)]
    if not n.endswith("_Vcol"):
        n = n + "_Vcol"
    if not n.startswith("Prop_"):
        n = "Prop_" + n
    return n


def bind_creative_prop(dest_mesh_path, mi_path, params):
    """Duplicate a BuildingProp template, assign vcol mesh + family MI + stamp colors."""
    if not TEMPLATE_PROP:
        raise RuntimeError("makeCreativeProp requires templateProp (a BuildingProp to duplicate)")
    EAL = unreal.EditorAssetLibrary
    dest_mesh = EAL.load_asset(dest_mesh_path)
    mi = EAL.load_asset(mi_path) if mi_path else None
    if not dest_mesh:
        raise RuntimeError("missing dest mesh " + dest_mesh_path)
    sm_pkg = dest_mesh_path
    if DECORATIONS_MESH_DIR:
        if not EAL.does_directory_exist(DECORATIONS_MESH_DIR):
            EAL.make_directory(DECORATIONS_MESH_DIR)
        sm_name = dest_mesh_path.split("/")[-1]
        sm_pkg = DECORATIONS_MESH_DIR.rstrip("/") + "/" + sm_name
        if sm_pkg != dest_mesh_path:
            if not EAL.does_asset_exist(sm_pkg):
                EAL.duplicate_asset(dest_mesh_path, sm_pkg)
            dec = EAL.load_asset(sm_pkg)
            dm = unreal.DynamicMesh()
            opts = unreal.GeometryScriptCopyMeshFromAssetOptions()
            lod = unreal.GeometryScriptMeshReadLOD()
            dm, _ = unreal.GeometryScript_AssetUtils.copy_mesh_from_static_mesh(
                dest_mesh, dm, opts, lod
            )
            to_opts = unreal.GeometryScriptCopyMeshToAssetOptions()
            try:
                to_opts.set_editor_property("use_original_vertex_order", False)
            except Exception:
                pass
            unreal.GeometryScript_AssetUtils.copy_mesh_to_static_mesh(
                dm, dec, to_opts, unreal.GeometryScriptMeshWriteLOD()
            )
            if mi:
                try:
                    dec.set_material(0, mi)
                except Exception:
                    pass
            EAL.save_asset(sm_pkg)
            dest_mesh = dec
    prop_dir = CREATIVE_PROP_DIR or DEST_DIR
    if not EAL.does_directory_exist(prop_dir):
        EAL.make_directory(prop_dir)
    prop_name = CREATIVE_PROP_NAME or default_prop_name(dest_mesh.get_name())
    prop_pkg = prop_dir.rstrip("/") + "/" + prop_name
    if not EAL.does_asset_exist(prop_pkg):
        ok = EAL.duplicate_asset(TEMPLATE_PROP, prop_pkg)
        if not ok:
            raise RuntimeError("duplicate_asset failed %s -> %s" % (TEMPLATE_PROP, prop_pkg))
    bp = EAL.load_asset(prop_pkg)
    cdo = unreal.get_default_object(bp.generated_class())
    try:
        cdo.set_editor_property("static_mesh", dest_mesh)
    except Exception:
        pass
    smc = None
    try:
        smc = cdo.get_editor_property("static_mesh_component")
    except Exception:
        smc = None
    if smc:
        smc.set_editor_property("static_mesh", dest_mesh)
        if mi:
            try:
                smc.set_material(0, mi)
            except Exception:
                pass
        if STAMP_COLORS:
            stamp_original_look(smc, params, actor=cdo)
    try:
        unreal.KismetEditorUtilities.compile_blueprint(bp)
    except Exception:
        pass
    EAL.save_asset(prop_pkg)
    return {
        "creative_prop": prop_pkg,
        "prop_name": prop_name,
        "prop_mesh": sm_pkg,
        "class": bp.generated_class().get_name() if bp else None,
    }


def replace_world_with_prop(src_mesh_path, dest_mesh_path, prop_pkg, params, mi_path):
    """Destroy placed static meshes of src/dest and spawn the CreativeProp."""
    EAL = unreal.EditorAssetLibrary
    EAS = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    EL = unreal.EditorLevelLibrary
    bp = EAL.load_asset(prop_pkg)
    cls = bp.generated_class()
    src_names = {
        (src_mesh_path or "").split("/")[-1],
        (dest_mesh_path or "").split("/")[-1],
    }
    victims = []
    for actor in _uefn_level_actors():
        if skip_label(actor.get_actor_label()):
            continue
        if actor.get_class() == cls:
            # already a CP of this type — stamp colors, don't respawn
            if STAMP_COLORS:
                for c in list(actor.get_components_by_class(unreal.MeshComponent) or []):
                    stamp_original_look(c, params, actor=actor)
            continue
        try:
            comps = list(actor.get_components_by_class(unreal.StaticMeshComponent) or [])
        except Exception:
            continue
        hit = False
        for comp in comps:
            sm = getattr(comp, "static_mesh", None)
            if sm and sm.get_name() in src_names:
                hit = True
                break
        if hit:
            victims.append(actor)
    spawned = 0
    stamped_existing = 0
    mi = EAL.load_asset(mi_path) if mi_path else None
    for actor in victims:
        loc = actor.get_actor_location()
        rot = actor.get_actor_rotation()
        try:
            scale = actor.get_actor_scale3d()
        except Exception:
            scale = unreal.Vector(1, 1, 1)
        try:
            EAS.destroy_actor(actor)
        except Exception:
            try:
                actor.destroy_actor()
            except Exception:
                continue
        spawned_actor = None
        try:
            spawned_actor = EAS.spawn_actor_from_class(cls, loc, rot)
        except Exception:
            try:
                spawned_actor = EL.spawn_actor_from_class(cls, loc, rot)
            except Exception:
                spawned_actor = None
        if not spawned_actor:
            continue
        try:
            spawned_actor.set_actor_scale3d(scale)
        except Exception:
            pass
        if mi or STAMP_COLORS:
            for c in list(spawned_actor.get_components_by_class(unreal.MeshComponent) or []):
                if mi:
                    try:
                        c.set_material(0, mi)
                    except Exception:
                        pass
                if STAMP_COLORS:
                    stamp_original_look(c, params, actor=spawned_actor)
        spawned += 1
    return {"n_spawned": spawned, "n_stamped_existing": stamped_existing, "n_victims": len(victims)}


def apply_flat_region_plan(mesh, dm, plan, lod=0):
    """Optional flat-face topology prepass; source UV pins guard external texel plans.

    The CPU planner clips exact texel-color regions and supplies barycentric
    corners. This function preserves original positions, normals, UV channels,
    non-target material IDs and faces. It does not save or touch a material.
    """
    import math
    rows = plan['lods'][lod]
    budget = plan.get('max_output_triangles',250000)
    if not isinstance(budget,int) or not 1 <= budget <= 1000000 or not rows or len(rows) > budget:
        raise ValueError('flat region plan exceeds explicit bounded face budget')
    pins = plan['source_uv0'][lod]
    count = dm.get_triangle_count()
    n_uv = unreal.get_editor_subsystem(unreal.StaticMeshEditorSubsystem).get_num_uv_channels(mesh, lod)
    if not 1 <= n_uv <= 4:
        raise ValueError('flat regions require 1..4 source UV channels')
    def first(value):
        return value[0] if isinstance(value, tuple) else value
    def tri_ids(tid):
        v = first(dm.get_triangle_indices(tid))
        return [v.x, v.y, v.z]
    covered = {}
    for row in rows:
        tid = row['source_triangle']
        if not isinstance(tid, int) or not 0 <= tid < count:
            raise ValueError('invalid source triangle')
        bary = row['bary']
        if len(bary) != 3 or any(len(b) != 3 or any(not math.isfinite(v) or v < -1e-8 or v > 1+1e-8 for v in b) or abs(sum(b)-1) > 1e-8 for b in bary):
            raise ValueError('invalid barycentric triangle')
        colour = row['color']
        if len(colour) != 4 or any(not math.isfinite(v) or v < 0 or v > 1 for v in colour):
            raise ValueError('invalid linear RGBA')
        a,b,c = bary
        determinant = (b[1]-a[1])*(c[2]-a[2])-(b[2]-a[2])*(c[1]-a[1])
        if determinant <= 0:
            raise ValueError('degenerate or reversed child triangle')
        covered[tid] = covered.get(tid,0.) + determinant
    for tid, area_sum in covered.items():
        if abs(area_sum-1.) > 1e-6:
            raise ValueError('child triangles do not conserve source area')
        for j, bary in enumerate([(1,0,0),(0,1,0),(0,0,1)]):
            got = dm.get_interpolated_triangle_uv(0,tid,unreal.Vector(*bary))[-1]
            want = pins[str(tid)][j]
            if max(abs(got.x-want[0]),abs(got.y-want[1])) > 1e-6:
                raise ValueError('source UV pin drift')
        matid = dm.get_triangle_material_id(tid)[0]
        if matid != 0:
            raise ValueError('flatRegionPlan only replaces slot zero')
    target = {tid for tid in range(count) if dm.get_triangle_material_id(tid)[0] == 0}
    if set(covered) != target:
        raise ValueError('plan must cover every slot-zero face exactly')
    # Preserve the already-native no-subdivision route (house palette faces).
    if len(rows) == len(covered):
        selection = dm.convert_index_array_to_mesh_selection(list(range(count)), unreal.GeometryScriptMeshSelectionType.TRIANGLES)[1]
        dm = _disconnect_along(dm, selection)
        size = (getattr(dm,'get_num_vertex_ids',None) or getattr(dm,'get_num_vertex_i_ds'))()
        colours = [[1.,1.,1.,1.] for _ in range(size)]
        # Independent corners also preserve any non-target color seams.
        for tid in range(count):
            native = [c for c in dm.get_triangle_vertex_colors(tid) if isinstance(c, unreal.LinearColor)]
            if len(native) == 3:
                for vi,c in zip(tri_ids(tid),native): colours[vi]=[c.r,c.g,c.b,c.a]
        selected = []
        for row in rows:
            ids = tri_ids(row['source_triangle']); selected.append(ids)
            for vi in ids: colours[vi] = row['color']
        return dm, colours, selected
    # Subdivided triangles get independent corners, so BAKE and MASK remain flat.
    original = dm
    all_rows = list(rows) + [{'source_triangle':tid,'bary':[[1,0,0],[0,1,0],[0,0,1]],'color':None} for tid in range(count) if tid not in covered]
    buf = unreal.GeometryScriptSimpleMeshBuffers()
    positions=[]; normals=[]; uvs=[[] for _ in range(n_uv)]; indices=[]; colours=[]; materials=[]
    for i,row in enumerate(all_rows):
        tid=row['source_triangle']; vertices=[first(original.get_vertex_position(vi)) for vi in tri_ids(tid)]
        materials.append(original.get_triangle_material_id(tid)[0])
        for weights in row['bary']:
            bary=unreal.Vector(*weights)
            positions.append(sum((v*w for v,w in zip(vertices,weights)),unreal.Vector()))
            normals.append(original.get_interpolated_triangle_normal(tid,bary)[-1])
            for channel in range(n_uv):uvs[channel].append(original.get_interpolated_triangle_uv(channel,tid,bary)[-1])
            if row['color'] is not None: colours.append(row['color'])
            else:
                c=original.get_interpolated_triangle_vertex_color(tid,bary,unreal.LinearColor(1,1,1,1))[-1]
                colours.append([c.r,c.g,c.b,c.a])
        indices.append(unreal.IntVector(i*3,i*3+1,i*3+2))
    buf.vertices=positions;buf.normals=normals;buf.triangles=indices
    for channel,values in enumerate(uvs):buf.set_editor_property('uv'+str(channel),values)
    dm=unreal.DynamicMesh();dm.append_buffers_to_mesh(buf,0,True)
    for tid,material in enumerate(materials):dm.set_triangle_material_id(tid,material,True)
    return dm, colours, [[i*3,i*3+1,i*3+2] for i in range(len(rows))]


def build_flat_region_input(corner_uvs, corner_positions, material_ids, png,
                            address_u="wrap", address_v="wrap", max_output_triangles=None):
    """Pure helper: planner input for scripts/vcol-flat-regions.py.

    corner_uvs / corner_positions: one [[u,v]x3] / [[x,y,z]x3] per source
    triangle, in source triangle id order (the same order
    apply_flat_region_plan validates). Only slot-zero faces are emitted, so the
    plan covers exactly the faces the converter replaces.
    """
    if not (len(corner_uvs) == len(corner_positions) == len(material_ids)):
        raise ValueError("corner_uvs, corner_positions and material_ids must align")
    uv0, tris, ids = [], [], []
    for tid, (uvs, pos, mat) in enumerate(zip(corner_uvs, corner_positions, material_ids)):
        if mat != 0:
            continue
        if len(uvs) != 3 or len(pos) != 3:
            raise ValueError("triangle %d needs three corners" % tid)
        a, b, c = pos
        e1 = [b[k] - a[k] for k in range(3)]
        e2 = [c[k] - a[k] for k in range(3)]
        cross = [e1[1]*e2[2]-e1[2]*e2[1], e1[2]*e2[0]-e1[0]*e2[2], e1[0]*e2[1]-e1[1]*e2[0]]
        area = 0.5 * sum(v*v for v in cross) ** 0.5
        base = len(uv0)
        uv0.extend([float(u), float(v)] for u, v in uvs)
        tris.append([[base, base + 1, base + 2], 0, area])
        ids.append(tid)
    if not tris:
        raise ValueError("mesh has no slot-zero triangles")
    out = {
        "uv_origin": "ue_top_left",
        "slots": [{"png": png, "address_u": address_u, "address_v": address_v}],
        "lods": [{"uv0": uv0, "tris": tris, "source_triangle_ids": ids}],
        "skipped_non_slot_zero": sum(1 for m in material_ids if m != 0),
    }
    if max_output_triangles is not None:
        out["max_output_triangles"] = int(max_output_triangles)
    return out


def _address_name(tex, prop):
    try:
        value = str(tex.get_editor_property(prop)).upper()
    except Exception:
        return "wrap"
    if "CLAMP" in value:
        return "clamp"
    if "MIRROR" in value:
        return "mirror"
    return "wrap"


def export_flat_region_input(mesh_path, out_dir):
    """Write <mesh>_flat_input.json + <mesh>_albedo.png for the off-editor planner.

    Read-only on assets: copies the source model LOD0 into a DynamicMesh with
    the same options the plan path uses, reads UV0 corners through the same
    interpolation the converter checks, and exports the albedo as PNG.
    """
    global FLAT_REGION_PLAN
    mesh = unreal.EditorAssetLibrary.load_asset(mesh_path)
    if not mesh:
        raise RuntimeError("missing mesh " + mesh_path)
    if mesh.get_num_lods() != 1:
        raise ValueError("flat regions currently require exactly one source LOD")
    mat_path, tex = albedo_texture(mesh)
    if not tex:
        raise RuntimeError("no albedo texture on " + mesh_path)
    prev, FLAT_REGION_PLAN = FLAT_REGION_PLAN, {}  # source-model copy options
    try:
        dm, outcome = copy_dynamic(mesh)
    finally:
        FLAT_REGION_PLAN = prev
    os.makedirs(out_dir, exist_ok=True)
    name = mesh_path.rstrip("/").split("/")[-1].split(".")[0]
    png = os.path.join(out_dir, name + "_albedo.png")
    task = unreal.AssetExportTask()
    task.object = tex
    task.filename = png
    task.automated = True
    task.prompt = False
    task.replace_identical = True
    try:
        task.exporter = unreal.TextureExporterPNG()
    except Exception:
        pass
    if not unreal.Exporter.run_asset_export_task(task) or not os.path.exists(png):
        raise RuntimeError("PNG export failed for " + tex.get_path_name())
    def first(value):
        return value[0] if isinstance(value, tuple) else value
    corner_uvs, corner_pos, mats = [], [], []
    for tid in range(dm.get_triangle_count()):
        v = first(dm.get_triangle_indices(tid))
        corner_pos.append([[p.x, p.y, p.z] for p in (first(dm.get_vertex_position(i)) for i in (v.x, v.y, v.z))])
        uvs = []
        for bary in ((1, 0, 0), (0, 1, 0), (0, 0, 1)):
            got = dm.get_interpolated_triangle_uv(0, tid, unreal.Vector(*bary))[-1]
            uvs.append([got.x, got.y])
        corner_uvs.append(uvs)
        mats.append(dm.get_triangle_material_id(tid)[0])
    data = build_flat_region_input(corner_uvs, corner_pos, mats, png,
                                   _address_name(tex, "address_x"), _address_name(tex, "address_y"))
    data["source"] = {"mesh": mesh_path, "material": mat_path, "texture": tex.get_path_name()}
    path = os.path.join(out_dir, name + "_flat_input.json")
    with open(path, "w", encoding="utf-8") as handle:
        json.dump(data, handle)
    return {"mesh": mesh_path, "input_json": path, "png": png, "copy_outcome": outcome,
            "source_triangles": len(mats), "slot_zero_triangles": len(data["lods"][0]["tris"]),
            "skipped_non_slot_zero": data["skipped_non_slot_zero"],
            "address": [data["slots"][0]["address_u"], data["slots"][0]["address_v"]],
            "next": "python scripts/vcol-flat-regions.py <input_json> plan.json, then pass plan as flatRegionPlan"}


def convert_one(mesh_path, mode=MODE, dry_run=DRY_RUN, replace_placed=REPLACE_PLACED):
    mesh = unreal.EditorAssetLibrary.load_asset(mesh_path)
    if not mesh:
        raise RuntimeError("missing mesh " + mesh_path)
    mat_path, tex = albedo_texture(mesh)
    if not tex:
        raise RuntimeError("no albedo texture on " + mesh_path)
    dm, outcome = copy_dynamic(mesh)
    if FLAT_REGION_PLAN is not None:
        if mesh.get_num_lods() != 1:
            raise ValueError('flatRegionPlan currently requires exactly one source LOD')
        dm, vert_cols, tris = apply_flat_region_plan(mesh, dm, FLAT_REGION_PLAN)
    else:
        # Sample atlas (bake in memory), split by those colors, compact, re-sample.
        # Do not commit bake RGB onto the dest — MASK overwrites vcol.
        vert_cols = sample_vertex_colors(dm, tex)
        tris = triangle_vertex_ids(dm)
        try:
            dm = split_by_baked_color(dm, vert_cols, tris)
        except Exception as exc:
            status.setdefault("color_split_err", str(exc))
        try:
            got = unreal.GeometryScript_MeshRepair.compact_mesh(dm)
            dm = got[0] if isinstance(got, tuple) else got
        except Exception:
            pass
        vert_cols = sample_vertex_colors(dm, tex)
        tris = triangle_vertex_ids(dm)
    nverts = int(unreal.GeometryScript_MeshQueries.get_vertex_count(dm))
    unique = {qcolor(c, QUANTIZE) for c in vert_cols}
    chosen = decide_mode(len(unique), len(tris), mode)
    positions = vertex_positions(dm, nverts)
    colors, params = build_masks(vert_cols, tris, chosen, positions)
    if FLAT_REGION_PLAN is not None:
        selected_vertices = {vi for tri in tris for vi in tri}
        for vi, original in enumerate(vert_cols):
            if vi not in selected_vertices:
                colors[vi] = unreal.LinearColor(*original)
    result = {
        "mesh": mesh_path,
        "material": mat_path,
        "texture": tex.get_path_name(),
        "copy_outcome": outcome,
        "flat_regions": FLAT_REGION_PLAN is not None,
        "nverts_dynamic": nverts,
        "ntris": int(dm.get_triangle_count()),
        "converted_faces": len(tris),
        "n_unique_q": len(unique),
        "chosen_mode": chosen,
        "params": params,
        "dry_run": dry_run,
        "recipe": material_recipe(chosen, FAMILY_MI or MASTER),
    }
    if dry_run:
        return result

    write_vertex_colors(dm, colors)
    short = mesh.get_name()
    dest_name = short + "_Vcol"
    dest_pkg, how = duplicate_and_commit(mesh, dm, dest_name)
    if FAMILY_MI:
        mi_pkg, mi_how = FAMILY_MI, "family"
    else:
        mi_name = "MI_" + dest_name
        mi_pkg, mi_how = make_mi(MASTER, mi_name, params, use_masks=(chosen == "MASK"))
    assign_mesh_material(dest_pkg, mi_pkg)
    result.update({
        "dest_mesh": dest_pkg,
        "dest_how": how,
        "mi": mi_pkg,
        "mi_how": mi_how,
        "recipe": material_recipe(chosen, mi_pkg),
    })
    if MAKE_CREATIVE_PROP:
        result["creative_prop"] = bind_creative_prop(dest_pkg, mi_pkg, params)
        if replace_placed:
            result["world_replace"] = replace_world_with_prop(
                mesh_path,
                result["creative_prop"].get("prop_mesh") or dest_pkg,
                result["creative_prop"]["creative_prop"],
                params,
                mi_pkg,
            )
    elif replace_placed:
        dest_mesh = unreal.EditorAssetLibrary.load_asset(dest_pkg)
        mi = unreal.EditorAssetLibrary.load_asset(mi_pkg)
        result["n_remapped"] = remap_placed(mesh_path, dest_mesh, mi, params, COLOR_APPLY)
    if SAVE_LEVEL:
        try:
            unreal.EditorLevelLibrary.save_current_level()
            result["saved"] = True
        except Exception as exc:
            result["saved"] = str(exc)[:120]
    return result


_cfg = globals().get("CONFIG")
_autorun = isinstance(_cfg, dict) and bool(_cfg.get("meshPath") or _cfg.get("mesh_path"))
if _autorun:
    apply_config(_cfg)
    try:
        if EXPORT_FLAT_INPUT:
            # Export-only: writes JSON + PNG to disk, no asset or level changes.
            status["result"] = export_flat_region_input(MESH_PATH, EXPORT_FLAT_INPUT)
        else:
            if not DEST_DIR:
                raise RuntimeError("destDir required")
            status["result"] = convert_one(MESH_PATH, MODE, DRY_RUN, REPLACE_PLACED)
        status["phase"] = "done"
    except Exception:
        import traceback
        status["phase"] = "exception"
        status["traceback"] = traceback.format_exc()
    dump()
    RESULT = status
elif DRY_RUN and MESH_PATH:
    # island pyrelay with module-level MESH_PATH still works if set before exec
    pass
