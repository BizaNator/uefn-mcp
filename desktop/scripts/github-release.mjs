import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { channelOf } from './publish.mjs';

const gh = args => execFileSync('gh', args, { encoding: 'utf8' });
const sameNames = (expected, found) => expected.length === found.length && expected.every(name => found.includes(name));

export function githubRelease({ command, repository, tag, dir, run = gh }) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !tag.startsWith('desktop-v')) {
    throw new Error('An exact Desktop tag and GitHub repository are required');
  }
  const version = tag.slice('desktop-v'.length);
  const prerelease = channelOf(version) !== 'release';
  const releases = `repos/${repository}/releases`;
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
    const release = JSON.parse(run(['api', `${releases}/${id}`]));
    if (release.id !== id || release.tag_name !== tag || release.prerelease !== prerelease
        || typeof release.draft !== 'boolean' || !Array.isArray(release.assets)
        || release.assets.some(asset => typeof asset?.name !== 'string')) {
      throw new Error('Existing GitHub release does not match the approved tag or channel');
    }
    return release;
  };
  const releaseArgs = ['release'];
  const inRepo = ['--repo', repository];
  const download = target => run([...releaseArgs, 'download', tag, ...inRepo, '--pattern', '*', '--dir', target]);
  let existing = lookup();
  if (command === 'recover') {
    if (!existing) return false;
    download(dir);
    return true;
  }
  if (command !== 'attach') throw new Error('Expected recover or attach');

  const names = readdirSync(dir);
  if (!existing) {
    run([...releaseArgs, 'create', tag, ...inRepo, '--draft', '--title', `UEFNMCP for Windows ${version}`,
      '--generate-notes', '--verify-tag', '--latest=false', ...(prerelease ? ['--prerelease'] : [])]);
    existing = lookup();
    if (!existing || !existing.draft) throw new Error('The new protected release draft is unavailable');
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
    const published = lookup();
    if (!published || published.draft) throw new Error('GitHub did not confirm release publication');
  }
  return true;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, dir] = process.argv.slice(2);
  const success = githubRelease({ command, dir, repository: process.env.GITHUB_REPOSITORY, tag: process.env.GITHUB_REF_NAME });
  console.log(success ? '1' : '0');
}
