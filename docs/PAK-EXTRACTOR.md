# Pak icon extractor

`extract_pak_icons` reads Fortnite pak icons on this machine and writes PNGs locally. `dry_run` and a local extract both need a local CUE4Parse **AssetExtractor**. `upload=true` stays opt-in and is not required for a local extract.

## Obtain

This client does not ship the binary, a download URL, or a machine path.

Build it from the AssetExtractor project. In the hosted repository that project is in the hosted project folder (the AssetExtractor there). Build that project and point this client at the output. A generic CUE4Parse command-line tool is not a drop-in unless it accepts the flags below and prints the JSON manifest.

Set `UEFNMCP_PAK_EXTRACTOR` to one of:

- the executable file
- a script with the same CLI
- a directory that contains one of `extract_assets.cmd`, `extract_assets.bat`, `extract_assets.sh`, `AssetExtractor.exe`, `AssetExtractor`

`client/extract_assets.sh` (Windows: `client/extract_assets.cmd`) is a launcher in this repo. It runs AssetExtractor when `UEFNMCP_PAK_EXTRACTOR` is that program, when `AssetExtractor` / `AssetExtractor.exe` sits next to the launcher, or when that name is on `PATH`. When none of those exist it exits with these obtain steps. It does not write PNGs and it does not upload.

Expected names the client looks for, in order:

| Platform | Names |
|----------|--------|
| Windows | `extract_assets.cmd`, `extract_assets.bat`, `AssetExtractor.exe`, `AssetExtractor`, `extract_assets.sh` |
| other | `extract_assets.sh`, `AssetExtractor`, `extract_assets.cmd`, `extract_assets.bat`, `AssetExtractor.exe` |

## What the build must do

The client spawns the program with an argument array (no shell string):

- `--class` — `device`, `character`, `item`, `prop`, or `sidekick`
- `--paks` — the `FortniteGame/Content/Paks` directory (`UEFNMCP_FORTNITE_PAKS`, or that folder under `UEFNMCP_FORTNITE_DIR` / the `UEFN_EDITOR_EXE` install)
- `--out` — local directory
- `--limit` — optional integer from 1 to 500
- `--prefix` — optional pak-path prefix, at most 180 characters, no `..`
- `--dry-run` — list only and write nothing

Stdout is one JSON object. Log lines before the object are ignored:

```json
{"icons":[{"slug":"button","source":"FortniteGame/Content/...","png":"<path under --out>"}]}
```

`slug` must match `^[a-z0-9][a-z0-9-]{0,80}$`. `png` is absolute, or relative to `--out`, and must stay inside `--out`.

## AES key and mappings

CUE4Parse cannot read encrypted Fortnite paks without both of these, supplied by the person running the build:

- an AES key for the installed Fortnite version
- a `.usmap` mappings file that matches that same version

Configure them in the AssetExtractor project (its settings or its own flags). This client does not pass the key, does not store it, and does not download mappings. Do not commit a key.

## Upload

Local PNGs are the result. `upload=true` also POSTs each PNG, at most 4 MB (`4 * 1024 * 1024` bytes), to `{origin}/mcp-api/pak-extract/<class>/<slug>` with the existing hosted bearer. Object keys stay `pak-extract/<class>/<slug>.png`. A missing sign-in or route skips upload and keeps the local files.

The same 4 MB limit is applied when the PNG is read, including a local-only run, so an icon listed in `extracted` is within the hosted cap. A larger file stays on disk and the result records `too_large` instead of uploading it.

Icons only. Skeletons, character meshes, and materials are not part of this CLI.
