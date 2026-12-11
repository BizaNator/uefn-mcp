"""Copy packages and their dependencies out of a stock Unreal project into an empty staging folder.

Runs inside UnrealEditor-Cmd (-run=pythonscript). The job file named by UEFNMCP_JOB_JSON holds
{"packages": [...], "dest": "<empty folder>", "ignore_dependencies": false}.
Uses AssetTools.migrate_packages, the editor's own Migrate, so package bytes are never copied by hand.
Writes MIGRATED.json in the job output folder and prints the marker line only after the readback.
Nothing here writes into another project: landing the staged files is a separate, reviewed step.
"""
import hashlib
import json
import os
import pathlib

import unreal


def main():
    job = json.loads(pathlib.Path(os.environ["UEFNMCP_JOB_JSON"]).read_text(encoding="utf-8"))
    dest = pathlib.Path(job["dest"])
    dest.mkdir(parents=True, exist_ok=True)
    # Unreal migrates only into a Content folder with a project file beside it; the connector writes a stub one.
    if not any(dest.parent.glob("*.uproject")):
        raise RuntimeError("staging folder has no .uproject beside its Content folder")
    if any(dest.rglob("*")):
        raise RuntimeError("staging folder is not empty")
    saving = unreal.EditorLoadingAndSavingUtils
    dirty = list(saving.get_dirty_map_packages()) + list(saving.get_dirty_content_packages())
    if dirty:
        raise RuntimeError("dirty packages before migrate: %d" % len(dirty))
    missing = [name for name in job["packages"] if not unreal.EditorAssetLibrary.does_asset_exist(name)]
    if missing:
        raise RuntimeError("packages not found: %s" % ", ".join(missing))
    options = unreal.MigrationOptions()
    options.prompt = False
    options.ignore_dependencies = bool(job.get("ignore_dependencies", False))
    options.asset_conflict = unreal.AssetMigrationConflict.SKIP
    unreal.AssetToolsHelpers.get_asset_tools().migrate_packages(list(job["packages"]), str(dest), options)
    files = [
        {"relative": str(path.relative_to(dest)).replace("\\", "/"), "bytes": path.stat().st_size,
         "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}
        for path in sorted(dest.rglob("*")) if path.is_file()
    ]
    after = list(saving.get_dirty_map_packages()) + list(saving.get_dirty_content_packages())
    result = {"packages": job["packages"], "files": files, "dirty_after": [p.get_name() for p in after]}
    (dest.parent.parent / "MIGRATED.json").write_text(json.dumps(result, indent=2), encoding="utf-8")
    if not files:
        raise RuntimeError("migrate wrote no files")
    print("UEFNMCP_MIGRATE_OK files=%d" % len(files))


main()
