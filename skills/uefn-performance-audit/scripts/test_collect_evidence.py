"""Offline collector fixtures; no live editor, user logs or network."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from collect_evidence import PRIMITIVE_HEADER, collect, expanded_path, parse_primitive_stats, stable_copy
from audit_capture_bundle import sha256_file


class CollectorTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.source = self.root / "Logs"
        self.source.mkdir()
        (self.source / "active.log").write_text("stable fixture", encoding="utf-8")
        (self.source / "old.log").write_text("older fixture", encoding="utf-8")
        self.config = self.root / "config.json"
        self.data = {"schema_version": 1, "sources": [{"id": "logs", "kind": "uefn_log", "directory": str(self.source), "recursive": True}]}

    def run_collect(self):
        self.config.write_text(json.dumps(self.data), encoding="utf-8")
        return collect(self.config, self.root / "out")

    def test_inventory_all_including_historical(self):
        receipt = self.run_collect()
        self.assertEqual(receipt["status"], "COMPLETE")
        self.assertEqual(receipt["summary"]["copied_files"], 2)
        manifest = json.loads((self.root / "out/manifest.json").read_text())
        self.assertTrue(all(check["status"] == "unknown" for check in manifest["checks"]))
        self.assertTrue(all(artifact["run_association"] == "unverified" for artifact in manifest["artifacts"]))
        self.assertEqual(manifest["run"]["module_version"], "UNKNOWN")

    def test_copy_cap_keeps_complete_inventory_and_skip_reasons(self):
        self.data["limits"] = {"max_files": 1}
        receipt = self.run_collect()
        self.assertEqual(receipt["status"], "INCOMPLETE")
        self.assertEqual(receipt["summary"]["inventory_records"], 2)
        self.assertEqual(receipt["summary"]["skipped_files"], 1)
        self.assertTrue(any("cap" in row.get("reason", "") for row in receipt["files"]))

    def test_depth_cap_explicit_incomplete(self):
        (self.source / "nested").mkdir()
        (self.source / "nested/sub.log").write_text("fixture")
        self.data["limits"] = {"max_depth": 0}
        receipt = self.run_collect()
        self.assertEqual(receipt["status"], "INCOMPLETE")
        self.assertFalse(receipt["summary"]["inventory_complete"])

    def test_output_overlap_rejected_before_writes(self):
        self.config.write_text(json.dumps(self.data))
        with self.assertRaisesRegex(ValueError, "overlap"):
            collect(self.config, self.source / "unsafe_output")
        self.assertFalse((self.source / "unsafe_output").exists())

    def test_missing_environment_not_literal_path(self):
        with patch.dict(os.environ, {}, clear=True):
            with self.assertRaisesRegex(ValueError, "environment variable"):
                expanded_path("${ABSENT}/Logs")

    def test_changed_file_discarded_without_retry(self):
        original_hash = sha256_file
        path = self.source / "active.log"
        def alter_after_hash(target):
            result = original_hash(target)
            target.write_text("different file size", encoding="utf-8")
            return result
        with patch("collect_evidence.sha256_file", side_effect=alter_after_hash):
            with self.assertRaisesRegex(OSError, "changed"):
                stable_copy(path, self.root / "archived.log")
        self.assertFalse((self.root / "archived.log").exists())

    def test_locked_file_receipt_no_native_retry(self):
        with patch("collect_evidence.stable_copy", side_effect=PermissionError("fixture locked")) as copy:
            receipt = self.run_collect()
        self.assertEqual(copy.call_count, 2)
        self.assertEqual(receipt["status"], "INCOMPLETE")
        self.assertEqual(receipt["summary"]["skipped_files"], 2)
        self.assertTrue(all("locked" in row["reason"].lower() for row in receipt["files"]))

    def test_primitive_header_and_unquoted_actor_list(self):
        path = self.source / "primitive.csv"
        actor = '("Actor1","Actor2")'
        fields = ["Mesh", actor, "StaticMesh"] + [str(i) for i in range(1, 18)]
        path.write_text(",".join(PRIMITIVE_HEADER) + ",\n" + ",".join(fields) + ",\n", encoding="utf-8")
        parsed = parse_primitive_stats(path, path, sha256_file(path))
        self.assertEqual(parsed["parsed_rows"], 1)
        self.assertEqual(parsed["rows"][0]["Actor(s)"], actor)
        self.assertEqual(parsed["rows"][0]["Size"], 6)
        self.assertIn("editor-KB", parsed["size_unit"])

    def test_unknown_primitive_columns_never_guessed(self):
        path = self.source / "primitive.csv"
        path.write_text("Asset,Memory\nMesh,10\n")
        with self.assertRaisesRegex(ValueError, "Unrecognized"):
            parse_primitive_stats(path, path, sha256_file(path))

    def test_primitive_footer_grouped_numbers_is_not_a_mesh(self):
        path = self.source / "primitive.csv"
        fields = ["", "", ""] + ["21 078"] + ["0"] * 16
        path.write_text(",".join(PRIMITIVE_HEADER) + ",\n" + ",".join(fields) + ",\n", encoding="utf-8")
        parsed = parse_primitive_stats(path, path, sha256_file(path))
        self.assertEqual(parsed["parsed_rows"], 0)
        self.assertEqual(parsed["parse_problems"], [])
        self.assertEqual(parsed["reported_totals"][0]["Count"], 21078)

    def test_large_actor_field_uses_bounded_limit(self):
        path = self.source / "primitive.csv"
        actor = "A" * 200000
        fields = ["Mesh", actor, "StaticMesh"] + ["1"] * 17
        path.write_text(",".join(PRIMITIVE_HEADER) + ",\n" + ",".join(fields) + ",\n", encoding="utf-8")
        parsed = parse_primitive_stats(path, path, sha256_file(path))
        self.assertEqual(parsed["parsed_rows"], 1)
        self.assertEqual(len(parsed["rows"][0]["Actor(s)"]), 200000)

    def test_missing_optional_directory_visible(self):
        self.data["sources"].append({"id": "optional", "directory": str(self.root / "notthere"), "required": False})
        receipt = self.run_collect()
        self.assertEqual(receipt["status"], "COMPLETE")
        self.assertTrue(any(issue["reason"] == "Source directory missing" for issue in receipt["issues"]))


if __name__ == "__main__":
    unittest.main()
