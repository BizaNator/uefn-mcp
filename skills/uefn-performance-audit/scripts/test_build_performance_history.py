"""Regression tests for normalized UEFN audit history and offline report output."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest

from build_performance_history import RUN_SCHEMA, build, normalize_run, parse_log_metrics


class PerformanceHistoryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.source = self.root / "evidence"
        self.source.mkdir()
        (self.source / "MemoryTestResults-TopResourcesBySize-2026.10.11-23.00.00.csv").write_text(
            "Resource,Type,# Actor Refs,# Package Refs,Size\n"
            "Assets,Verse,3,35,95168\n_Verse,Verse,500,35,75789\n",
            encoding="utf-8",
        )
        (self.source / "MemoryTestResults-TopResourcesBreakdownByType-2026.10.11-23.00.00.csv").write_text(
            "Type,#,Size\nVerse,17,178702\nStatic Mesh,30,9078\n", encoding="utf-8"
        )
        (self.source / "project_size_v2126_by_package.csv").write_text(
            "Item,DownloadSizeBytes,UploadSizeBytes\nAssets,1000000,2000000\n_Verse,3000000,4000000\n",
            encoding="utf-8",
        )
        (self.source / "UnrealEditorFortnite.log").write_text(
            "Calling UpdateContent ModuleVersion(2126)\n"
            "MemoryTestResults: Highest Memory Usage: 235,336 / 100,000\n"
            "MemoryTestResults: Highest Memory Location: X=-1,600 Y=198,400 Z=48,000\n",
            encoding="utf-8",
        )
        (self.source / "TimingInsights-Timers.csv").write_text(
            "Name,Count,Inclusive Time,Exclusive Time\nEventWait,12,0.9884,0.1\nTick,4,3.5,2.0\n",
            encoding="utf-8",
        )
        stamp = 1_760_000_000
        for path in self.source.iterdir():
            os.utime(path, (stamp, stamp))

    def args(self, output: Path, **overrides):
        values = dict(
            source=self.source,
            output=output,
            history=[],
            include=[],
            exclude=[],
            run_id="v2126",
            project="ExampleProject",
            module_version=None,
            source_revision="CL11002-before",
            engine_build="42.30",
            platform="PC",
            scenario="NPC harness before",
            captured_utc="2026-10-11T23:00:00Z",
            dry_run=False,
        )
        values.update(overrides)
        return argparse.Namespace(**values)

    def test_normalizes_distinct_units_and_highest_location(self):
        run = normalize_run(self.source, self.root / "out", vars(self.args(self.root / "out")))
        self.assertEqual(run["schema"], RUN_SCHEMA)
        self.assertEqual(run["measurements"]["publish_memory"]["highest_units"], 235336)
        self.assertEqual(run["measurements"]["publish_memory"]["highest_location_xyz"], [-1600, 198400, 48000])
        self.assertEqual(run["measurements"]["project_size"]["download_bytes"], 4000000)
        self.assertEqual(run["measurements"]["publish_memory"]["unit"], "publish_memory_units")
        self.assertEqual(run["measurements"]["project_size"]["unit"], "bytes")
        self.assertEqual(run["availability"]["memory_snapshot"]["state"], "missing")
        self.assertEqual(run["availability"]["timing_insights"]["state"], "available")

    def test_build_writes_self_contained_history_and_upload_plan(self):
        result = build(self.args(self.root / "out"))
        self.assertTrue(result["ok"])
        self.assertFalse(result["network_performed"])
        for name in ("normalized_run.json", "history.json", "report.html", "upload-plan.json"):
            self.assertTrue((self.root / "out" / name).is_file(), name)
        plan = json.loads((self.root / "out" / "upload-plan.json").read_text(encoding="utf-8"))
        self.assertEqual(plan["schema"], "uefn.performance-audit.upload-plan.v1")
        self.assertFalse(plan["network_performed"])
        self.assertEqual(plan["authentication"], "required_by_future_hosted_adapter")
        report = (self.root / "out" / "report.html").read_text(encoding="utf-8")
        self.assertIn("UEFN performance audit history", report)
        self.assertIn("Raw evidence and hashes", report)
        self.assertNotIn(str(self.root.resolve()), report)

    def test_history_computes_same_unit_deltas_only(self):
        before_dir = self.root / "before"
        build(self.args(before_dir))
        (self.source / "UnrealEditorFortnite.log").write_text(
            "Calling UpdateContent ModuleVersion(2129)\n"
            "MemoryTestResults: Highest Memory Usage: 222,222 / 100,000\n",
            encoding="utf-8",
        )
        after_dir = self.root / "after"
        build(self.args(after_dir, run_id="v2129", history=[before_dir / "normalized_run.json"]))
        history = json.loads((after_dir / "history.json").read_text(encoding="utf-8"))
        metric = next(x for x in history["comparisons"][0]["metrics"] if x["metric"] == "publish_memory_units")
        self.assertEqual(metric["delta"], -13114)
        self.assertEqual(metric["unit"], "publish_memory_units")

    def test_dry_run_writes_nothing_and_reports_missing_groups(self):
        out = self.root / "dry"
        result = build(self.args(out, dry_run=True))
        self.assertTrue(result["dry_run"])
        self.assertFalse(out.exists())
        self.assertEqual(result["availability"]["spatial_profiler"]["state"], "missing")

    def test_include_patterns_select_one_cohort(self):
        (self.source / "before_top_resources.csv").write_text(
            "Resource,Type,# Actor Refs,# Package Refs,Size\nAssets,Verse,3,35,999999\n",
            encoding="utf-8",
        )
        out = self.root / "after-only"
        build(self.args(out, include=["MemoryTestResults-*", "project_size_*", "UnrealEditorFortnite.log", "TimingInsights-*"]))
        run = json.loads((out / "normalized_run.json").read_text(encoding="utf-8"))
        self.assertEqual(run["measurements"]["publish_memory"]["resources"][0]["size_publish_units"], 95168)
        self.assertEqual(run["run"]["include_patterns"][0], "MemoryTestResults-*")

    def test_nonempty_output_refused(self):
        out = self.root / "out"
        out.mkdir()
        (out / "foreign.txt").write_text("preserve", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "new or empty"):
            build(self.args(out))
        self.assertEqual((out / "foreign.txt").read_text(encoding="utf-8"), "preserve")

    def test_script_is_deterministic_for_identical_inputs(self):
        one, two = self.root / "one", self.root / "two"
        build(self.args(one))
        build(self.args(two))
        for name in ("normalized_run.json", "history.json", "report.html"):
            first = hashlib.sha256((one / name).read_bytes()).hexdigest()
            second = hashlib.sha256((two / name).read_bytes()).hexdigest()
            self.assertEqual(first, second, name)

    def test_log_parser_does_not_invent_missing_metrics(self):
        parsed = parse_log_metrics("MemorySamplerStateChanged: Ready")
        self.assertIsNone(parsed["highest_units"])
        self.assertIsNone(parsed["highest_location_xyz"])


if __name__ == "__main__":
    unittest.main()
