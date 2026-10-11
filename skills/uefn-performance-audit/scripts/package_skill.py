"""Build a portable skill ZIP with a verifiable internal inventory; no upload."""
import argparse
import hashlib
import json
from pathlib import Path
import zipfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', required=True, help='NEW zip outside the skill directory')
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    target = Path(args.output).expanduser().resolve()
    if target.exists() or target.is_relative_to(root) or target.suffix.lower() != '.zip':
        parser.error('Use a new .zip outside the skill folder')
    files = []
    for path in sorted(root.rglob('*')):
        if path.is_symlink():
            parser.error(f'Symlink not permitted in distribution: {path}')
        if '__pycache__' in path.parts or any(part.startswith('.') for part in path.relative_to(root).parts):
            continue
        if path.is_file() and path.suffix.lower() in {'.md', '.py', '.json', '.yaml', '.yml'}:
            files.append(path)
    metadata = json.loads((root / 'pack.json').read_text(encoding='utf-8'))
    entries = []
    payloads = []
    for path in files:
        data = path.read_bytes()
        relative = path.relative_to(root).as_posix()
        entries.append({'path': relative, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()})
        payloads.append((relative, data))
    manifest = {'schema_version': 1, 'pack': metadata, 'files': entries}
    target.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(target, 'x', compression=zipfile.ZIP_DEFLATED) as archive:
        for relative, data in payloads:
            archive.writestr(root.name + '/' + relative, data)
        archive.writestr(root.name + '/PACK_MANIFEST.json', json.dumps(manifest, indent=2) + '\n')
    print(json.dumps({'path': str(target), 'files': len(entries), 'sha256': hashlib.sha256(target.read_bytes()).hexdigest()}))


if __name__ == '__main__':
    main()
