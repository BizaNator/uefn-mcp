import unittest
from pathlib import Path

from package_skill import iter_pack_files


class PackageSkillTests(unittest.TestCase):
    def test_child_editor_scripts_stay_out_of_the_evidence_pack(self):
        root = Path(__file__).resolve().parents[1]
        rels = [path.relative_to(root).as_posix() for path in iter_pack_files(root)]
        self.assertTrue(any(rel.endswith("diagnose_memory_calculation.py") for rel in rels))
        self.assertFalse(any("uefn-memory-zone-spawners" in rel for rel in rels))
        self.assertFalse(any(rel.endswith("sg_bake.py") for rel in rels))


if __name__ == "__main__":
    unittest.main()
