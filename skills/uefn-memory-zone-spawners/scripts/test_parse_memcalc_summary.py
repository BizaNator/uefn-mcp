import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from parse_memcalc_summary import column_spans, parse_file, parse_text, split_row

HERE = Path(__file__).resolve().parent
EXCERPT = HERE / "fixtures" / "memcalc_log_excerpt.txt"
FULL = HERE / "fixtures" / "memcalc_full_summary.txt"


class ParseMemcalcSummaryTests(unittest.TestCase):
    def test_excerpt_headline_numbers(self):
        out = parse_file(EXCERPT)
        self.assertTrue(out["found"])
        self.assertEqual(out["result"], "FAILED")
        self.assertEqual(out["duration_s"], 44)
        self.assertEqual(out["highest_memory_usage"], 179088)
        self.assertEqual(out["limit"], 100000)
        self.assertEqual(out["over_limit_by"], 79088)
        self.assertEqual(out["percent_of_limit"], 179.1)
        self.assertEqual(out["highest_memory_location"], {"x": 8000, "y": 14400, "z": 11200})
        self.assertEqual(out["locations_sampled"], 92160)
        self.assertEqual(out["timestamp"], "2026.10.17-18.13.38:185")
        self.assertEqual(out["blocks_found"], 1)

    def test_excerpt_top_resources(self):
        rows = parse_file(EXCERPT)["top_resources"]
        self.assertEqual(len(rows), 31)
        self.assertEqual(rows[0], {"resource": "Assets", "type": "Verse", "actor_refs": 2, "package_refs": 1,
                                   "size": 76451, "links": ["Browse to Actor"]})
        self.assertEqual(rows[1]["resource"], "_Verse")
        self.assertEqual(rows[1]["actor_refs"], 691)
        self.assertEqual(rows[1]["size"], 41472)
        prefab = [r for r in rows if r["type"] == "Entity Prefab"]
        self.assertEqual(prefab[0]["resource"], "PF_Shop_SHOP_Town_RisingDoughBakery")
        self.assertEqual(prefab[0]["links"], ["Browse to Actor", "Browse to Asset"])
        light = [r for r in rows if r["type"] == "Texture Light Profile"]
        self.assertEqual(light[0]["resource"], "TextureLightProfile02")
        unknown = [r for r in rows if r["type"] == "Unknown"]
        self.assertEqual(unknown[0]["links"], [])

    def test_verse_packages_shortcut(self):
        out = parse_file(EXCERPT)
        self.assertEqual(out["verse_packages"], {"Assets": {"size": 76451, "actor_refs": 2},
                                                 "_Verse": {"size": 41472, "actor_refs": 691}})

    def test_full_block_breakdown_and_csv(self):
        out = parse_file(FULL)
        self.assertEqual(len(out["top_resources"]), 100)
        compiled = [r for r in out["top_resources"] if r["type"] == "Compiled Blueprint Class"]
        self.assertTrue(compiled)
        self.assertEqual(compiled[0]["resource"], "Fortnite Asset")
        self.assertEqual(out["breakdown_by_type"][0], {"type": "Verse", "count": 11, "size": 122635})
        self.assertEqual(len(out["breakdown_by_type"]), 17)
        self.assertEqual(len(out["csv_files"]), 2)
        self.assertTrue(out["csv_files"][0].endswith("TopResourcesBySize-2026.10.17-18.11.16.csv"))

    def test_latest_block_wins_and_after_offset(self):
        older = FULL.read_text(encoding="utf-8").replace("179,088", "239,868").replace("Duration: 44s", "Duration: 50s")
        newer = FULL.read_text(encoding="utf-8")
        text = "noise line\n" + older + "\n[2026.10.17-18.20.00:000][1]LogTemp: other\n" + newer
        out = parse_text(text)
        self.assertEqual(out["blocks_found"], 2)
        self.assertEqual(out["highest_memory_usage"], 179088)
        with tempfile.TemporaryDirectory() as tmp:
            log = Path(tmp) / "editor.txt"
            log.write_bytes(older.encode("utf-8"))
            size = log.stat().st_size
            self.assertFalse(parse_file(log, after=size)["found"])
            with log.open("ab") as fh:
                fh.write(newer.encode("utf-8"))
            out = parse_file(log, after=size)
            self.assertTrue(out["found"])
            self.assertEqual(out["blocks_found"], 1)
            self.assertEqual(out["offset"], size)
            with self.assertRaises(ValueError):
                parse_file(log, after=log.stat().st_size + 1)

    def test_no_summary(self):
        self.assertEqual(parse_text("[2026.10.17-18.13.38:185][459]LogTemp: hello\n"),
                         {"found": False, "blocks_found": 0})

    def test_fixed_width_cells_keep_inner_spaces(self):
        spans = column_spans("------ ---- --")
        cells, rest = split_row("   A B  T X  3 Browse to Actor", spans)
        self.assertEqual(cells, ["A B", "T X", "3"])
        self.assertEqual(rest, "Browse to Actor")

    def test_cli_exit_codes(self):
        script = HERE / "parse_memcalc_summary.py"
        ok = subprocess.run([sys.executable, str(script), str(EXCERPT)], capture_output=True, text=True)
        self.assertEqual(ok.returncode, 0, ok.stderr)
        self.assertEqual(json.loads(ok.stdout)["highest_memory_usage"], 179088)
        with tempfile.TemporaryDirectory() as tmp:
            empty = Path(tmp) / "empty.txt"
            empty.write_text("nothing\n", encoding="utf-8")
            none = subprocess.run([sys.executable, str(script), str(empty)], capture_output=True, text=True)
            self.assertEqual(none.returncode, 1)
            bad = subprocess.run([sys.executable, str(script), str(Path(tmp) / "missing.txt")],
                                 capture_output=True, text=True)
            self.assertEqual(bad.returncode, 2)


if __name__ == "__main__":
    unittest.main()
