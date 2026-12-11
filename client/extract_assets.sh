#!/bin/sh
# Launcher for the CUE4Parse AssetExtractor. See docs/PAK-EXTRACTOR.md.
# Forwards arguments. Exits with obtain steps when the binary is missing.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js 18+ is required to run client/extract_assets.sh. See docs/PAK-EXTRACTOR.md." >&2
  exit 1
fi
exec node "$here/extract_assets.mjs" "$@"
