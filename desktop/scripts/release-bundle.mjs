import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { channelOf, feedUrl } from './publish.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');

export function releaseBundle(dir, version, source, updaterKey, seal) {
  const channel = channelOf(version);
  if (!/^[0-9a-f]{40}$/.test(source) || !updaterKey?.trim()) throw new Error('Exact source and updater key are required');
  const installer = `UEFNMCP_${version}_x64-setup.exe`;
  const read = name => readFileSync(join(dir, name));
  const feed = JSON.parse(read('latest.json'));
  const target = feed.platforms?.['windows-x86_64'];
  if (feed.version !== version || target?.url !== feedUrl(channel).replace(/latest\.json$/, installer) ||
      target.signature !== read(installer + '.sig').toString().trim() ||
      !read(installer).equals(read('UEFNMCP-setup.exe'))) {
    throw new Error('Release feed and signed installer do not match the approved version');
  }
  const assets = [installer, installer + '.sig', 'UEFNMCP-setup.exe', 'latest.json'];
  const receipt = {
    tag: `desktop-v${version}`, source, version, channel,
    updater_public_key_sha256: hash(updaterKey.trim()),
    sha256: Object.fromEntries(assets.map(name => [name, hash(read(name))])),
  };
  const expected = {
    'release-receipt.json': JSON.stringify(receipt, null, 2) + '\n',
    'SHA256SUMS': assets.map(name => `${receipt.sha256[name]}  ${name}\n`).join(''),
  };
  const fileNames = new Set(seal ? assets : [...assets, ...Object.keys(expected)]);
  const files = readdirSync(dir, { withFileTypes: true });
  if (files.length !== fileNames.size || files.some(file => !file.isFile() || !fileNames.has(file.name))) {
    throw new Error('Unexpected files in the release bundle');
  }
  for (const [name, bytes] of Object.entries(expected)) {
    if (seal) writeFileSync(join(dir, name), bytes, { flag: 'wx' });
    else if (read(name).toString() !== bytes) throw new Error(`Release provenance differs: ${name}`);
  }
  return { ...receipt, assets: [...assets, ...Object.keys(expected)] };
}

if (process.argv[1]?.replace(/\\/g, '/').endsWith('/release-bundle.mjs')) {
  const [command, dir, version, source] = process.argv.slice(2);
  if (command !== 'seal' && command !== 'verify') throw new Error('Expected seal or verify');
  const receipt = releaseBundle(dir, version, source, process.env.UEFNMCP_UPDATER_PUBKEY, command === 'seal');
  console.log(JSON.stringify(receipt));
}
