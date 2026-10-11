"""Evidence-integrity regression tests; no editor, network or project mutation."""
import copy
import io
import json
from pathlib import Path
from types import SimpleNamespace
import tempfile
import unittest
from unittest.mock import Mock, patch

from audit_capture_bundle import (REQUIRED_CHECKS, TIMING_UI_KINDS, audit_manifest, render_html,
                                  sha256_file, contained_artifact_path, fingerprint_file)


class CaptureAuditTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.evidence = self.root / "receipt.txt"
        self.evidence.write_text("Human-reviewed terminal and reopen receipt fixture", encoding="utf-8")
        self.manifest = self.root / "manifest.json"
        self.base = {
            "schema_version": 1,
            "run": {"id": "r1", "project": "fixture", "engine_build": "fixture-1", "module_version": "v1",
                    "source_revision": "fixture-sha", "platform": "PC", "client": "local",
                    "scenario": "fixture only", "cook_method": "full", "captured_utc": "2026-10-10T00:00:00Z"},
            "artifacts": [{"id": "receipt", "kind": "publish_memory_result", "path": "receipt.txt",
                           "sha256": sha256_file(self.evidence), "scope": "test fixture only",
                           "run_association": "verified", "run_id": "r1", "module_version": "v1",
                           "source_revision": "fixture-sha", "engine_build": "fixture-1",
                           "capture_utc": "2026-10-10T00:00:00Z", "reopen_status": "not_applicable", "reopen_evidence": []}],
            "checks": [{"id": cid, "label": cid, "status": "pass", "evidence_ids": ["receipt"], "notes": "fixture"} for cid in REQUIRED_CHECKS],
            "metrics": [{"name": "peak", "value": 123, "unit": "publish_memory_units", "scope": "fixture",
                         "source_artifact_id": "receipt"}], "conclusions": []}
        kinds = ["publish_memory_result", "project_size_result", "validation_receipt", "gameplay_receipt",
                 "spatial_profiler_native", "memory_snapshot_csv", "timing_native_trace"]
        for check, kind in zip(self.base["checks"], kinds):
            if kind == "publish_memory_result": continue
            row = copy.deepcopy(self.base["artifacts"][0]);row.update(id=kind, kind=kind)
            self.base["artifacts"].append(row);check["evidence_ids"]=[kind]
        reopen = copy.deepcopy(self.base["artifacts"][0]);reopen.update(id="reopen", kind="reopen_receipt",
                    reopens_artifact_id="spatial_profiler_native", terminal_result="passed")
        self.base["artifacts"].append(reopen)
        self.artifact("spatial_profiler_native").update(reopen_status="passed", reopen_evidence=["reopen"])

    def artifact(self, aid):
        return next(a for a in self.base["artifacts"] if a["id"] == aid)

    def check(self, cid):
        return next(a for a in self.base["checks"] if a["id"] == cid)

    def audit(self, doc=None):
        self.manifest.write_text(json.dumps(doc or self.base), encoding="utf-8")
        return audit_manifest(self.manifest)

    def test_preserved_manual_evidence_can_pass(self):
        self.assertEqual(self.audit()["status"], "PASS")

    def test_missing_artifact_never_passes(self):
        self.evidence.unlink()
        self.assertEqual(self.audit()["status"], "INCOMPLETE")

    def test_changed_bytes_fail_integrity(self):
        self.evidence.write_text("changed", encoding="utf-8")
        self.assertEqual(self.audit()["status"], "FAIL")

    def test_cross_version_cannot_pass(self):
        self.base["artifacts"][0]["module_version"] = "v0"
        self.assertEqual(self.audit()["status"], "FAIL")

    def test_unknown_version_not_complete(self):
        self.base["run"]["module_version"] = "UNKNOWN"
        for row in self.base["artifacts"]:row["module_version"]="UNKNOWN"
        self.assertEqual(self.audit()["status"], "INCOMPLETE")

    def test_missing_required_check_incomplete(self):
        self.base["checks"].pop()
        self.assertEqual(self.audit()["status"], "INCOMPLETE")

    def test_failure_needs_preserved_evidence(self):
        self.base["checks"][0]["status"] = "fail"
        self.assertEqual(self.audit()["status"], "FAIL")
        self.base["checks"][0]["evidence_ids"] = []
        self.assertEqual(self.audit()["status"], "INCOMPLETE")

    def test_reopen_cannot_self_attest(self):
        self.base["artifacts"][0].update(reopen_status="passed", reopen_evidence=["receipt"])
        self.assertEqual(self.audit()["status"], "INCOMPLETE")

    def test_nonfinite_metric_kept_incomplete_and_json_safe(self):
        self.base["metrics"][0]["value"] = float("nan")
        audit = self.audit()
        self.assertEqual(audit["status"], "INCOMPLETE")
        json.dumps(audit, allow_nan=False)

    def test_html_escapes_evidence_strings(self):
        self.base["conclusions"] = ['</script><script>alert("x")</script>']
        self.base["run"]["project"] = '<img src=x onerror="alert(1)">'
        report = render_html(self.audit(), self.root / "output")
        self.assertNotIn('<script>alert', report)
        self.assertNotIn('<img src=x', report)
        self.assertIn('&lt;img', report)

    def test_unknown_fields_forward_compatible(self):
        self.base["future_extension"] = {"value": 42}
        self.base["run"]["reviewer"] = "owner"
        self.assertEqual(self.audit()["status"], "PASS")

    def test_mixed_units_not_combined(self):
        second = copy.deepcopy(self.base["metrics"][0])
        second.update(name="snapshot inclusive", value=999, unit="MiB")
        self.base["metrics"].append(second)
        audit = self.audit()
        self.assertEqual([r["value"] for r in audit["metrics"]], [123, 999])
        self.assertNotIn("total", audit)

    def test_generic_file_cannot_satisfy_all_checks(self):
        for row in self.base["artifacts"]:row["kind"]="manual_receipt"
        self.assertEqual(self.audit()["status"], "INCOMPLETE")

    def test_missing_pin_cannot_bypass_matching(self):
        for key in ("run_id", "module_version", "engine_build", "source_revision", "run_association"):
            with self.subTest(key=key):
                doc=copy.deepcopy(self.base);del doc["artifacts"][0][key]
                self.assertNotEqual(self.audit(doc)["status"], "PASS")

    def test_raw_logs_not_readiness_evidence(self):
        self.base["artifacts"][0]["run_association"]="unverified"
        self.assertEqual(self.audit()["status"], "INCOMPLETE")

    def test_spatial_reopen_not_bypassed_by_check_pass(self):
        self.artifact("spatial_profiler_native").update(reopen_status="not_attempted", reopen_evidence=[])
        self.assertEqual(self.audit()["status"], "INCOMPLETE")

    def test_reopen_receipt_target_and_terminal_required(self):
        for key,value in (("reopens_artifact_id","other"),("terminal_result","failed"),
                          ("kind","generic_log"),("run_association","unverified")):
            with self.subTest(key=key):
                doc=copy.deepcopy(self.base)
                next(a for a in doc["artifacts"] if a["id"]=="reopen")[key]=value
                self.assertEqual(self.audit(doc)["status"], "INCOMPLETE")

    def test_ui_timing_requires_all_exports_and_limits(self):
        self.base["artifacts"]=[a for a in self.base["artifacts"] if a["id"]!="timing_native_trace"]
        for kind in sorted(TIMING_UI_KINDS):
            row=copy.deepcopy(self.base["artifacts"][0]);row.update(id=kind,kind=kind);self.base["artifacts"].append(row)
        check=self.check("timing_capture");check["evidence_ids"]=sorted(TIMING_UI_KINDS)
        self.assertEqual(self.audit()["status"], "INCOMPLETE")
        check["limitations"]=["UI-exported range only; raw trace unavailable, no unrecorded scopes recoverable"]
        self.assertEqual(self.audit()["status"], "PASS")
        check["evidence_ids"].remove("timing_events_csv")
        self.assertEqual(self.audit()["status"], "INCOMPLETE")

    def test_external_paths_rejected_before_hash(self):
        forbidden=[str(self.evidence),"../receipt.txt",r"C:\Users\owner\secret.txt",
                   r"\\server\share\secret.txt",r"\\?\C:\secret.txt","https://host/file","javascript:alert(1)"]
        for value in forbidden:
            with self.subTest(path=value):
                with self.assertRaises(ValueError):contained_artifact_path(self.root.resolve(),value)
                doc=copy.deepcopy(self.base);doc["artifacts"][0]["path"]=value
                result=self.audit(doc);self.assertEqual(result["status"],"INCOMPLETE")
                self.assertNotIn("actual_sha256",result["artifacts"][0])
                self.assertNotIn('href="javascript:',render_html(result,self.root/"report"))

    def test_symlink_refused_before_resolve(self):
        with patch.object(Path,"lstat",return_value=SimpleNamespace(st_mode=0o120777)):
            with self.assertRaisesRegex(ValueError,"symbolic links"):
                contained_artifact_path(self.root,"link.txt")

    def test_changing_file_hash_refused(self):
        fake=Mock();fake.stat.side_effect=[SimpleNamespace(st_size=1,st_mtime_ns=1,st_ino=1),
                                         SimpleNamespace(st_size=2,st_mtime_ns=2,st_ino=1)]
        fake.open.return_value=io.BytesIO(b"x")
        with self.assertRaisesRegex(ValueError,"changed while hashing"):fingerprint_file(fake)

    def test_relative_links_have_safe_prefix(self):
        report=render_html(self.audit(),self.root/"report")
        self.assertIn('href="./../receipt.txt"',report)
        self.assertNotIn('href="file:',report)

    def add_primitive_fixture(self):
        raw=copy.deepcopy(self.base["artifacts"][0]);raw.update(id="primitive",kind="primitive_stats_csv",
                       run_association="unverified",capture_utc="UNKNOWN")
        self.base["artifacts"].append(raw)
        mesh={"Object":"<script>bad</script>","Actor(s)":"Actor_1","Type":"StaticMesh","Count":4,"Tris":100,"Sum Tris":400,"Size":12.5}
        summary={"source_sha256":raw["sha256"],"source_path":"source.csv","parsed_rows":1,"parse_problems":[],
                 "reported_totals":[],"top_by_size":[mesh],"top_by_count":[mesh],"top_by_sum_tris":[mesh]}
        sf=self.root/"primitive.json";sf.write_text(json.dumps(summary),encoding="utf-8")
        tf=self.root/"primitive.csv";tf.write_text("derived table fixture",encoding="utf-8")
        for aid,path in (("derived-json",sf),("derived-csv",tf)):
            a=copy.deepcopy(raw);a.update(id=aid,kind="primitive_stats_derived",path=path.name,sha256=sha256_file(path),capture_utc="2026-10-10T00:00:00Z")
            self.base["artifacts"].append(a)
        self.base["primitive_stats"]=[{"source_artifact_id":"primitive","summary_path":"primitive.json",
                                      "table_path":"primitive.csv","size_unit":"editor-KB; build confirmation pending",
                                      "top_by_size":[{"Object":"UNTRUSTED_INLINE_ARRAY"}]}]
        return sf,summary

    def test_primitive_stats_uses_hashed_json_not_inline_arrays(self):
        self.add_primitive_fixture();audit=self.audit()
        p=audit["primitive_stats"][0]
        self.assertEqual(p["status"],"VERIFIED");self.assertEqual(p["run_association"],"unverified")
        self.assertEqual(p["parsed_rows"],1)
        report=render_html(audit,self.root/"report")
        self.assertIn("PrimitiveStats",report);self.assertIn("editor-KB",report)
        self.assertNotIn("UNTRUSTED_INLINE_ARRAY",report)
        self.assertNotIn("<script>bad</script>",report)

    def test_primitive_summary_source_hash_mismatch_fails(self):
        sf,summary=self.add_primitive_fixture();summary["source_sha256"]="0"*64
        sf.write_text(json.dumps(summary),encoding="utf-8")
        self.artifact("derived-json")["sha256"]=sha256_file(sf)
        self.assertEqual(self.audit()["status"],"FAIL")

    def test_primitive_summary_requires_declared_hashed_artifact(self):
        self.add_primitive_fixture();self.base["artifacts"]=[a for a in self.base["artifacts"] if a["id"]!="derived-json"]
        self.assertEqual(self.audit()["status"],"INCOMPLETE")

    def test_collection_incomplete_not_hidden_by_ready_checks(self):
        self.base["collection"]={"status":"INCOMPLETE","summary":{"copied_files":1},"issues":[],"sensitivity":"<b>local</b>"}
        result=self.audit();self.assertEqual(result["status"],"INCOMPLETE")
        self.assertIn("&lt;b&gt;local&lt;/b&gt;",render_html(result,self.root/"report"))


if __name__ == "__main__":
    unittest.main()
