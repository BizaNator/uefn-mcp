#!/usr/bin/env node
// Put a signed build on uefnmcp.com for the app's update channels.
//   node desktop/scripts/publish.mjs <out dir from make-latest> <release | beta | alpha>
// The installer goes up first, then the feed for that one channel. Needs UEFNMCP_DESKTOP_PUBLISH_KEY (the same value as
// the site's DESKTOP_PUBLISH_KEY secret). The key decides who may publish; the app trusts an update
// only by its signature.
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOWNLOAD_BASE } from './make-latest.mjs';

export const CHANNELS = ['release', 'beta', 'alpha'];

/** The channel a version belongs to: 1.2.3 release, 1.2.3-beta.N beta, 1.2.3-alpha.N alpha. */
export function channelOf(version) {
  const match = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(alpha|beta)\.(?:0|[1-9]\d*))?$/.exec(version);
  if (!match) throw new Error('unexpected version ' + version);
  return match[1] || 'release';
}

export const feedUrl = channel => DOWNLOAD_BASE + (channel === 'release' ? '' : channel + '/') + 'latest.json';

export async function publish({ dir, channel, key, send = fetch, read = readFileSync, size = path => statSync(path).size }) {
  if (!CHANNELS.includes(channel)) throw new Error('unknown channel ' + channel);
  if (!key) throw new Error('UEFNMCP_DESKTOP_PUBLISH_KEY is not set');
  const text = read(join(dir, 'latest.json'), 'utf8');
  const feed = JSON.parse(text);
  if (channelOf(feed.version) !== channel) throw new Error(`version ${feed.version} is not a ${channel} build`);
  const artifact = feed.platforms?.['windows-x86_64'];
  const installer = `UEFNMCP_${feed.version}_x64-setup.exe`;
  const url = feedUrl(channel).replace(/latest\.json$/, installer);
  if (artifact?.url !== url || typeof artifact.signature !== 'string' || !artifact.signature.trim()) {
    throw new Error('feed must name the exact signed installer for its version and channel');
  }
  const path = join(dir, installer);
  const headers = { Authorization: 'Bearer ' + key };
  const check = async (response, what) => {
    if (!response.ok) throw new Error(`${what}: ${response.status}`);
  };
  await check(await send(url, { method: 'PUT', redirect: 'error', body: read(path), headers: { ...headers, 'Content-Length': String(size(path)), 'Content-Type': 'application/octet-stream' } }), 'installer');
  await check(await send(feedUrl(channel), {
    method: 'PUT', redirect: 'error', body: text, headers: { ...headers, 'Content-Type': 'application/json' },
  }), channel + ' feed');
  return { version: feed.version, installer, channel };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, channel] = process.argv.slice(2);
  const done = await publish({ dir, channel, key: process.env.UEFNMCP_DESKTOP_PUBLISH_KEY });
  console.log(`published ${done.version} (${done.installer}) to ${done.channel}`);
}
