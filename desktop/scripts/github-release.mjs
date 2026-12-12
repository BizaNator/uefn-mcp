import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { channelOf } from './publish.mjs';

const gh = args => execFileSync('gh', args, { encoding: 'utf8' });
const delay = milliseconds => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
const draftDiscoveryDelays = [0, 1_000, 2_000, 4_000, 8_000, 15_000];
const sameNames = (expected, found) => expected.length === found.length && expected.every(name => found.includes(name));

export function githubRelease({ command, repository, tag, dir, run = gh, wait = delay }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !tag.startsWith('desktop-v')) {
    throw new Error('An exact Desktop tag and GitHub repository are required');
  }
  const version = tag.slice('desktop-v'.length);
  const prerelease = channelOf(version) !== 'release';
  const releases = `repos/${repository}/releases`;
  const validateRelease = (release, id = release?.id) => {
    if (!Number.isSafeInteger(id) || id < 1 || release?.id !== id
        || release.tag_name !== tag || release.prerelease !== prerelease
        || typeof release.draft !== 'boolean' || !Array.isArray(release.assets)
        || release.assets.some(asset => typeof asset?.name !== 'string')) {
      throw new Error('GitHub release does not match the approved tag or channel');
    }
    return release;
  };
  const readRelease = id => validateRelease(JSON.parse(run(['api', `${releases}/${id}`])), id);
  const lookup = () => {
    // The tag endpoint can omit drafts. The authenticated contents:write job
    // can see drafts in the release list. An API failure is never absence.
    const output = run(['api', '--paginate', '--jq', '.[] | [.id,.tag_name] | @json', `${releases}?per_page=100`]).trim();
    const entries = output ? output.split(/\r?\n/).map(line => JSON.parse(line)) : [];
    if (entries.some(item => !Array.isArray(item) || item.length !== 2 ||
      !Number.isSafeInteger(item[0]) || item[0] < 1 || typeof item[1] !== 'string')) {
      throw new Error('Unexpected GitHub release listing');
    }
    const matches = entries.filter(([, name]) => name === tag);
    if (matches.length > 1) throw new Error('GitHub lists multiple releases for the same tag');
    if (!matches.length) return null;
    const [id] = matches[0];
    return readRelease(id);
  };
  const releaseArgs = ['release'];
  const inRepo = ['--repo', repository];
  const download = target => run([...releaseArgs, 'download', tag, ...inRepo, '--pattern', '*', '--dir', target]);
  const waitForDraftTag = id => {
    // Upload and download resolve drafts by tag internally. Confirm that the same
    // draft is visible to that resolver before letting either command use it.
    const args = [...releaseArgs, 'view', tag, ...inRepo, '--json', 'apiUrl,tagName,isDraft,isPrerelease'];
    for (const milliseconds of draftDiscoveryDelays) {
      if (milliseconds) wait(milliseconds);
      let visible;
      try {
        visible = JSON.parse(run(args));
      } catch (error) {
        if (String(error.stderr || error.message).trim() === 'release not found') continue;
        throw error;
      }
      if (visible?.apiUrl !== `https://api.github.com/${releases}/${id}` || visible.tagName !== tag
          || visible.isDraft !== true || visible.isPrerelease !== prerelease) {
        throw new Error('GitHub tag lookup did not resolve to the newly created draft');
      }
      return;
    }
    throw new Error('The new protected release draft is not yet visible by tag');
  };
  let existing = lookup();
  if (command === 'recover') {
    if (!existing) return false;
    download(dir);
    return true;
  }
  if (command !== 'attach') throw new Error('Expected recover or attach');

  const names = readdirSync(dir);
  if (!existing) {
    // Releases can create a missing tag. Check the exact protected ref before creating one.
    const ref = JSON.parse(run(['api', `repos/${repository}/git/ref/tags/${tag}`]));
    if (ref?.ref !== `refs/tags/${tag}` || !['commit', 'tag'].includes(ref.object?.type)
        || !/^[a-f0-9]{40}$/.test(ref.object?.sha ?? '')) {
      throw new Error('GitHub did not confirm the exact protected tag');
    }
    existing = validateRelease(JSON.parse(run(['api', '--method', 'POST', releases,
      '-f', `tag_name=${tag}`, '-f', `name=UEFNMCP for Windows ${version}`,
      '-F', 'draft=true', '-F', `prerelease=${prerelease}`, '-F', 'generate_release_notes=true',
      '-f', 'make_latest=false'])));
    if (!existing.draft) throw new Error('GitHub did not return a release draft');
    waitForDraftTag(existing.id);
  }

  if (existing.draft) {
    const uploaded = new Set(existing.assets.map(asset => asset.name));
    if ([...uploaded].some(name => !names.includes(name))) throw new Error('Unexpected GitHub draft asset');
    for (const name of names) {
      if (!uploaded.has(name)) run([...releaseArgs, 'upload', tag, ...inRepo, join(dir, name)]);
    }
  }
  const scratch = mkdtempSync(join(tmpdir(), 'desktop-release-readback-'));
  try {
    download(scratch);
    if (!sameNames(names, readdirSync(scratch)) ||
        names.some(name => !readFileSync(join(dir, name)).equals(readFileSync(join(scratch, name))))) {
      throw new Error('GitHub release assets differ from the verified bundle');
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  if (existing.draft) {
    run([...releaseArgs, 'edit', tag, ...inRepo, '--draft=false', '--latest=false']);
    const published = readRelease(existing.id);
    if (published.draft) throw new Error('GitHub did not confirm release publication');
  }
  return true;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, dir] = process.argv.slice(2);
  const success = githubRelease({ command, dir, repository: process.env.GITHUB_REPOSITORY, tag: process.env.GITHUB_REF_NAME });
  console.log(success ? '1' : '0');
}
