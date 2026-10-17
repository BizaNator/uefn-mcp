"""Placed Scene Graph -> HISM bake / zone spawner conversion. Runs INSIDE the UEFN editor via run_editor_python.

UNVERIFIED: this file has not had a live editor relay run. Treat the first run as a dry run.

Modes (see references/SCRIPT_USAGE.md):
  extract        read-only manifest of every mesh piece under a placed top-level SG entity
  build          places an HISM actor (does not delete). Not a dry run.
  convert_*      places the replacement AND removes the placed SG, only when confirm=True
  remove_placed  destroys one placed SG entity, only when confirm=True

Default is a dry run. convert_* and remove_placed return {'dry_run': True, 'removed': False, ...}
unless confirm=True is passed or configure(confirm=True) was set. confirm=False on the call always
stays a dry run.

Configure first (nothing runs on exec; paths live in CONFIG):
    ns = {}
    exec(open(r'<skill>/scripts/sg_bake.py').read(), ns)
    ns['configure_from_file'](r'<my>/sg_bake_config.json')     # templates/sg_bake_config.template.json
    plan = ns['convert_to_spawner']('<TopEntityObjectName>', 'SGZ_<Name>', 'SG_Spawners/<Folder>')
    # after the plan looks right:
    ns['convert_to_spawner']('<TopEntityObjectName>', 'SGZ_<Name>', 'SG_Spawners/<Folder>', confirm=True)
Do not call build and then convert_static on the same entity: convert_static builds its own HISM.
Save only your own packages (EditorLoadingAndSavingUtils.save_packages); the save_editor MCP tool
saves every dirty package.
"""
import json
import math
import os
import re

try:  # inside the editor
    import unreal  # type: ignore
except ImportError:  # unit tests / plain python
    unreal = None

CONFIG = {
    'mount': None,                # '/ExampleProject'
    'map': None,                  # map package path, '/ExampleProject/ExampleProject'
    'out_dir': None,              # manifest folder (outside the project)
    'group_parts': [],            # [[regex on prefab group name, 'shell'|'interior'], ...]; first match wins
    'default_part': 'interior',
    'body_colour': None,          # optional runtime body tint, see templates/sg_bake_config.template.json
    'spawner_class': None,        # '/ExampleProject/_Verse.Verse-<Folder>-sg_zone_spawner'
    'spawn_kinds': {},            # master prefab class ('PF_X_C') -> sg_spawn_kind member
    'controller': None,           # placed datalayer controller actor path (zone_boxes)
    'controller_subobject': None, # its Verse object name, e.g. 'Verse-<Folder>-datalayer_controller_0'
    'zone_order': [],             # [[layer name, sg_spawn_zone member], ...] most specific first
    'zone_fallback': 'Always',
    'house_types': {},            # master prefab class -> [body variant, building_interior_kind member]
    'door': None,                 # {'bp': door Creative Prop BP, 'wall_mesh': 'SM_..', 'leaf_mesh': 'SM_..'}
    'volume_class': '/CRD_Volume/Device_Volume.Device_Volume_C',
    'volume_exclude_regex': r'(Backyard|YardSet|MailSet|CurbSet)',
    'floor_group_token': '_Floor',
    'interior_device': None,      # {'subobject', 'volume_field', 'spawn_pads_field', 'pad_class'}
    'confirm': False,             # True opts the session into convert_* / remove_placed deletion
}
MAT_WRAPPER = '/VerseEngine/_Verse/VNI/VerseAssets.Assets_material'


# ---------------------------------------------------------------------------------------------------------------------
# Config + pure helpers (no unreal)
# ---------------------------------------------------------------------------------------------------------------------
def derived(cfg=None):
    c = cfg or CONFIG
    mount = '/' + (c.get('mount') or '').strip('/')
    if mount == '/':
        raise RuntimeError('configure(mount=...) first')
    map_pkg = c.get('map') or ''
    map_name = map_pkg.rstrip('/').rsplit('/', 1)[-1]
    return {
        'mount': mount,
        'level_root': '%s.%s:PersistentLevel.LevelEntity.LevelEntity.' % (map_pkg, map_name) if map_pkg else None,
        'assets_cls': mount + '/_Verse/Assets.',
        'verse_prefix': mount + '/_Verse',
    }


def configure(cfg=None, **kw):
    """Merge settings into CONFIG (dict and/or keywords). Returns the derived paths once mount is set."""
    for src in (cfg or {}, kw):
        for k, v in src.items():
            if k not in CONFIG:
                raise KeyError('unknown sg_bake setting %r' % k)
            CONFIG[k] = v
    return derived() if CONFIG.get('mount') else {}


def configure_from_file(path):
    with open(path, encoding='utf-8') as f:
        data = json.load(f)
    data.pop('_comment', None)
    return configure(data)


def removal_allowed(confirm=None):
    """Placed Scene Graph is deleted only with an explicit boolean True.

    Per-call confirm=True or confirm=False wins over CONFIG['confirm'] (default False).
    Any other value, including a string, stays a dry run.
    """
    if confirm is True:
        return True
    if confirm is False:
        return False
    return CONFIG.get('confirm') is True


def part_of(group, group_parts=None, default=None):
    for pat, part in (CONFIG['group_parts'] if group_parts is None else group_parts):
        if re.search(pat, group):
            return part
    return CONFIG['default_part'] if default is None else default


def group_name(rel):
    """Prefab group of an entity path relative to the top entity: child name without its uid suffix."""
    return re.sub(r'_[a-z0-9]{10,16}_\d+$', '', rel.split('.')[0]) if rel else ''


def mesh_path_from_class(class_path, mount):
    """'/M/_Verse/Assets.Kits-Walls-SM_Wall' -> '/M/Kits/Walls/SM_Wall' (Verse asset class -> mesh asset)."""
    prefix = mount + '/_Verse/Assets.'
    if not class_path.startswith(prefix):
        raise ValueError('not a Verse Assets class: ' + class_path)
    return mount + '/' + class_path[len(prefix):].replace('-', '/')


def layer_from_field(name):
    """'__verse_0x1A2B_Town_Main' -> 'Town_Main' (generated Verse field name -> declared name)."""
    parts = name.split('_', 4)
    return parts[4] if len(parts) == 5 and name.startswith('__verse_0x') else name


def zone_of(x, y, boxes, zone_order=None, fallback=None):
    """First zone (in zone_order) whose rotated box holds (x, y); boxes = {layer: [(cx, cy, hx, hy, yaw)]}."""
    for layer, member in (CONFIG['zone_order'] if zone_order is None else zone_order):
        for cx, cy, hx, hy, yaw in boxes.get(layer, []):
            a = math.radians(-yaw)
            dx, dy = x - cx, y - cy
            lx, ly = dx * math.cos(a) - dy * math.sin(a), dx * math.sin(a) + dy * math.cos(a)
            if abs(lx) <= hx and abs(ly) <= hy:
                return member
    return CONFIG['zone_fallback'] if fallback is None else fallback


def same_value(got, want):
    """Device read-back compare; logic values may come back as bools or 'true'/'false' strings."""
    if isinstance(want, bool):
        return str(got).lower() == str(want).lower()
    return got == want


def visible_piece(p):
    fl = p.get('flags') or {}
    return bool(p.get('xf')) and fl.get('Visible') is not False and fl.get('HiddenInGame') is not True


# ---------------------------------------------------------------------------------------------------------------------
# Editor helpers
# ---------------------------------------------------------------------------------------------------------------------
def _path(o):
    return unreal.SystemLibrary.get_path_name(o)


def _world():
    return unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world()


def _props(obj, names):
    from editor_toolset.toolsets.object import ObjectTools
    try:
        return json.loads(ObjectTools.get_properties(obj, names))
    except Exception:
        return {}


def _comp_prop(comp, name):
    """Verse component property by friendly name (Epic EntityToolset); JSON-decoded, None if absent.
    ObjectTools.get_properties drops Verse-typed values (colours, logic), so read component fields this way."""
    try:
        return json.loads(unreal.EntityToolset.get_default_object().call_method('GetComponentProperty', (comp, name)))
    except Exception:
        return None


def _xf_list(t):
    r = t.rotation.rotator()
    return [t.translation.x, t.translation.y, t.translation.z, r.roll, r.pitch, r.yaw,
            t.scale3d.x, t.scale3d.y, t.scale3d.z]


def _transform(x):
    return unreal.Transform(unreal.Vector(x[0], x[1], x[2]), unreal.Rotator(roll=x[3], pitch=x[4], yaw=x[5]),
                            unreal.Vector(x[6], x[7], x[8]))


def extract(name):
    """Read every mesh component under a placed top-level SG entity (object name, not label) into a manifest."""
    d = derived()
    hp = d['level_root'] + name
    top = unreal.find_object(None, hp)
    if not top:
        raise RuntimeError('no placed entity ' + hp)
    proxies = {}
    for a in unreal.GameplayStatics.get_all_actors_of_class(_world(), unreal.Actor):
        if a.get_class().get_name() == 'EntityProxyActor':
            e = a.get_editor_property('Entity')
            if e and _path(e).startswith(hp):
                proxies[_path(e)] = a

    def xf(p):
        a = proxies.get(p)
        return _xf_list(a.get_components_by_class(unreal.SceneComponent)[0].get_world_transform()) if a else None

    comps, mats, insts, verse = {}, {}, {}, []
    wrapper = unreal.find_object(None, MAT_WRAPPER)
    # Generated MI instance subobjects are plain unreal.Object in Python: iterate Object and filter by class path.
    for o in unreal.ObjectIterator(unreal.Object):
        if type(o) is not unreal.Object and not isinstance(o, unreal.BaseVerseSubobject):
            continue
        try:
            cls = o.get_class()
            pn = _path(o)
        except TypeError:
            continue
        if not pn.startswith(hp + '.'):
            continue
        cp = _path(cls)
        owner, leaf = pn.rsplit('.', 1)
        if cls == wrapper:
            mi = o.get_editor_property('AssetForEditor')
            mats.setdefault(owner, {})[re.sub(r'^__verse_0x[0-9A-F]+_', '', leaf)] = _path(mi) if mi else None
        elif cp.startswith(d['assets_cls']) and ('-MI_' in cp or '-M_' in cp) and not isinstance(o, unreal.BaseEntity):
            ref = _props(o, ['assetForEditor']).get('assetForEditor', {}).get('refPath')
            insts.setdefault(owner, []).append(ref)
        elif cp.startswith(d['assets_cls']) and not isinstance(o, unreal.BaseEntity):
            comps[pn] = cp
        elif isinstance(o, unreal.BaseVerseSubobject) and not isinstance(o, unreal.BaseEntity) \
                and cp.startswith(d['verse_prefix']) and 'transform_component' not in cp:
            verse.append({'entity': owner, 'comp': leaf, 'cls': cp})

    body = CONFIG.get('body_colour') or {}
    pieces = []
    for pn, cp in comps.items():
        ent, comp = pn.rsplit('.', 1)
        rel = ent[len(hp) + 1:]
        group = group_name(rel)
        co = unreal.find_object(None, pn)
        flags = {k: _comp_prop(co, k) for k in ('Visible', 'HiddenInGame', 'Collidable', 'CastShadow')}
        pieces.append({
            'entity': ent, 'comp': comp, 'group': group, 'part': part_of(group),
            'mesh': mesh_path_from_class(cp, d['mount']),
            'xf': xf(ent), 'mats': mats.get(pn, {}), 'inst_mis': insts.get(pn, []),
            'body_tile': bool(body) and group.endswith(body.get('tile_group_suffix', '_Body'))
                         and ent.count('.') == hp.count('.') + 2 and cp.endswith(body.get('tile_mesh', '')),
            'flags': flags,
        })
    manifest = {'name': name, 'prefab': _path(top.get_class()), 'root_xf': xf(hp),
                'verse_components': verse, 'pieces': pieces, 'body_colour': None}
    if body:
        for v in verse:
            if v['cls'].endswith(body['component']):
                manifest['body_colour'] = _comp_prop(unreal.find_object(None, v['entity'] + '.' + v['comp']),
                                                     body['field'])
    if CONFIG.get('out_dir'):
        os.makedirs(CONFIG['out_dir'], exist_ok=True)
        with open(os.path.join(CONFIG['out_dir'], name + '.json'), 'w', newline='\n') as f:
            json.dump(manifest, f, indent=1)
    return manifest


def resolve_materials(piece, body_mi=None):
    """Final material per slot index, matching what the entity renders at runtime. Fails loudly on any mismatch."""
    mesh = unreal.load_asset(piece['mesh'])
    if not mesh:
        raise RuntimeError('mesh missing ' + piece['mesh'])
    slots = [str(s.material_slot_name) for s in mesh.static_materials]
    out = [None] * len(slots)
    for slot, mi in piece['mats'].items():
        if slot in slots:
            out[slots.index(slot)] = mi
        elif len(slots) == 1:
            out[0] = mi
        else:
            raise RuntimeError('slot %s not on %s %s' % (slot, piece['mesh'], slots))
    free = [i for i, m in enumerate(out) if m is None]
    if piece['inst_mis']:
        if len(piece['inst_mis']) != len(free):
            raise RuntimeError('cannot place instance MIs on %s: %s free=%s' % (piece['mesh'], piece['inst_mis'], free))
        for i, mi in zip(free, piece['inst_mis']):
            out[i] = mi
    if piece.get('body_tile') and body_mi:
        out = [body_mi] * len(slots)
    return slots, out


def body_mi_for(colour, variant):
    """Child MI of body_colour.mi_parent with the tint parameter = colour (reused when it already exists)."""
    b = CONFIG['body_colour']
    path = b['mi_folder'].rstrip('/') + '/' + b.get('mi_prefix', 'MI_Body_') + variant
    if unreal.EditorAssetLibrary.does_asset_exist(path):
        return path + '.' + path.rsplit('/', 1)[1]
    tools = unreal.AssetToolsHelpers.get_asset_tools()
    mi = tools.create_asset(path.rsplit('/', 1)[1], path.rsplit('/', 1)[0], unreal.MaterialInstanceConstant,
                            unreal.MaterialInstanceConstantFactoryNew())
    mi.set_editor_property('parent', unreal.load_asset(b['mi_parent']))
    unreal.MaterialEditingLibrary.set_material_instance_vector_parameter_value(
        mi, b.get('param', 'BaseColor_Tint'), unreal.LinearColor(colour['r'], colour['g'], colour['b'], 1.0))
    unreal.MaterialEditingLibrary.update_material_instance(mi)
    unreal.EditorAssetLibrary.save_loaded_asset(mi)
    return _path(mi)


def _add_hism(actor, name, mesh, mats):
    from editor_toolset.toolsets.actor import ActorTools
    # ActorTools.add_component takes a class object (static_class()), not a path string.
    comp = ActorTools.add_component(actor, unreal.HierarchicalInstancedStaticMeshComponent.static_class(), name)
    comp.set_editor_property('static_mesh', unreal.load_asset(mesh))
    for si, mi in enumerate(mats):
        if mi:
            comp.set_material(si, unreal.load_asset(mi.split('.')[0]))
    return comp


def build(manifest, part, label, folder, body_mi=None, exclude_meshes=()):
    """One actor holding a HISM per (mesh, materials, collision, shadow) for every visible piece of `part`.
    exclude_meshes: mesh asset names left out (e.g. the door wall + leaf that become a Creative Prop door)."""
    rx = manifest['root_xf']
    groups, skipped = {}, []
    for p in manifest['pieces']:
        if p['part'] != part:
            continue
        if p['mesh'].rsplit('/', 1)[1] in exclude_meshes:
            skipped.append((p['entity'], 'excluded ' + p['mesh'].rsplit('/', 1)[1]))
            continue
        if not p['xf']:
            skipped.append((p['entity'], 'no transform'))
            continue
        if not visible_piece(p):
            skipped.append((p['entity'], 'hidden'))
            continue
        fl = p['flags']
        slots, mats = resolve_materials(p, body_mi)
        key = (p['mesh'], tuple(mats), fl.get('Collidable') is not False, fl.get('CastShadow') is not False)
        groups.setdefault(key, []).append(p['xf'])
    eas = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    actor = eas.spawn_actor_from_class(unreal.Actor, unreal.Vector(rx[0], rx[1], rx[2]),
                                       unreal.Rotator(roll=0, pitch=0, yaw=0))
    actor.set_actor_label(label)
    actor.set_folder_path(folder)
    n = 0
    for i, ((mesh, mats, collide, shadow), xfs) in enumerate(
            sorted(groups.items(), key=lambda kv: (kv[0][0], tuple(m or '' for m in kv[0][1]), kv[0][2], kv[0][3]))):
        comp = _add_hism(actor, 'HISM_%02d_%s' % (i, mesh.rsplit('/', 1)[1][:40]), mesh, mats)
        if not collide:
            comp.set_collision_enabled(unreal.CollisionEnabled.NO_COLLISION)
        comp.set_editor_property('cast_shadow', bool(shadow))
        comp.add_instances([_transform(x) for x in xfs], False, True)
        n += len(xfs)
    return {'actor': _path(actor), 'components': len(groups), 'instances': n, 'skipped': skipped}


def remove_placed(name, confirm=None):
    """Destroy the placed top-level SG entity `name` (object name). SceneGraphScriptSubsystem.find_entity matches the
    display label, which drops the uid suffix and is ambiguous between copies, so the handle is built from the entity
    object itself. Default is a dry run: nothing is destroyed until confirm=True."""
    hp = derived()['level_root'] + name
    if not removal_allowed(confirm):
        return {'dry_run': True, 'removed': False, 'would_remove': name, 'path': hp}
    if unreal is None:
        raise RuntimeError('remove_placed needs the UEFN editor (run_editor_python) once confirm=True')
    ent = unreal.find_object(None, hp)
    if not ent:
        raise RuntimeError('no placed entity ' + hp)
    s = unreal.get_editor_subsystem(unreal.SceneGraphScriptSubsystem)
    level = unreal.find_object(None, _world().get_path_name() + ':PersistentLevel')
    h = unreal.new_object(unreal.EntityScriptHandle, outer=level)
    h.set_object_reference(ent)
    if not h.is_valid_handle():
        raise RuntimeError('no valid handle for ' + hp)
    s.destroy_entity(h)
    if unreal.find_object(None, hp):
        raise RuntimeError('still placed after destroy: ' + hp)
    return {'dry_run': False, 'removed': True, 'name': name, 'path': hp}


def convert_static(name, label, folder, confirm=None):
    """Static SG entity (no project Verse components, no interaction): every mesh into one HISM actor with exact
    per-slot MIs and flags, then the placed SG entity is removed. Refuses entities with Verse components.
    Without confirm=True this only reads the entity and returns a plan."""
    m = extract(name)
    if m['verse_components']:
        raise RuntimeError('%s has Verse components %s; not static' % (name, [v['cls'] for v in m['verse_components']]))
    if not removal_allowed(confirm):
        return {'dry_run': True, 'removed': False, 'name': name, 'would_remove': name,
                'label': label, 'folder': folder, 'pieces': len(m['pieces'])}
    for p in m['pieces']:
        p['part'] = 'shell'
    shell = build(m, 'shell', label, folder)
    remove_placed(name, confirm=True)
    return {'dry_run': False, 'removed': True, 'name': name, 'instances': shell['instances'],
            'components': shell['components'], 'skipped': len(shell['skipped'])}


# ---------------------------------------------------------------------------------------------------------------------
# Buildings: HISM shell + Creative Prop door + interior volume (interior prefab spawned by building_interior_device)
# ---------------------------------------------------------------------------------------------------------------------
def place_door(manifest, door_bp, wall_mesh, leaf_mesh, label, folder):
    """Creative Prop door (Blueprint child of GrayBox_Door_C) at the wall piece's transform, with the wall and leaf
    materials the SG pieces render (wall -> StaticMeshComponent0, leaf -> DoorComponent). The leaf position comes from
    the BP DoorOffset; leaf_error_cm reports how far it lands from the SG leaf."""
    wall = [p for p in manifest['pieces'] if p['mesh'].rsplit('/', 1)[1] == wall_mesh]
    leaf = [p for p in manifest['pieces'] if p['mesh'].rsplit('/', 1)[1] == leaf_mesh]
    if len(wall) != 1 or len(leaf) != 1:
        raise RuntimeError('expected one %s and one %s, got %d/%d' % (wall_mesh, leaf_mesh, len(wall), len(leaf)))
    w, l = wall[0], leaf[0]
    x = w['xf']
    bp = unreal.load_asset(door_bp)
    eas = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    actor = eas.spawn_actor_from_class(bp.generated_class(), unreal.Vector(x[0], x[1], x[2]),
                                       unreal.Rotator(roll=x[3], pitch=x[4], yaw=x[5]))
    actor.set_actor_label(label)
    actor.set_folder_path(folder)
    report = {}
    for comp in actor.get_components_by_class(unreal.StaticMeshComponent):
        piece = w if comp.get_name() == 'StaticMeshComponent0' else l if comp.get_name() == 'DoorComponent' else None
        if not piece:
            continue
        slots, mats = resolve_materials(piece)
        for i, mi in enumerate(mats):
            if mi:
                comp.set_material(i, unreal.load_asset(mi.split('.')[0]))
        report[comp.get_name()] = [m.rsplit('/', 1)[1] if m else None for m in mats]
    door = [c for c in actor.get_components_by_class(unreal.StaticMeshComponent) if c.get_name() == 'DoorComponent']
    lp = door[0].get_world_location() if door else None
    report['leaf_error_cm'] = round(math.dist((lp.x, lp.y, lp.z), l['xf'][:3]), 2) if lp else None
    report['actor'] = _path(actor)
    return report


def _first_hit_z(world, x, y, top=400.0, bottom=-100.0):
    hits = unreal.SystemLibrary.line_trace_multi(world, unreal.Vector(x, y, top), unreal.Vector(x, y, bottom),
                                                 unreal.TraceTypeQuery.TRACE_TYPE_QUERY1, False, [],
                                                 unreal.DrawDebugTrace.NONE, True)
    for h in hits:
        t = h.to_tuple()  # HitResult fields come back as a tuple
        actors = [v for v in t if isinstance(v, unreal.Actor)]
        if actors and 'InteriorVolume' in actors[0].get_actor_label():
            continue
        locs = [v for v in t if isinstance(v, unreal.Vector)]
        if locs and abs(locs[0].z - top) < 1.0:
            continue  # started inside a mesh (initial overlap)
        return locs[0].z if locs else None
    return None


def place_pad(m, pad_actor):
    """Move pad_actor to the clearest floor spot inside the building's floor tiles, facing the front door."""
    floor_token = CONFIG['floor_group_token']
    floors = [p['xf'] for p in m['pieces'] if floor_token in p['group'] and p['xf']]
    interior = [p['xf'] for p in m['pieces'] if part_of(p['group']) == 'interior' and p['xf']]
    if not floors:
        return None
    fz = floors[0][2]
    fx = [f[0] for f in floors]
    fy = [f[1] for f in floors]
    best = None
    x = min(fx) - 206
    while x <= max(fx) + 206:
        y = min(fy) - 206
        while y <= max(fy) + 206:
            clear = min((math.hypot(x - q[0], y - q[1]) for q in interior), default=999)
            inside = (min(fx) - 106 <= x <= max(fx) + 106) and (min(fy) - 106 <= y <= max(fy) + 106)
            if inside and clear >= 110 and (best is None or clear > best[0]):
                z = _first_hit_z(_world(), x, y, top=fz + 160.0, bottom=fz - 100.0)
                if z is not None and abs(z - fz) < 60:
                    best = (clear, x, y, z)
            y += 48
        x += 48
    if not best:
        return None
    wall = [p['xf'] for p in m['pieces'] if p['mesh'].endswith('/' + CONFIG['door']['wall_mesh'])][0]
    yaw = math.degrees(math.atan2(wall[1] - best[2], wall[0] - best[1]))
    pad_actor.modify()  # set_actor_location* on a placed actor needs modify() or the move is not saved
    pad_actor.set_actor_location_and_rotation(unreal.Vector(best[1], best[2], best[3]),
                                              unreal.Rotator(roll=0, pitch=0, yaw=yaw), False, False)
    return {'xyz': [round(best[1]), round(best[2]), round(best[3], 1)], 'yaw': round(yaw), 'clear_cm': round(best[0])}


def convert_house(name, label_prefix, folder, pad_actor=None, margin=300.0, confirm=None):
    """Whole building: manifest, HISM shell (door pieces excluded), Creative Prop front door, interior volume (building
    without yard sets + margin), optional spawn pad inside; then the placed SG building is removed. Returns what the
    building_interior_device step needs (origin, kind, volume path). Places nothing for the interior itself.
    Without confirm=True this only reads the entity and returns a plan (no MI is created or saved)."""
    m = extract(name)
    cls = m['prefab'].rsplit('.', 1)[1]
    variant, kind = CONFIG['house_types'][cls]
    if not removal_allowed(confirm):
        return {'dry_run': True, 'removed': False, 'name': name, 'would_remove': name,
                'kind': kind, 'label_prefix': label_prefix, 'folder': folder}
    body = body_mi_for(m['body_colour'], variant) if m['body_colour'] and CONFIG.get('body_colour') else None
    door = CONFIG['door']
    shell = build(m, 'shell', label_prefix + '_Shell', folder, body_mi=body,
                  exclude_meshes=(door['wall_mesh'], door['leaf_mesh']))
    dr = place_door(m, door['bp'], door['wall_mesh'], door['leaf_mesh'], label_prefix + '_FrontDoor', folder)
    core = [p['xf'] for p in m['pieces'] if p['xf'] and not re.search(CONFIG['volume_exclude_regex'], p['group'])]
    xs, ys, zs = [c[0] for c in core], [c[1] for c in core], [c[2] for c in core]
    centre = unreal.Vector((min(xs) + max(xs)) / 2, (min(ys) + max(ys)) / 2, (min(zs) + max(zs)) / 2)
    ext = ((max(xs) - min(xs)) / 2 + margin, (max(ys) - min(ys)) / 2 + margin, (max(zs) - min(zs)) / 2 + 200.0)
    eas = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    vol = eas.spawn_actor_from_class(unreal.load_object(None, CONFIG['volume_class']), centre,
                                     unreal.Rotator(roll=0, pitch=0, yaw=0))
    vol.set_actor_label(label_prefix + '_InteriorVolume')
    vol.set_folder_path(folder)
    o, e = vol.get_actor_bounds(False)
    vol.set_actor_scale3d(unreal.Vector(ext[0] / e.x, ext[1] / e.y, ext[2] / e.z))
    pad = place_pad(m, pad_actor) if pad_actor else None
    remove_placed(name, confirm=True)
    rx = m['root_xf']
    return {'dry_run': False, 'removed': True, 'name': name, 'kind': kind, 'origin': rx[:3], 'yaw': rx[5],
            'shell': shell['instances'], 'shell_components': shell['components'],
            'door_leaf_error_cm': dr['leaf_error_cm'], 'volume': _path(vol), 'pad': pad}


def wire_interior_device(device_path, volume_path, pad_actor, label, folder):
    """Volume + pad on a placed building_interior_device (set Kind with DeviceToolset SetDeviceProperty).
    interior_device config: Verse object name and the generated field names (read them once with
    ObjectTools / DeviceToolset ListDeviceProperties; they carry a __verse_0x<hash>_ prefix)."""
    cfg = CONFIG['interior_device']
    actor = unreal.find_object(None, device_path)
    vobj = unreal.find_object(None, device_path + '.' + cfg['subobject'])
    if not vobj:
        raise RuntimeError('no Verse object %s on %s' % (cfg['subobject'], device_path))
    vp = _path(vobj)
    volw = unreal.find_object(None, vp + '.' + cfg['volume_field'])
    volw.set_editor_property('SavedActor', unreal.find_object(None, volume_path))
    pads = []
    if pad_actor:
        pw = unreal.new_object(unreal.load_object(None, cfg.get('pad_class', '/CRD_PlayerSpawn/_Verse.player_spawner_device')),
                               outer=vobj, name='SpawnPads_' + pad_actor.get_actor_label())
        pw.set_editor_property('SavedActor', pad_actor)
        pads = [pw]
    vobj.set_editor_property(cfg['spawn_pads_field'], pads)
    vobj.modify()
    actor.modify()
    actor.set_actor_label(label)
    actor.set_folder_path(folder)
    return {'volume': volw.get_editor_property('SavedActor').get_actor_label(),
            'pads': [p.get_editor_property('SavedActor').get_actor_label() for p in pads]}


# ---------------------------------------------------------------------------------------------------------------------
# Spawner mode: a placed SG prefab with Verse components or interaction becomes one placed sg_zone_spawner that spawns
# the unchanged master prefab while its zone is loaded. The device carries an editor-only HISM marker of every piece
# (own actor, attached to the device, stripped at cook), so the spot stays visible in the editor.
# ---------------------------------------------------------------------------------------------------------------------
def zone_boxes():
    """Loader mutator zones of the placed datalayer controller: layer -> [(centre x, centre y, half x, half y, yaw)]."""
    root = CONFIG['controller'] + '.' + CONFIG['controller_subobject']
    out = {}
    for o in unreal.ObjectIterator(unreal.Object):
        try:
            p = unreal.SystemLibrary.get_path_name(o)
        except Exception:
            continue
        if not p.startswith(root + '.__verse_') or not p.split('.')[-1].startswith('mutator_zone_device'):
            continue
        try:
            sa = o.get_editor_property('SavedActor')
        except Exception:
            continue
        if not sa:
            continue
        layer = layer_from_field(p.split('.')[-2])
        t = sa.get_actor_transform()
        ov = [c for c in sa.get_components_by_class(unreal.PrimitiveComponent)
              if c.get_name() == 'FNE_VolumeOverlapComponent'][0]
        rs = ov.get_relative_transform().scale3d
        out.setdefault(layer, []).append((t.translation.x, t.translation.y, 256.0 * rs.x * t.scale3d.x,
                                          256.0 * rs.y * t.scale3d.y, t.rotation.rotator().yaw))
    return out


def _marker_actor(device, label):
    """Editor-only actor attached to the spawner device (its own HISM actor, parented so the two move together; the
    device keeps its own StaticMeshComponent). Stripped at cook."""
    eas = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    marker = eas.spawn_actor_from_class(unreal.Actor, device.get_actor_location(), device.get_actor_rotation())
    marker.set_actor_label(label)
    marker.set_folder_path(device.get_folder_path())
    marker.set_editor_property('is_editor_only_actor', True)
    marker.attach_to_actor(device, '', unreal.AttachmentRule.KEEP_WORLD, unreal.AttachmentRule.KEEP_WORLD,
                           unreal.AttachmentRule.KEEP_WORLD, False)
    return marker


def add_marker(device, manifest, label):
    """Editor-only, hidden-in-game, no-collision HISM copy of every visible piece (grouped by mesh + materials) on its
    own actor attached to `device`. The Verse class references no mesh, so nothing reaches the cook."""
    groups = {}
    for p in manifest['pieces']:
        if not visible_piece(p):
            continue
        slots, mats = resolve_materials(p)
        groups.setdefault((p['mesh'], tuple(mats)), []).append(p['xf'])
    if not groups:  # runtime-built kits: nothing to show; the device icon marks the spot
        return {'actor': None, 'components': 0, 'instances': 0}
    actor = _marker_actor(device, label)
    n = 0
    for i, ((mesh, mats), xfs) in enumerate(sorted(groups.items(), key=lambda kv: (kv[0][0], tuple(m or '' for m in kv[0][1])))):
        comp = _add_hism(actor, 'Marker_%02d_%s' % (i, mesh.rsplit('/', 1)[1][:40]), mesh, mats)
        comp.set_editor_property('is_editor_only', True)
        comp.set_editor_property('hidden_in_game', True)
        comp.set_editor_property('cast_shadow', False)
        comp.set_collision_enabled(unreal.CollisionEnabled.NO_COLLISION)
        comp.add_instances([_transform(x) for x in xfs], False, True)
        n += len(xfs)
    actor.modify()
    return {'actor': _path(actor), 'components': len(groups), 'instances': n}


def hide_device_in_game(dev):
    """Spawner devices are never seen in game. PlaceDevice can leave VisibleInGameComponent at 'Always Visible' with
    StaticMeshComponent0 shown: force 'Visible in Creation Only' and hide the device mesh."""
    from editor_toolset.toolsets.object import ObjectTools
    dev.modify()
    vis = [c for c in dev.get_components_by_class(unreal.ActorComponent) if c.get_name() == 'VisibleInGameComponent'][0]
    vis.modify()
    ObjectTools.set_properties(vis, json.dumps({'visibleDuringPhase': 'Visible in Creation Only'}))
    for sm in dev.get_components_by_class(unreal.StaticMeshComponent):
        if sm.get_name() == 'StaticMeshComponent0':
            sm.modify()
            sm.set_editor_property('hidden_in_game', True)


def place_spawner(class_path, xf, props):
    """DeviceToolset PlaceDevice (callable from Python) at xf, then SetDeviceProperty for each props item
    (value JSON-encoded) and a GetDeviceProperties read-back. Returns the new device actor."""
    eas = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
    d = unreal.DeviceToolset.get_default_object()
    before = set(a.get_path_name() for a in eas.get_all_level_actors())
    d.call_method('PlaceDevice', (unreal.SoftObjectPath(class_path), _transform(xf)))
    new = [a for a in eas.get_all_level_actors()
           if a.get_path_name() not in before and a.get_class().get_name() == 'VerseDevice_C']
    if len(new) != 1:
        raise RuntimeError('PlaceDevice made %d devices' % len(new))
    dev = new[0]
    for k, v in props.items():
        d.call_method('SetDeviceProperty', (dev, k, json.dumps(v)))
    got = json.loads(d.call_method('GetDeviceProperties', (dev, list(props))))
    bad = {k: (v, got.get(k)) for k, v in props.items() if not same_value(got.get(k), v)}
    if bad:
        raise RuntimeError('device read-back mismatch %s' % bad)
    return dev


def _finish_spawner(dev, label, folder, marker_manifest):
    dev.set_actor_label(label)
    dev.set_folder_path(folder)
    hide_device_in_game(dev)
    marker = add_marker(dev, marker_manifest, label + '_Marker')
    dev.modify()
    return marker


def convert_to_spawner(name, label, folder, boxes=None, zone=None, despawn_with_zone=True, confirm=None):
    """Placed SG prefab -> sg_zone_spawner at the prefab root (kind from spawn_kinds, zone from the loader zones) with
    an editor-only HISM marker; then the placed SG is removed. Returns a receipt row.
    Without confirm=True this reads the entity and returns the plan. It does not place or delete."""
    m = extract(name)
    cls = m['prefab'].rsplit('.', 1)[1]
    kind = CONFIG['spawn_kinds'].get(cls)
    if not kind:
        raise RuntimeError('%s: no sg_spawn_kind for %s (add an enum member, a MakeSgSpawn case and a spawn_kinds row)'
                           % (name, cls))
    rx = m['root_xf']
    if zone is None:
        zone = zone_of(rx[0], rx[1], boxes if boxes is not None else zone_boxes())
    props = {'kind': kind, 'zone': zone}
    if not despawn_with_zone:
        props['despawnWithZone'] = False
    if not removal_allowed(confirm):
        return {'dry_run': True, 'removed': False, 'name': name, 'would_remove': name,
                'kind': kind, 'zone': zone, 'props': props, 'label': label, 'folder': folder}
    dev = place_spawner(CONFIG['spawner_class'], rx, props)
    marker = _finish_spawner(dev, label, folder, m)
    remove_placed(name, confirm=True)
    return {'dry_run': False, 'removed': True, 'name': name, 'kind': kind, 'zone': zone,
            'device': dev.get_path_name(), 'origin': [round(v) for v in rx[:3]], 'yaw': round(rx[5], 1),
            'marker': marker['actor'], 'marker_instances': marker['instances'],
            'marker_components': marker['components']}


def convert_to_subclass_spawner(name, spawner_class, label, folder, copy_fields=None, extra_props=None,
                                marker_entity=None, also_remove=(), boxes=None, confirm=None):
    """Loose SG entity whose runtime Verse component builds the content (e.g. a store kit) -> a sg_zone_spawner
    subclass whose MakeSpawn rebuilds it. copy_fields = {component class suffix: {component field: device property}}
    copies per-spot settings onto the device. marker_entity: a separate placed mesh prefab whose pieces become the
    marker (removed too). also_remove: more placed entities to remove after the device is wired."""
    m = extract(name)
    props = dict(extra_props or {})
    for suffix, fields in (copy_fields or {}).items():
        comps = [v for v in m['verse_components'] if v['cls'].endswith(suffix)]
        if len(comps) != 1:
            raise RuntimeError('%s: expected one %s, got %d' % (name, suffix, len(comps)))
        co = unreal.find_object(None, comps[0]['entity'] + '.' + comps[0]['comp'])
        for field, prop in fields.items():
            props[prop] = _comp_prop(co, field)
    rx = m['root_xf']
    props.setdefault('zone', zone_of(rx[0], rx[1], boxes if boxes is not None else zone_boxes()))
    extras = ([marker_entity] if marker_entity else []) + list(also_remove)
    if not removal_allowed(confirm):
        return {'dry_run': True, 'removed': False, 'name': name, 'would_remove': name,
                'also_would_remove': extras, 'props': props, 'label': label, 'folder': folder}
    marker_m = extract(marker_entity) if marker_entity else m
    dev = place_spawner(spawner_class, rx, props)
    marker = _finish_spawner(dev, label, folder, marker_m)
    for extra in extras:
        remove_placed(extra, confirm=True)
    remove_placed(name, confirm=True)
    return {'dry_run': False, 'removed': True, 'name': name, 'props': props, 'device': dev.get_path_name(),
            'origin': [round(v) for v in rx[:3]], 'yaw': round(rx[5], 1),
            'marker': marker['actor'], 'marker_instances': marker['instances']}
