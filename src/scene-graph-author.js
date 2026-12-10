// Copyright (c) 2026 Biloxi Studios Inc. Licensed under the MIT License.
//
// author_scene_graph_entities — Scene Graph entities (+ optional prefab) from a
// JSON spec, against a RUNNING UEFN editor. Port of the proven sg_author.py
// (UEFN 42.30, 2026-10-03, item-kit project).
//
// Two editor endpoints, both loopback:
//  * Epic/Valkyrie in-editor MCP (src/epic-mcp-client.js) — EntityToolset
//    FindEntities / CreateEntity / AddComponent / SetComponentProperty /
//    GetComponentProperty.
//  * uefn-mcp python relay (src/editor-python-client.js, :8765) — what the
//    toolset cannot do: Assets_texture wrapper objects for Verse `texture`
//    fields, and prefab creation via SceneGraphScriptSubsystem.
//
// Value kinds per component property:
//  * plain JSON            -> SetComponentProperty(value = JSON text) + readback
//  * {"$texture": path}    -> Assets_texture wrapper under the component
//                             (assetForEditor = texture), then
//                             SetComponentProperty({"refPath": wrapper})
//  * {"$message": text}    -> NOT settable (Verse_message keeps its text
//                             natively); recorded in receipt.manual_messages
//  * material asset        -> no serializer. A plain {refPath} object is
//                             forwarded as JSON (untested on a material slot).
//                             {"$material": ...} is not interpreted.
// Nothing is saved except the prefab package this run creates.

import { runEditorPython } from './editor-python-client.js';
import { planSceneGraphComponentAdd } from './component-ownership-43.js';

export const ENTITY_CLASS = '/EntityFramework/_Verse/VNI/Entity.entity';
export const ENTITY_TOOLSET = 'ValkyrieToolset.EntityToolset';
export const ASSETS_TEXTURE_CLASS = '/VerseEngine/_Verse/VNI/VerseAssets.Assets_texture';

const TEXTURE_TIMEOUT_SEC = 120;
const PREFAB_TIMEOUT_SEC = 180;

// A JSON string literal is a valid Python string literal (\" \\ \n \uXXXX ...).
function pyArgs(obj) {
  return JSON.stringify(JSON.stringify(obj));
}

/** Python for one texture wrapper: new_object(Assets_texture, component, "Assets_texture_<field>"). */
export function buildTextureWrapperPython({ component, texture, field }) {
  return `
import unreal, json
A = json.loads(${pyArgs({ component, texture, field })})
comp = unreal.find_object(None, A["component"])
cls = unreal.load_class(None, ${JSON.stringify(ASSETS_TEXTURE_CLASS)})
tex = unreal.EditorAssetLibrary.load_asset(A["texture"])
if comp is None or tex is None:
    raise RuntimeError("component or texture not found: %s / %s" % (A["component"], A["texture"]))
name = "Assets_texture_" + A["field"]
w = unreal.find_object(None, A["component"] + "." + name) or unreal.new_object(cls, comp, name)
w.set_editor_property("assetForEditor", tex)
RESULT = {"wrapper": w.get_path_name(), "asset": w.get_editor_property("assetForEditor").get_path_name()}
`;
}

/**
 * Python for the prefab step. `entities` is [[createdObjectName, specName], ...];
 * each is resolved with find_entity(level, name) trying both names in order.
 */
export function buildPrefabPython({ name, packagePath, entities }) {
  return `
import unreal, json
A = json.loads(${pyArgs({ name, package_path: packagePath, entities })})
s = unreal.get_editor_subsystem(unreal.SceneGraphScriptSubsystem)
world = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world()
level = unreal.find_object(None, world.get_path_name() + ":PersistentLevel")
handles = []
for names in A["entities"]:
    h = None
    for n in names:
        h = s.find_entity(level, n)
        if h is not None and h.is_valid_handle():
            break
    if h is None or not h.is_valid_handle():
        raise RuntimeError("entity not found by name: " + repr(names))
    handles.append(h)
if not s.can_create_prefab_from_entities(handles):
    raise RuntimeError("can_create_prefab_from_entities is false for " + repr(A["entities"]))
if unreal.EditorAssetLibrary.does_asset_exist(A["package_path"]):
    raise RuntimeError("prefab already exists (refusing to overwrite): " + A["package_path"])
p = s.create_empty_prefab(A["name"], A["package_path"])
inst = s.create_prefab_from_entities(handles, p)
saved = unreal.EditorAssetLibrary.save_asset(A["package_path"], only_if_is_dirty=False)
def tree(h, depth=0):
    o = h.get_object_reference()
    return {"name": h.get_name(), "object": o.get_path_name() if o else None,
            "class": o.get_class().get_path_name() if o else None,
            "components": [c.get_object_reference().get_class().get_name() for c in h.get_components() if c.get_object_reference()],
            "children": [tree(c, depth + 1) for c in h.get_children()] if depth < 4 else "..."}
RESULT = {"prefab": p.get_path_name() if p else None, "saved": saved, "instance": tree(inst) if inst else None}
`;
}

/** Throws on a spec the loop cannot run. Shape only; the editor validates classes. */
export function validateSpec(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) throw new Error('spec must be an object');
  if (spec.schema_version !== undefined && spec.schema_version !== 1) {
    throw new Error(`unsupported schema_version ${JSON.stringify(spec.schema_version)} (expected 1)`);
  }
  if (!Array.isArray(spec.entities) || spec.entities.length === 0) throw new Error('spec.entities must be a non-empty array');
  spec.entities.forEach((ent, i) => {
    if (!ent || typeof ent.name !== 'string' || !ent.name.trim()) throw new Error(`entities[${i}].name is required`);
    for (const [j, comp] of (ent.components || []).entries()) {
      if (!comp || typeof comp.class !== 'string' || !comp.class.trim()) {
        throw new Error(`entities[${i}].components[${j}].class is required`);
      }
    }
  });
  if (spec.prefab != null) {
    const pf = spec.prefab;
    if (typeof pf.name !== 'string' || !pf.name.trim() || typeof pf.package_path !== 'string' || !pf.package_path.trim()) {
      throw new Error('spec.prefab needs name and package_path');
    }
  }
}

/** Same duplicate test as sg_author.py: displayName's leading "_" tokens equal the spec name's tokens. */
export function nameAlreadyExists(name, existing) {
  const want = String(name).split('_');
  return (Array.isArray(existing) ? existing : []).some((e) => {
    const got = String(e?.displayName ?? '').split('_').slice(0, want.length);
    return got.length === want.length && got.every((t, i) => t === want[i]);
  });
}

function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function errText(err, n) {
  return String(err?.message ?? err).slice(0, n);
}

/** Default relay: run Python through uefn_pyrelay and return RESULT, throwing on !ok. */
export async function relayPython(code, timeoutSec = TEXTURE_TIMEOUT_SEC) {
  const out = await runEditorPython(code, { timeoutMs: timeoutSec * 1000 });
  if (!out?.ok) throw new Error('relay: ' + String(out?.error).slice(-800));
  return out.result;
}

/**
 * Run the authoring loop.
 * @param {object} spec  schema v1 (see skills/scene-graph-author/SKILL.md)
 * @param {{ epic: { callToolset?: Function, call?: Function }, relay?: Function, dryRun?: boolean }} io
 *   epic.callToolset(toolset, tool, args) or epic.call(tool, args) -> returnValue
 *   relay(code, timeoutSec) -> RESULT (throws on relay error)
 * @returns receipt. A transport failure on CreateEntity/AddComponent throws
 *   (as sg_author.py does) with err.receipt holding the partial receipt.
 */
export async function authorSceneGraphEntities(spec, { epic, relay = relayPython, dryRun = false } = {}) {
  validateSpec(spec);
  const dry = Boolean(dryRun);
  const call = (tool, args) => (typeof epic?.callToolset === 'function'
    ? epic.callToolset(ENTITY_TOOLSET, tool, args)
    : epic.call(tool, args));
  const rec = { schema_version: 1, started: stamp(), dry_run: dry, entities: [], manual_messages: [], errors: [] };

  try {
    for (const ent of spec.entities) {
      const er = { name: ent.name, components: [] };
      rec.entities.push(er);
      const existing = dry ? [] : await call('FindEntities', { nameFilter: ent.name });
      if (nameAlreadyExists(ent.name, existing || [])) {
        er.note = 'entity with this name already exists; refusing to create a duplicate';
        rec.errors.push(`${ent.name}: exists`);
        continue;
      }
      const t = ent.transform || {};
      const loc = t.location || [0, 0, 0];
      const rot = t.rotation || [0, 0, 0];
      const scl = t.scale || [1, 1, 1];
      const args = {
        entityClass: { refPath: ent.class || ENTITY_CLASS },
        name: ent.name,
        transform: {
          location: { x: loc[0], y: loc[1], z: loc[2] },
          rotation: { pitch: rot[0], yaw: rot[1], roll: rot[2] },
          scale: { x: scl[0], y: scl[1], z: scl[2] },
        },
      };
      const ownedBlock = (ent.components || [])
        .map((comp) => planSceneGraphComponentAdd(comp, ent.name))
        .find((plan) => plan.action === 'error');
      if (ownedBlock) {
        er.note = ownedBlock.error;
        rec.errors.push(`${ent.name}: ${ownedBlock.error}`);
        continue;
      }
      if (dry) {
        er.would_create = args;
        er.would_add = (ent.components || []).map((comp) => {
          const plan = planSceneGraphComponentAdd(comp, ent.name);
          return {
            class: comp.class,
            properties: comp.properties || {},
            ...(plan.action === 'remove_then_add' ? { remove_from: plan.source } : {}),
          };
        });
        continue;
      }
      const made = await call('CreateEntity', args);
      er.entity = made.entity.refPath;
      for (const comp of ent.components || []) {
        const cr = { class: comp.class, properties: {} };
        er.components.push(cr);
        const plan = planSceneGraphComponentAdd(comp, er.entity);
        if (plan.action === 'remove_then_add') {
          await call('RemoveComponent', {
            entity: { refPath: plan.source },
            componentClass: { refPath: plan.classRef },
          });
          cr.removed_from = plan.source;
        }
        const c = await call('AddComponent', { entity: { refPath: er.entity }, componentClass: { refPath: comp.class } });
        const cpath = c.component.refPath;
        cr.component = cpath;
        for (const [prop, val] of Object.entries(comp.properties || {})) {
          try {
            const isObj = val && typeof val === 'object' && !Array.isArray(val);
            if (isObj && '$message' in val) {
              rec.manual_messages.push({ entity: ent.name, component: cpath, property: prop, text: val.$message });
              cr.properties[prop] = { manual: val.$message };
              continue;
            }
            let value;
            if (isObj && '$texture' in val) {
              const w = await relay(buildTextureWrapperPython({ component: cpath, texture: val.$texture, field: prop }), TEXTURE_TIMEOUT_SEC);
              cr.properties[prop] = { wrapper: w?.wrapper };
              value = JSON.stringify({ refPath: w.wrapper });
            } else {
              value = JSON.stringify(val);
            }
            await call('SetComponentProperty', { component: { refPath: cpath }, propertyName: prop, value });
            const readback = await call('GetComponentProperty', { component: { refPath: cpath }, propertyName: prop });
            cr.properties[prop] = { ...(cr.properties[prop] || {}), set: val, readback };
          } catch (err) {
            cr.properties[prop] = { error: errText(err, 300) };
            rec.errors.push(`${ent.name}.${prop}: ${errText(err, 200)}`);
          }
        }
      }
    }

    const pf = spec.prefab;
    if (pf && !dry && rec.errors.length === 0) {
      rec.prefab = await relay(buildPrefabPython({
        name: pf.name,
        packagePath: pf.package_path,
        entities: rec.entities.map((r) => [String(r.entity).split('.').pop(), r.name]),
      }), PREFAB_TIMEOUT_SEC);
    } else if (pf) {
      rec.prefab = 'skipped (dry run or earlier errors)';
    }
  } catch (err) {
    rec.errors.push(`fatal: ${errText(err, 400)}`);
    rec.finished = stamp();
    rec.ok = false;
    err.receipt = rec;
    throw err;
  }

  rec.finished = stamp();
  rec.ok = rec.errors.length === 0;
  return rec;
}
