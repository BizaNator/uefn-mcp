import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { githubRelease } from '../desktop/scripts/github-release.mjs';

function fixture(t, tag = 'desktop-v0.4.0-alpha.1', options = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'desktop-github-release-fixture-'));
  t.after(() => rmSync(directory, { recursive:true, force:true }));
  const dir = join(directory, 'sealed');
  mkdirSync(dir);
  const files = { 'installer.exe': 'sealed installer', 'latest.json': 'sealed feed' };
  for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content);
  const other = { id: 99, tag_name: 'v1.0.21', draft: false, prerelease: false, data: new Map() };
  const releases = new Map([[other.id, other]]);
  const trace = [];
  const waits = [];
  let createdInRequest = false;
  let views = 0;
  const repo = 'repos/BizaNator/uefn-mcp/releases';
  const serialize = release => JSON.stringify({
    id: release.id, tag_name: release.tag_name, draft: release.draft, prerelease: release.prerelease,
    assets: [...release.data.keys()].map(name => ({ name })),
  });
  const put = (draft, data = {}, overrides = {}) => releases.set(101, {
    id: 101, tag_name: tag, draft, prerelease: tag.includes('-alpha.'), data: new Map(Object.entries(data)), ...overrides,
  });
  const run = args => {
    trace.push(args);
    if (args[0] === 'api') {
      const path = args.at(-1);
      if (args[1] === '--method' && args[2] === 'POST') {
        assert.deepEqual(args.slice(3), [repo, '-f', `tag_name=${tag}`,
          '-f', `name=UEFNMCP for Windows ${tag.slice('desktop-v'.length)}`,
          '-F', 'draft=true', '-F', `prerelease=${tag.includes('-alpha.')}`,
          '-F', 'generate_release_notes=true', '-f', 'make_latest=false']);
        assert.ok(!releases.has(101), 'must not recreate an existing draft');
        createdInRequest = true;
        put(true, {}, options.createOverrides);
        return serialize(releases.get(101));
      }
      if (path === `repos/BizaNator/uefn-mcp/git/ref/tags/${tag}`) {
        if (options.missingTag) throw new Error('HTTP 404: exact remote tag missing');
        return JSON.stringify({ ref: `refs/tags/${tag}`, object: { type: 'tag', sha: 'a'.repeat(40) } });
      }
      if (args.includes('--paginate')) {
        assert.equal(args[args.indexOf('--jq') + 1], '.[] | [.id,.tag_name] | @json');
        return [other, ...(releases.has(101) && !createdInRequest ? [releases.get(101)] : [])]
          .map(release => JSON.stringify([release.id, release.tag_name])).join('\r\n');
      }
      assert.equal(path, repo + '/101');
      return serialize(releases.get(101));
    }
    assert.deepEqual(args.slice(2,5), [tag, '--repo', 'BizaNator/uefn-mcp']);
    const action = args[1];
    if (action === 'view') {
      assert.deepEqual(args.slice(5), ['--json', 'apiUrl,tagName,isDraft,isPrerelease']);
      if (options.viewError) throw new Error(options.viewError);
      if (++views <= (options.hiddenViews ?? 0)) throw Object.assign(new Error('gh exited'), { stderr: 'release not found\n' });
      const visible = releases.get(101);
      return JSON.stringify({ apiUrl: `https://api.github.com/${repo}/${options.visibleId ?? visible.id}`,
        tagName: visible.tag_name, isDraft: visible.draft, isPrerelease: visible.prerelease });
    } else if (action === 'upload') {
      const upload = args.at(-1), name = basename(upload);
      const target = releases.get(101);
      assert.ok(target.draft && !target.data.has(name) && !args.includes('--clobber'));
      target.data.set(name, readFileSync(upload, 'utf8'));
    } else if (action === 'download') {
      const folder = args.at(-1);
      mkdirSync(folder, { recursive:true });
      for (const [name, content] of releases.get(101).data) writeFileSync(join(folder,name),content);
    } else if (action === 'edit') {
      assert.ok(args.includes('--latest=false') && args.includes('--draft=false'));
      releases.get(101).draft = false;
    } else assert.fail('Unexpected GitHub command');
  };
  const invoke = (command, extra = {}) => githubRelease({ command, repository: 'BizaNator/uefn-mcp', tag, dir, run, wait: ms => waits.push(ms), ...extra });
  return { releases, trace, waits, invoke, put, files, directory };
}

test('the first Desktop prerelease handles a lagging release list and draft resolver', t => {
  const f = fixture(t, undefined, { hiddenViews: 2 });
  assert.equal(f.invoke('recover'), false);
  assert.equal(f.invoke('attach'), true);
  assert.equal(f.releases.get(101).draft, false);
  assert.equal(f.releases.get(101).prerelease, true);
  assert.deepEqual(Object.fromEntries(f.releases.get(101).data), f.files);
  assert.equal(f.releases.get(99).tag_name, 'v1.0.21');
  assert.deepEqual(f.waits, [1000, 2000]);
  assert.equal(f.trace.filter(args => args.includes('--paginate')).length, 2); // one for each initial command
  assert.equal(f.trace.filter(args => args[1] === 'view').length, 3);
  assert.deepEqual(f.trace.at(-1), ['api', 'repos/BizaNator/uefn-mcp/releases/101']);
});

test('draft discovery stops on a different immutable release, then on bounded absence', t => {
  const mismatched = fixture(t, undefined, { visibleId: 102 });
  assert.throws(() => mismatched.invoke('attach'), /did not resolve to the newly created draft/);
  assert.deepEqual(mismatched.waits, []);
  assert.ok(mismatched.trace.every(args => !['upload', 'edit'].includes(args[1])));

  const unavailable = fixture(t, undefined, { hiddenViews: Infinity });
  assert.throws(() => unavailable.invoke('attach'), /not yet visible by tag/);
  assert.deepEqual(unavailable.waits, [1000, 2000, 4000, 8000, 15000]);
  assert.ok(unavailable.trace.every(args => !['upload', 'edit'].includes(args[1])));
});

test('creation requires the exact remote tag and validates the returned draft before any lookup by tag', t => {
  const missing = fixture(t, undefined, { missingTag: true });
  assert.throws(() => missing.invoke('attach'), /exact remote tag missing/);
  assert.ok(missing.trace.every(args => !args.includes('POST')));

  const invalid = fixture(t, undefined, { createOverrides: { draft: false } });
  assert.throws(() => invalid.invoke('attach'), /did not return a release draft/);
  assert.ok(invalid.trace.every(args => !['view', 'upload', 'edit'].includes(args[1])));

  const forbidden = fixture(t, undefined, { viewError: 'HTTP 403' });
  assert.throws(() => forbidden.invoke('attach'), /HTTP 403/);
  assert.deepEqual(forbidden.waits, []);
});


test('partial draft reuses present bytes and resumes only the missing assets', t => {
  const f = fixture(t);
  f.put(true, { 'installer.exe': f.files['installer.exe'] });
  const recovery = join(f.directory,'restored');
  assert.equal(f.invoke('recover', { dir: recovery }), true);
  assert.equal(readFileSync(join(recovery,'installer.exe'),'utf8'), f.files['installer.exe']);
  f.trace.length = 0;
  assert.equal(f.invoke('attach'), true);
  assert.deepEqual(f.trace.filter(args => args[0] === 'release').map(args => args[1]), ['upload','download','edit']);
  assert.equal(basename(f.trace.find(args => args[1] === 'upload').at(-1)), 'latest.json');
  f.trace.length = 0;
  assert.equal(f.invoke('attach'), true);
  assert.deepEqual(f.trace.filter(args => args[0] === 'release').map(args => args[1]), ['download']);
});

test('API failures, mismatched tag/channel and different immutable assets do not publish', t => {
  const f = fixture(t);
  for (const failure of ['HTTP 401', 'HTTP 403', 'network timeout']) {
    assert.throws(() => f.invoke('attach',{ run: () => { throw new Error(failure); } }), new RegExp(failure));
  }
  f.put(true, f.files, { prerelease:false });
  assert.throws(() => f.invoke('attach'), /approved tag or channel/);
  f.put(false, { ...f.files,'installer.exe':'unapproved bytes' });
  assert.throws(() => f.invoke('attach'), /differ from the verified bundle/);
  assert.ok(f.trace.every(args => !['create','upload','edit'].includes(args[1])));
});

test('a plain-version Desktop release is never marked as a prerelease', t => {
  const f = fixture(t,'desktop-v0.4.0');
  assert.equal(f.invoke('attach'), true);
  assert.equal(f.releases.get(101).prerelease, false);
});
