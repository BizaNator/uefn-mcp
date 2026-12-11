"""Run with python3 desktop/scripts/test-preview-sign.py. No network or real signing input."""
from copy import deepcopy
import importlib.util
from pathlib import Path
import stat
import tempfile
import unittest
import zipfile


spec = importlib.util.spec_from_file_location("preview", Path(__file__).with_name("preview-sign.py"))
preview = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preview)
REPO = {"id": preview.REPOSITORY_ID, "full_name": preview.REPOSITORY}
HEAD = "a" * 40
BASE = "b" * 40


class WorkflowTests(unittest.TestCase):
    def test_windows_package_checks_out_the_pr_head_verified_by_signer(self):
        workflow = (Path(__file__).resolve().parents[1] / "workflows" / "desktop.yml").read_text()
        windows = workflow.split("\n  windows:\n", 1)[1].split("\n  signed-release:\n", 1)[0]
        checkout = windows.split("      - uses: actions/checkout@", 1)[1].split("\n      - ", 1)[0]
        self.assertIn("\n          ref: ${{ github.event.pull_request.head.sha || github.sha }}\n", checkout + "\n")


class AuthorizationTests(unittest.TestCase):
    def setUp(self):
        base = {"repo": REPO, "ref": "main", "sha": BASE}
        head = {"repo": REPO, "ref": "feature", "sha": HEAD}
        self.pr = {"number": 310, "state": "open", "head": deepcopy(head), "base": deepcopy(base)}
        self.workflow = {"id": 17, "path": preview.WORKFLOW_PATH}
        self.run = {"id": 9, "run_attempt": 2, "head_sha": HEAD, "head_branch": "feature", "repository": REPO,
                    "head_repository": deepcopy(REPO), "event": "pull_request", "status": "completed",
                    "conclusion": "success", "workflow_id": 17, "path": preview.WORKFLOW_PATH,
                    "pull_requests": [{"number": 310, "head": head, "base": base}]}
        self.event = {"repository": REPO, "workflow_run": {"id": 9, "run_attempt": 2, "head_sha": HEAD}}
        self.artifact = {"id": 15, "name": preview.ARTIFACT_NAME, "expired": False, "size_in_bytes": 260,
                         "digest": "sha256:" + "b" * 64, "created_at": "2026-12-11T21:01:30Z",
                         "workflow_run": {"id": 9, "head_sha": HEAD, "repository_id": preview.REPOSITORY_ID,
                                          "head_repository_id": preview.REPOSITORY_ID}}
        self.jobs = {"jobs": [{"name": "windows", "conclusion": "success", "status": "completed",
                              "started_at": "2026-12-11T21:01:00Z", "completed_at": "2026-12-11T21:02:00Z"}]}

    def check(self):
        return preview.verify_run(self.event, self.run, self.workflow, self.pr, "main")

    def test_exact_first_party_success(self):
        self.assertEqual(self.check(), BASE)

    def test_fork_moved_head_or_replayed_attempt_refused(self):
        cases = [
            (self.run["head_repository"], "full_name", "another/uefn-mcp"),
            (self.pr["head"], "sha", "c" * 40),
            (self.run, "run_attempt", 3),
            (self.run, "path", ".github/workflows/unreviewed.yml"),
            (self.run, "conclusion", "failure"),
            (self.run, "event", "pull_request_target"),
            (self.pr, "state", "closed"),
        ]
        for obj, field, bad in cases:
            with self.subTest(field=field):
                original = obj[field]
                obj[field] = bad
                with self.assertRaises(preview.Refused):
                    self.check()
                obj[field] = original

    def test_asset_identity_and_attempt_window(self):
        payload = {"total_count": 1, "artifacts": [self.artifact]}
        self.assertEqual(preview.verify_artifact(payload, self.jobs, self.run)["id"], 15)
        for obj, field, bad in [(payload, "total_count", 2), (self.artifact, "expired", True),
                               (self.artifact, "digest", None), (self.artifact, "created_at", "2026-12-11T20:59:10Z"),
                               (self.artifact["workflow_run"], "id", 88)]:
            original = obj[field]
            obj[field] = bad
            with self.subTest(field=field), self.assertRaises(preview.Refused):
                preview.verify_artifact(payload, self.jobs, self.run)
            obj[field] = original


class ArchiveTests(unittest.TestCase):
    def test_exact_artifact_and_rejected_archive_variants(self):
        name = "UEFNMCP_0.1.1-alpha.1_x64-setup.exe"
        fake_bytes = b"MZ" + bytes(100)
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for index, (filename, mode, extra) in enumerate([
                (name, stat.S_IFREG, False), ("../" + name, stat.S_IFREG, False),
                (name, stat.S_IFLNK, False), (name, stat.S_IFREG, True),
            ]):
                archive = root / f"{index}.zip"
                member = zipfile.ZipInfo(filename)
                member.create_system = 3
                member.external_attr = (mode | 0o644) << 16
                with zipfile.ZipFile(archive, "w") as fixture:
                    fixture.writestr(member, fake_bytes)
                    if extra:
                        fixture.writestr("unreviewed.txt", "not allowed")
                digest = "sha256:" + preview.file_hash(archive)
                target = root / f"{index}.exe"
                if index == 0:
                    with self.assertRaisesRegex(preview.Refused, "hash"):
                        preview.extract_installer(archive, "sha256:" + "0" * 64, name, target)
                    preview.extract_installer(archive, digest, name, target)
                    self.assertEqual(target.read_bytes(), fake_bytes)
                else:
                    with self.assertRaises(preview.Refused):
                        preview.extract_installer(archive, digest, name, target)
                    self.assertFalse(target.exists())


if __name__ == "__main__":
    unittest.main()
