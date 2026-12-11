#!/usr/bin/env node
// Put a signed build on uefnmcp.com for the app's update channels.
//   node desktop/scripts/publish.mjs <out dir from make-latest> <release | beta | alpha>
// The installer goes up first, then the feed for that one channel. Needs UEFNMCP_DESKTOP_PUBLISH_KEY (the same value as
// the site's DESKTOP_PUBLISH_KEY secret). The key decides who may publish; the app trusts an update
// only by its signature.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOWNLOAD_BASE } from './make-latest.mjs';

export const CHANNELS = ['release', 'beta', 'alpha'];

/** The channel a version belongs to: 1.2.3 release, 1.2.3-beta.N beta, 1.2.3-alpha.N alpha. */
export function channelOf(version) {
  const match = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(alpha|beta)\.(?:0|[1-9]\d*))?$/.exec(version);
  if (!match || match[0] !== version || version.length >= 64) throw new Error('unexpected desktop version');
  return match[1] || 'release';
}

export const feedUrl = channel => DOWNLOAD_BASE + (channel === 'release' ? '' : channel + '/') + 'latest.json';

async function readbackSha256(response, size) {
  if (!response.ok || !response.body) throw new Error(`installer readback: ${response.status}`);
  const reader = response.body.getReader();
  const hash = createHash('sha256');
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > size) throw new Error('installer readback has unexpected size');
      hash.update(value);
    }
    if (bytes !== size) throw new Error('installer readback has unexpected size');
    return hash.digest('hex');
  } finally {
    await reader.cancel();
  }
}

function sameFeed(expected, actual) {
  return expected.version === actual?.version && expected.pub_date === actual.pub_date &&
    expected.notes === actual.notes &&
    expected.platforms?.['windows-x86_64']?.url === actual.platforms?.['windows-x86_64']?.url &&
    expected.platforms?.['windows-x86_64']?.signature === actual.platforms?.['windows-x86_64']?.signature;
}

export async function publish({ dir, channel, key, send = fetch, read = readFileSync }) {
  if (!CHANNELS.includes(channel)) throw new Error('unknown channel ' + channel);
  if (!key) throw new Error('UEFNMCP_DESKTOP_PUBLISH_KEY is not set');
  const text = read(join(dir, 'latest.json'), 'utf8');
  const feed = JSON.parse(text);
  if (channelOf(feed.version) !== channel) throw new Error(`version ${feed.version} is not a ${channel} build`);
  const artifact = feed.platforms?.['windows-x86_64'];
  const installer = `UEFNMCP_${feed.version}_x64-setup.exe`;
  const url = feedUrl(channel).replace(/latest\.json$/, installer);
  if (artifact?.url !== url || typeof artifact.signature !== 'string' ||
      !/^[A-Za-z0-9+/=]{1,4096}$/.test(artifact.signature)) {
    throw new Error('feed must name the exact signed installer for its version and channel');
  }
  const bytes = read(join(dir, installer));
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw new Error('installer bytes unavailable');
  const digest = createHash('sha256').update(bytes).digest('hex');
  const headers = { Authorization: 'Bearer ' + key };
  const readPublic = url => send(url, { method: 'GET', redirect: 'error', cache: 'no-store' });
  const check = (response, what) => {
    if (!response.ok) throw new Error(`${what}: ${response.status}`);
  };
  // A retry first verifies immutable bytes already served at this exact version.
  let served = await readPublic(url);
  if (served.status === 404) {
    check(await send(url, {
      method: 'PUT', redirect: 'error', body: bytes,
      headers: { ...headers, 'Content-Length': String(bytes.length), 'Content-Type': 'application/octet-stream',
        'X-Desktop-SHA256': digest, 'X-Desktop-Signature': artifact.signature },
    }), 'installer');
    served = await readPublic(url);
  }
  if (await readbackSha256(served, bytes.length) !== digest) throw new Error('installer readback digest differs');
  check(await send(feedUrl(channel), {
    method: 'PUT', redirect: 'error', body: text, headers: { ...headers, 'Content-Type': 'application/json',
      'X-Desktop-Readback-SHA256': digest },
  }), channel + ' feed');
  const servedFeed = await readPublic(feedUrl(channel));
  check(servedFeed, channel + ' feed readback');
  if (!sameFeed(feed, await servedFeed.json())) throw new Error('channel feed readback differs');
  return { version: feed.version, installer, channel, sha256: digest };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [dir, channel] = process.argv.slice(2);
  const done = await publish({ dir, channel, key: process.env.UEFNMCP_DESKTOP_PUBLISH_KEY });
  console.log(`published ${done.version} (${done.installer}) to ${done.channel}`);
}
