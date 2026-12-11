#!/usr/bin/env node
// Put a signed build on uefnmcp.com for the app's update channels.
//   node desktop/scripts/publish.mjs <out dir from make-latest> <release | beta | alpha>
// The installer goes up first, then the feed of the channel and of every earlier channel, so a PC
// on Alpha also gets Beta and Release builds. Needs UEFNMCP_DESKTOP_PUBLISH_KEY (the same value as
// the site's DESKTOP_PUBLISH_KEY secret). The key decides who may publish; the app trusts an update
// only by its signature.
import { readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOWNLOAD_BASE } from './make-latest.mjs';

export const CHANNELS = ['release', 'beta', 'alpha'];

/** The channel a version belongs to: 1.2.3 release, 1.2.3-beta.N beta, 1.2.3-alpha.N alpha. */
export function channelOf(version) {
  const match = /^\d+\.\d+\.\d+(?:-(alpha|beta)\.\d+)?$/.exec(version);
  if (!match) throw new Error('unexpected version ' + version);
  return match[1] || 'release';
}

/** The feeds a build of `channel` updates: its own and every earlier one. */
export const feedsFor = channel => CHANNELS.slice(CHANNELS.indexOf(channel));

export const feedUrl = channel => DOWNLOAD_BASE + (channel === 'release' ? '' : channel + '/') + 'latest.json';

export async function publish({ dir, channel, key, send = fetch, read = readFileSync, size = path => statSync(path).size }) {
  if (!CHANNELS.includes(channel)) throw new Error('unknown channel ' + channel);
  if (!key) throw new Error('UEFNMCP_DESKTOP_PUBLISH_KEY is not set');
  const text = read(join(dir, 'latest.json'), 'utf8');
  const feed = JSON.parse(text);
  if (channelOf(feed.version) !== channel) throw new Error(`version ${feed.version} is not a ${channel} build`);
  const url = feed.platforms['windows-x86_64'].url;
  if (!url.startsWith(DOWNLOAD_BASE)) throw new Error('the feed points away from uefnmcp.com');
  const installer = decodeURIComponent(url.slice(DOWNLOAD_BASE.length));
  const path = join(dir, installer);
  const headers = { Authorization: 'Bearer ' + key };
  const check = async (response, what) => {
    if (!response.ok) throw new Error(`${what}: ${response.status} ${(await response.text()).slice(0, 200)}`);
  };
  await check(await send(url, { method: 'PUT', body: read(path), headers: { ...headers, 'Content-Length': String(size(path)), 'Content-Type': 'application/octet-stream' } }), 'installer');
  const feeds = feedsFor(channel);
  for (const name of feeds) {
    await check(await send(feedUrl(name), { method: 'PUT', body: text, headers: { ...headers, 'Content-Type': 'application/json' } }), name + ' feed');
  }
  return { version: feed.version, installer, feeds };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, channel] = process.argv.slice(2);
  const done = await publish({ dir, channel, key: process.env.UEFNMCP_DESKTOP_PUBLISH_KEY });
  console.log(`published ${done.version} (${done.installer}) to ${done.feeds.join(', ')}`);
}
