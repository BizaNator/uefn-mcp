import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import {
  MARKER, planSync, renderSkillMd, resolveTargets, scanRoot, syncStudioSkills, manifestFromHosted, startupStudioSkillSync,
} from '../src/studio-skill-sync.js';

const PREAMBLE = 'Core safety wins.';
function manifest(over = {}) {
  return {
    org_id: 'org_aaaaaaaaaaaaaaaa', studio: 'Example Studio', role: 'viewer', project: { display_name: 'Sample Island' },
    safety_preamble: PREAMBLE, revoked_orgs: [],
    skills: [
      { dir: 'uefnmcp-studio-example-studio-naming', key: 'naming', scope: 'studio', kind: 'skill', label: 'Studio: Example Studio', version: 2, sha256: 'a1', title: 'Naming', description: '[Studio: Example Studio] Asset naming: "prefix" rules', body: 'Prefix EX_' },
      { dir: 'uefnmcp-project-sample-island-rules', key: 'rules', scope: 'p-1', kind: 'rules', label: 'Project: Sample Island', version: 1, sha256: 'b1', title: 'rules', description: '[Project: Sample Island] rules', body: 'No guns' },
    ],
    tools: [{ name: 'studio__ex_search' }],
    ...over,
  };
}
const hostedOk = (m) => ({ ok: true, result: { content: [{ type: 'text', text: JSON.stringify({ tool: 'studio_skill_sync', result: m }) }] } });

describe('studio skill sync', () => {
  it('renders a native SKILL.md: frontmatter name = folder, labeled description, safety first', () => {
    const m = manifest();
    const md = renderSkillMd(m.skills[0], m);
    assert.match(md, /^---\nname: uefnmcp-studio-example-studio-naming\ndescription: "\[Studio: Example Studio\] Asset naming: \\"prefix\\" rules"\n---\n/);
    assert.ok(md.indexOf(PREAMBLE) < md.indexOf('Prefix EX_'));
    assert.match(md, /Managed by uefn-mcp/);
  });

  it('plans writes, skips unchanged, removes revoked/deleted, never touches unmanaged folders', () => {
    const m = manifest({ revoked_orgs: ['org_bbbbbbbbbbbbbbbb'] });
    const existing = [
      { dir: 'uefnmcp-studio-example-studio-naming', marker: { org_id: m.org_id, sha256: 'a1', version: 2 } },
      { dir: 'uefnmcp-studio-example-studio-old', marker: { org_id: m.org_id } },
      { dir: 'uefnmcp-studio-other-x', marker: { org_id: 'org_bbbbbbbbbbbbbbbb' } },
      { dir: 'uefnmcp-studio-third-y', marker: { org_id: 'org_cccccccccccccccc' } },
      { dir: 'uefnmcp-project-sample-island-rules', marker: null },
      { dir: 'uefnmcp-handmade', marker: null },
    ];
    const plan = planSync(m, existing);
    assert.deepEqual(plan.keep, ['uefnmcp-studio-example-studio-naming']);
    assert.deepEqual(plan.write.map((s) => s.dir), []);
    assert.deepEqual(plan.conflicts, ['uefnmcp-project-sample-island-rules']);
    assert.deepEqual(plan.remove.sort(), ['uefnmcp-studio-example-studio-old', 'uefnmcp-studio-other-x']);
  });

  it('rejects unsafe folder names from the server', () => {
    const m = manifest({ skills: [{ ...manifest().skills[0], dir: '../../evil' }] });
    const plan = planSync(m, []);
    assert.equal(plan.write.length, 0);
    assert.deepEqual(plan.dropped, [{ key: 'naming', scope: 'studio', dir: '../../evil', reason: 'unsafe folder name' }]);
    const md = renderSkillMd({ ...m.skills[0], description: 'd'.repeat(900) }, m);
    assert.ok(md.split('\n')[2].length <= 'description: '.length + 502);
  });

  it('end to end: writes both targets, then removes on revoke, keeping user folders', async () => {
    const base = mkdtempSync(join(tmpdir(), 'ss-'));
    const targets = [{ client: 'claude', root: join(base, 'claude') }, { client: 'codex', root: join(base, 'codex') }];
    mkdirSync(join(base, 'claude', 'uefnmcp-handmade'), { recursive: true });
    const calls = [];
    let m = manifest();
    const callHosted = async (tool, args) => { calls.push([tool, args]); return hostedOk(m); };
    const r1 = await syncStudioSkills({ callHosted, targets });
    assert.equal(r1.ok, true);
    for (const t of targets) {
      const md = readFileSync(join(t.root, 'uefnmcp-studio-example-studio-naming', 'SKILL.md'), 'utf8');
      assert.match(md, /Prefix EX_/);
      assert.ok(existsSync(join(t.root, 'uefnmcp-studio-example-studio-naming', MARKER)));
    }
    assert.deepEqual(r1.studio_tools, ['studio__ex_search']);
    const r2 = await syncStudioSkills({ callHosted, targets });
    assert.equal(r2.targets[0].written.length, 0);
    assert.deepEqual(calls[1][1].known_orgs, [m.org_id]);
    // User left the studio: hosted now resolves to a personal org and reports the old org revoked.
    m = { ...manifest(), org_id: 'personal_x', studio: 'Personal', skills: [], revoked_orgs: ['org_aaaaaaaaaaaaaaaa'] };
    const r3 = await syncStudioSkills({ callHosted, targets });
    assert.equal(r3.targets[0].removed.length, 2);
    assert.deepEqual(scanRoot(targets[0].root).map((e) => e.dir), ['uefnmcp-handmade']);
  });

  it('syncs every studio the user belongs to', async () => {
    const base = mkdtempSync(join(tmpdir(), 'ss-'));
    const targets = [{ client: 'claude', root: join(base, 'c') }];
    const second = { ...manifest(), org_id: 'org_dddddddddddddddd', studio: 'Second', skills: [{ ...manifest().skills[0], dir: 'uefnmcp-studio-second-naming' }] };
    const first = manifest({ member_orgs: [{ org_id: 'org_aaaaaaaaaaaaaaaa' }, { org_id: second.org_id }] });
    const seen = [];
    const r = await syncStudioSkills({ targets, callHosted: async (_t, a) => { seen.push(a.org_id); return hostedOk(a.org_id === second.org_id ? second : first); } });
    assert.deepEqual(seen, [undefined, second.org_id]);
    assert.equal(r.studios.length, 2);
    assert.ok(existsSync(join(base, 'c', 'uefnmcp-studio-second-naming', 'SKILL.md')));
    assert.ok(existsSync(join(base, 'c', 'uefnmcp-studio-example-studio-naming', 'SKILL.md')));
  });

  it('dry run writes nothing; hosted errors surface', async () => {
    const base = mkdtempSync(join(tmpdir(), 'ss-'));
    const targets = [{ client: 'claude', root: join(base, 'c') }];
    const r = await syncStudioSkills({ callHosted: async () => hostedOk(manifest()), targets, dryRun: true });
    assert.equal(r.targets[0].written.length, 2);
    assert.equal(existsSync(join(base, 'c')), false);
    assert.equal((await syncStudioSkills({ callHosted: async () => ({ ok: false, error: 'nope' }), targets })).ok, false);
    assert.match(manifestFromHosted({ ok: true, result: { content: [{ type: 'text', text: '{"result":{}}' }] } }).error, /missing/);
  });

  it('targets: env override, none, CLAUDE_CONFIG_DIR / CODEX_HOME', () => {
    assert.deepEqual(resolveTargets('none'), []);
    const t = resolveTargets('claude,codex', { CLAUDE_CONFIG_DIR: '/c', CODEX_HOME: '/x' });
    assert.deepEqual(t.map((x) => x.root), [join('/c', 'skills'), join('/x', 'skills')]);
  });

  it('startup sync never runs unsigned or when disabled', async () => {
    let called = 0;
    const callHosted = async () => { called++; return hostedOk(manifest()); };
    assert.equal((await startupStudioSkillSync({ env: {}, signedIn: () => false, callHosted })).skipped, 'not signed in');
    assert.equal((await startupStudioSkillSync({ env: { UEFNMCP_STUDIO_SKILL_SYNC: '0' }, signedIn: () => true, callHosted })).skipped, 'disabled');
    assert.equal(called, 0);
  });
});
