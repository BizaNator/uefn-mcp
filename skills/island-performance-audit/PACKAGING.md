# Package and verify the skill

The authority is this whole folder. Python 3.10+ standard library is sufficient for offline tools; native timing export
also needs a compatible installed UnrealInsights executable. No live editor is required for collection/report tests.

From this folder:

```powershell
python -m unittest discover -s scripts -p 'test_*.py' -v
python scripts/audit_capture_bundle.py --version
python scripts/collect_evidence.py --help
python scripts/export_timing_insights.py --help
python scripts/package_skill.py --output 'D:/AuditPackages/island-performance-audit-1.0.0.zip'
```

The output ZIP must be new and outside the skill directory. The packager includes only maintained Markdown, Python,
JSON and YAML files, rejects symlinks, excludes caches and embeds `PACK_MANIFEST.json` with bytes/SHA256 for every file.
Unzip to a new directory and rerun tests/CLI help there before distribution. Keep the produced archive hash and the
source revision in the release receipt. Generated native captures and local collection configurations stay outside
the distributed folder. Never distribute private logs or credentials as skill resources.

Current release evidence belongs in the project's audit receipts. Native Timing Insights smoke tests against an old
trace validate command execution only; they do not constitute a current island benchmark. The section coverage ledger
records which Epic pages were read and when; its date is not a guarantee of behavior in a later build.
