"""Exporter helper -> planner round trip (no editor needed)."""
import importlib.util, json, sys, tempfile, types, unittest
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).parents[1]
sys.modules.setdefault('unreal', types.ModuleType('unreal'))  # helper is pure Python
def load(name, rel):
    spec = importlib.util.spec_from_file_location(name, ROOT / rel)
    mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod); return mod
conv = load('vcol_convert', 'client/vcol_convert.py')
planner = load('planner', 'scripts/vcol-flat-regions.py')

class Export(unittest.TestCase):
    def test_slot_zero_only_with_world_area(self):
        d = conv.build_flat_region_input(
            [[[0, 0], [1, 0], [0, 1]], [[0, 0], [1, 0], [0, 1]], [[.5, .5], [1, .5], [.5, 1]]],
            [[[0, 0, 0], [2, 0, 0], [0, 2, 0]], [[0, 0, 0], [1, 0, 0], [0, 1, 0]], [[0, 0, 0], [0, 3, 0], [0, 0, 4]]],
            [0, 1, 0], '/tmp/a.png')
        lod = d['lods'][0]
        self.assertEqual(lod['source_triangle_ids'], [0, 2])
        self.assertEqual(d['skipped_non_slot_zero'], 1)
        self.assertAlmostEqual(lod['tris'][0][2], 2.0)
        self.assertAlmostEqual(lod['tris'][1][2], 6.0)
        self.assertEqual(lod['tris'][1][0], [3, 4, 5])
        self.assertEqual(d['uv_origin'], 'ue_top_left')

    def test_rejects_misaligned_and_empty(self):
        with self.assertRaises(ValueError):
            conv.build_flat_region_input([[[0, 0]] * 3], [], [0], 'x.png')
        with self.assertRaises(ValueError):
            conv.build_flat_region_input([[[0, 0]] * 3], [[[0, 0, 0]] * 3], [1], 'x.png')

    def test_round_trip_through_planner(self):
        with tempfile.TemporaryDirectory() as td:
            png = Path(td) / 'atlas.png'
            im = Image.new('RGB', (2, 1)); im.putdata([(255, 0, 0), (0, 0, 255)]); im.save(png)
            d = conv.build_flat_region_input([[[0, 0], [1, 0], [0, 1]]], [[[0, 0, 0], [1, 0, 0], [0, 1, 0]]], [0], str(png))
            inp = Path(td) / 'in.json'; inp.write_text(json.dumps(d))
            plan = planner.plan(json.loads(inp.read_text()))
            self.assertNotIn('upstream_git', plan)
            self.assertEqual(plan['source_uv0'][0]['0'], [[0, 0], [1, 0], [0, 1]])
            self.assertEqual({tuple(r['rgb8']) for r in plan['lods'][0]}, {(255, 0, 0), (0, 0, 255)})

    def test_clamp_texture_is_rejected_by_planner(self):
        d = conv.build_flat_region_input([[[0, 0], [1, 0], [0, 1]]], [[[0, 0, 0], [1, 0, 0], [0, 1, 0]]], [0], 'x.png', 'clamp', 'wrap')
        with self.assertRaisesRegex(AssertionError, 'wrapping'):
            planner.plan(d)

if __name__ == '__main__':
    unittest.main()
