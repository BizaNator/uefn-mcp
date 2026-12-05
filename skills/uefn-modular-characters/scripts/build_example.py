"""Stock Unreal Editor Python. Import build_example(mesh_path, material_path, new_output_folder)."""
import json
import unreal as ue

def build_example(mesh_path, material_path, output_folder):
    library = ue.MutableGraphLibrary
    assets = ue.EditorAssetLibrary
    if assets.does_directory_exist(output_folder):
        raise ValueError("Use a new /Game folder for this example")
    mesh = ue.load_asset(mesh_path)
    material = ue.load_asset(material_path)
    if not isinstance(mesh, ue.SkeletalMesh) or not isinstance(material, ue.MaterialInterface):
        raise ValueError("Supply a skeletal mesh and a compatible material")
    if mesh.get_editor_property("skeleton") is None or ue.get_editor_subsystem(ue.SkeletalMeshEditorSubsystem).get_lod_count(mesh) != 1:
        raise ValueError("This example needs a saved skeleton and one mesh LOD")
    co = ue.AssetToolsHelpers.get_asset_tools().create_asset(
        "CO_Example", output_folder, ue.CustomizableObject, ue.CustomizableObjectFactory())
    graph = library.get_source_graph(co)
    root, = library.get_graph_nodes(graph)

    def node(class_name, x, y=0):
        cls = ue.load_class(None, "/Script/CustomizableObjectEditor." + class_name)
        if cls is None:
            raise ValueError("Missing graph node class " + class_name)
        return library.add_node(graph, cls, x, y)

    def set_value(n, key, value):
        error = library.set_node_property_text(n, key, value, True)
        if error:
            raise ValueError(error)

    def link(a, a_pin, b, b_pin):
        error = library.link_pins(a, a_pin, b, b_pin)
        if error:
            raise ValueError(error)

    source = node("CustomizableObjectNodeSkeletalMesh", -1800)
    set_value(source, "SkeletalMesh", mesh.get_path_name())
    make = node("CONodeSkeletalMeshMake_V2", -1100)
    pins = [line.split("\t") for line in library.list_pins(source)]
    outs = [p[1] for p in pins if p[0] == "OUT" and p[3] == "mesh"]
    if not outs:
        raise ValueError("Input mesh has no section output")
    # This one-LOD example deliberately assigns the same material to all sections.
    for i, pin in enumerate(outs):
        section = node("CONodeSkeletalMeshSection", -1450, 200*i)
        set_value(section, "Material", material.get_path_name())
        link(source, pin, section, "Mesh_Input_Pin")
        link(section, "Mesh Section_Output_Pin", make, "LOD 0")
    assembled = node("CONodeSkeletalMeshObjectMake", -750)
    set_value(assembled, "SkeletalMeshName", "Body")
    link(make, "Skeletal Mesh", assembled, "Skeletal Mesh")
    component = node("CONodeComponentSkeletalMesh", -400)
    set_value(component, "ReferenceSkeletalMesh", mesh.get_path_name())
    set_value(component, "ComponentName", "Body")
    link(assembled, "Passthrough Skeletal Mesh", component, "Passthrough Skeletal Mesh")
    link(component, "Component", root, "Components")
    library.mark_modified(co)
    if not assets.save_loaded_asset(co):
        raise RuntimeError("Graph save failed")
    ue.CustomizableObjectEditorFunctionLibrary.compile_customizable_object_synchronously(co)
    if not co.is_compiled():
        raise RuntimeError("Graph compile failed")
    instance = ue.MutableLabCatalogLibrary.create_instance_asset(co, output_folder + "/COI_Example")
    if not instance:
        raise RuntimeError("Instance creation failed")
    instance.modify()
    if not assets.save_loaded_asset(instance, False):
        raise RuntimeError("Instance save failed")
    update = json.loads(library.update_instance_blocking(instance, 60.0, True))
    if update.get("result") != "Success" or not update.get("has_any_skeletal_mesh"):
        raise RuntimeError(update)
    baked = json.loads(library.bake_instance_blocking(instance, output_folder + "/Baked",
                                                      "Example", True, False))
    if not baked.get("ok") or not baked.get("packages"):
        raise RuntimeError(baked)
    return update, baked
