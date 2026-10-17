import unittest

import memcalc_charge_audit as audit

MOUNT = "/MyIsland"
MAP = "/MyIsland/Maps/Main"
EA = "/MyIsland/__ExternalActors__/Maps/Main/"


class PathHelperTests(unittest.TestCase):
    def test_editor_import_is_optional(self):
        self.assertIsNone(audit.unreal)
        with self.assertRaises(RuntimeError):
            audit.run(MOUNT, MAP)

    def test_normalize_mount(self):
        self.assertEqual(audit.normalize_mount("MyIsland"), "/MyIsland")
        self.assertEqual(audit.normalize_mount("/MyIsland/"), "/MyIsland")
        for bad in ("", "/", "/A/B"):
            with self.assertRaises(ValueError):
                audit.normalize_mount(bad)

    def test_package_of(self):
        self.assertEqual(audit.package_of("/MyIsland/Maps/Main.Main:PersistentLevel.Dev_1"), "/MyIsland/Maps/Main")
        self.assertEqual(audit.package_of("/MyIsland/_Verse/Assets.Thing"), "/MyIsland/_Verse/Assets")
        self.assertEqual(audit.package_of(EA + "0/AB/XYZ"), EA + "0/AB/XYZ")

    def test_targets(self):
        self.assertEqual(audit.target_packages("MyIsland"),
                         {"assets": "/MyIsland/_Verse/Assets", "verse": "/MyIsland/_Verse"})

    def test_map_scope(self):
        scope = audit.map_scope(MOUNT, MAP + ".Main")
        self.assertEqual(scope["map"], MAP)
        self.assertEqual(scope["prefixes"][0], EA)
        self.assertEqual(scope["prefixes"][1], "/MyIsland/__ExternalObjects__/Maps/Main/")
        with self.assertRaises(ValueError):
            audit.map_scope(MOUNT, "/Other/Map")

    def test_filter_map_referencers(self):
        scope = audit.map_scope(MOUNT, MAP)
        refs = [
            EA + "1/AA/DEV",
            EA + "1/AA/DEV",  # duplicate
            MAP,
            "/MyIsland/__ExternalActors__/Maps/MainOld/1/AA/X",  # sibling map with a shared name prefix
            "/MyIsland/__ExternalActors__/Maps/Other/2/BB/Y",
            "/MyIsland/_Verse",
            "/MyIsland/Prefabs/PF_Shop",
        ]
        self.assertEqual(audit.filter_map_referencers(refs, scope), sorted([EA + "1/AA/DEV", MAP]))

    def test_group_referencers(self):
        g = audit.group_referencers({"assets": ["a", "b"], "verse": ["b", "c"]})
        self.assertEqual(g, {"assets_and_verse": ["b"], "assets_only": ["a"], "verse_only": ["c"]})

    def test_is_asset_instance(self):
        assets = "/MyIsland/_Verse/Assets"
        self.assertTrue(audit.is_asset_instance("Assets_material"))
        self.assertTrue(audit.is_asset_instance("VerseMaterialInstance_1"))
        self.assertTrue(audit.is_asset_instance("UI-UW_Inspect", "/MyIsland/_Verse/Assets.UI-UW_Inspect", assets))
        self.assertFalse(audit.is_asset_instance("transform_component", "/Verse.org/SceneGraph.transform_component",
                                                 assets))
        self.assertFalse(audit.is_asset_instance("my_device", "/MyIsland/_Verse.my_device", assets))

    def test_property_paths(self):
        owner = MAP + ".Main:PersistentLevel.Dev_1"
        sub = owner + ".Verse_0.__verse_0x34874C7C_InspectUI"
        rel = audit.relative_property_path(owner, sub)
        self.assertEqual(rel, "Verse_0.__verse_0x34874C7C_InspectUI")
        self.assertEqual(audit.readable_property_path(rel), "Verse_0.InspectUI")
        self.assertIsNone(audit.relative_property_path(owner, MAP + ".Main:PersistentLevel.Dev_10.X"))
        self.assertEqual(audit.clean_verse_name("__verse_0xAB_Flash_Set"), "Flash_Set")


class ReportTests(unittest.TestCase):
    def test_build_report(self):
        dev = EA + "1/AA/DEV"
        veh = EA + "2/BB/VEH"
        other = EA + "3/CC/SPAWNER"
        refs = {
            "assets": [dev, veh, "/MyIsland/Prefabs/PF_Shop"],
            "verse": [dev, other, "/MyIsland/Prefabs/PF_Shop", "/MyIsland/__ExternalActors__/Maps/Other/9/ZZ/Q"],
        }
        actors = {dev: {"label": "InteractionController", "class": "VerseDevice_C", "path": "p1"},
                  other: {"label": "SGZ_Shop", "class": "VerseDevice_C", "path": "p3"}}
        subs = {dev: [{"property": "Verse_0.__verse_0x1_InspectUI", "readable": "Verse_0.InspectUI",
                       "class": "UI-UW_Inspect", "class_path": "/MyIsland/_Verse/Assets.UI-UW_Inspect",
                       "asset": None}]}
        r = audit.build_report(MOUNT, MAP, refs, actors, subs, verse_depends_on_assets=False)
        self.assertEqual(r["mount"], MOUNT)
        self.assertEqual(r["map"], MAP)
        a = r["targets"]["assets"]
        self.assertEqual(a["package"], "/MyIsland/_Verse/Assets")
        self.assertEqual(a["referencers_total"], 3)
        self.assertEqual(a["map_referencers"], 2)
        self.assertEqual([row["package"] for row in a["rows"]], [dev, veh])
        self.assertEqual(a["rows"][0]["label"], "InteractionController")
        self.assertEqual(a["rows"][0]["asset_instances"][0]["readable"], "Verse_0.InspectUI")
        self.assertIsNone(a["rows"][1]["label"])  # not loaded
        self.assertEqual(a["rows"][1]["asset_instances"], [])
        v = r["targets"]["verse"]
        self.assertEqual(v["map_referencers"], 2)
        self.assertNotIn("asset_instances", v["rows"][0])
        self.assertEqual(r["groups"], {"assets_and_verse": [dev], "assets_only": [veh], "verse_only": [other]})
        s = r["summary"]
        self.assertEqual(s["assets_map_referencers"], 2)
        self.assertEqual(s["verse_map_referencers"], 2)
        self.assertFalse(s["verse_depends_on_assets"])
        self.assertEqual(s["assets_actors"], ["InteractionController", veh])
        self.assertIn("lazify", s["next"])

    def test_clean_map_says_so(self):
        r = audit.build_report(MOUNT, MAP, {"assets": ["/MyIsland/Prefabs/PF_Shop"], "verse": []}, {}, {}, None)
        self.assertEqual(r["summary"]["assets_map_referencers"], 0)
        self.assertIn("No map package", r["summary"]["next"])


if __name__ == "__main__":
    unittest.main()
