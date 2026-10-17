import copy
import json
import tempfile
import unittest
from pathlib import Path

import sg_bake

HERE = Path(__file__).resolve().parent
SKILL = HERE.parent
TEMPLATE = SKILL / "templates" / "sg_bake_config.template.json"
EXAMPLE = SKILL / "references" / "cityofbrains_sg_bake_config.json"


class SgBakeHelperTests(unittest.TestCase):
    def setUp(self):
        self._saved = copy.deepcopy(sg_bake.CONFIG)

    def tearDown(self):
        sg_bake.CONFIG.clear()
        sg_bake.CONFIG.update(self._saved)

    def test_imports_without_editor(self):
        self.assertIsNone(sg_bake.unreal)

    def test_derived_paths(self):
        with self.assertRaises(RuntimeError):
            sg_bake.derived({"mount": None, "map": None})
        d = sg_bake.configure(mount="/MyIsland", map="/MyIsland/Maps/Main")
        self.assertEqual(d["mount"], "/MyIsland")
        self.assertEqual(d["level_root"], "/MyIsland/Maps/Main.Main:PersistentLevel.LevelEntity.LevelEntity.")
        self.assertEqual(d["assets_cls"], "/MyIsland/_Verse/Assets.")
        self.assertEqual(d["verse_prefix"], "/MyIsland/_Verse")
        with self.assertRaises(KeyError):
            sg_bake.configure(not_a_setting=1)

    def test_template_config_loads(self):
        data = json.loads(TEMPLATE.read_text(encoding="utf-8"))
        unknown = set(data) - set(sg_bake.CONFIG) - {"_comment"}
        self.assertEqual(unknown, set())
        with tempfile.TemporaryDirectory() as tmp:
            p = Path(tmp) / "cfg.json"
            p.write_text(json.dumps(data), encoding="utf-8")
            d = sg_bake.configure_from_file(p)
        self.assertEqual(d["mount"], data["mount"])
        self.assertEqual(sg_bake.CONFIG["zone_order"], data["zone_order"])

    def test_example_config_loads(self):
        d = sg_bake.configure_from_file(EXAMPLE)
        self.assertEqual(d["level_root"],
                         "/CityOfBrains/CityOfBrains.CityOfBrains:PersistentLevel.LevelEntity.LevelEntity.")
        self.assertEqual(len(sg_bake.CONFIG["spawn_kinds"]), 63)
        self.assertEqual(sg_bake.part_of("TV2_House_Body"), "shell")
        self.assertEqual(sg_bake.part_of("Kitchen"), "interior")

    def test_pack_manifest_lists_existing_files(self):
        pack = json.loads((SKILL / "pack.json").read_text(encoding="utf-8"))
        self.assertEqual(pack["name"], SKILL.name)
        for key in ("editor_scripts", "offline_scripts", "tests", "templates"):
            for rel in pack[key]:
                self.assertTrue((SKILL / rel).is_file(), rel)

    def test_part_of(self):
        parts = [[r"_Body$", "shell"], [r"^Roof", "shell"]]
        self.assertEqual(sg_bake.part_of("House_Body", parts, "interior"), "shell")
        self.assertEqual(sg_bake.part_of("RoofSet", parts, "interior"), "shell")
        self.assertEqual(sg_bake.part_of("Kitchen", parts, "interior"), "interior")
        sg_bake.configure(group_parts=parts, default_part="interior")
        self.assertEqual(sg_bake.part_of("House_Body"), "shell")

    def test_group_name_strips_uid(self):
        self.assertEqual(sg_bake.group_name("House_Body_ab12cd34ef56_3.WallTile_x"), "House_Body")
        self.assertEqual(sg_bake.group_name("Kitchen"), "Kitchen")
        self.assertEqual(sg_bake.group_name(""), "")

    def test_mesh_path_from_class(self):
        self.assertEqual(sg_bake.mesh_path_from_class("/MyIsland/_Verse/Assets.Kits-Walls-SM_Wall", "/MyIsland"),
                         "/MyIsland/Kits/Walls/SM_Wall")
        with self.assertRaises(ValueError):
            sg_bake.mesh_path_from_class("/Other/_Verse/Assets.X", "/MyIsland")

    def test_layer_from_field(self):
        self.assertEqual(sg_bake.layer_from_field("__verse_0x1A2B3C4D_Town_Main"), "Town_Main")
        self.assertEqual(sg_bake.layer_from_field("Plain"), "Plain")

    def test_zone_of_rotated_boxes_and_order(self):
        boxes = {
            "Town": [(0.0, 0.0, 100.0, 50.0, 0.0)],
            "City": [(0.0, 0.0, 1000.0, 1000.0, 0.0)],
            "Rotated": [(5000.0, 0.0, 100.0, 10.0, 90.0)],
        }
        order = [["Town", "ZoneTown"], ["Rotated", "ZoneRotated"], ["City", "ZoneCity"]]
        self.assertEqual(sg_bake.zone_of(10, 10, boxes, order, "Always"), "ZoneTown")
        self.assertEqual(sg_bake.zone_of(10, 80, boxes, order, "Always"), "ZoneCity")
        self.assertEqual(sg_bake.zone_of(5000, 90, boxes, order, "Always"), "ZoneRotated")
        self.assertEqual(sg_bake.zone_of(5090, 0, boxes, order, "Always"), "Always")
        self.assertEqual(sg_bake.zone_of(9999, 9999, boxes, order, "Always"), "Always")

    def test_visible_piece(self):
        xf = [0] * 9
        self.assertTrue(sg_bake.visible_piece({"xf": xf, "flags": {}}))
        self.assertFalse(sg_bake.visible_piece({"xf": None, "flags": {}}))
        self.assertFalse(sg_bake.visible_piece({"xf": xf, "flags": {"Visible": False}}))
        self.assertFalse(sg_bake.visible_piece({"xf": xf, "flags": {"HiddenInGame": True}}))

    def test_same_value(self):
        self.assertTrue(sg_bake.same_value("false", False))
        self.assertTrue(sg_bake.same_value(False, False))
        self.assertFalse(sg_bake.same_value("true", False))
        self.assertTrue(sg_bake.same_value("ZoneTown", "ZoneTown"))
        self.assertFalse(sg_bake.same_value("ZoneCity", "ZoneTown"))


if __name__ == "__main__":
    unittest.main()
