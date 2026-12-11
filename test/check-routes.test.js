import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CORE_TOOLS, TOOLSETS, describeToolset, enableToolsetOnServer } from '../src/toolsets.js';
import { CHECK_ROUTE_SKILL_IDS, EVIDENCE_UPLOAD_KINDS, MEASURED_EVIDENCE, reusePrivateRun, routeStudioCheck, routesForToolset } from '../src/check-routes.js';
import { createUeFnMcpServer } from '../src/server.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = rel => readFileSync(join(ROOT, rel), 'utf8');
const catalog = JSON.parse(read('data/epic-mcp/catalog.json'));
const registered = new Set([...CORE_TOOLS, ...TOOLSETS.flatMap(ts => ts.tools)]);
const STEER = 'Before a cinematic, level, or performance check:';

describe('studio check routes', () => {
  it('maps cinematic, level, and performance aliases onto real client tools', () => {
    assert.equal(routeStudioCheck('levels').check, 'level');
    assert.deepEqual(routeStudioCheck('layout').aliases, ['levels', 'layout', 'placement']);
    assert.equal(routeStudioCheck('sequencer').check, 'cinematic');
    assert.deepEqual(routeStudioCheck('sequencer').aliases, ['cinematics', 'sequencer', 'sequence']);
    assert.equal(routeStudioCheck('profiling').check, 'performance');
    assert.deepEqual(routeStudioCheck('profiling').aliases, ['profiling', 'profiler', 'memory']);
    assert.ok(routeStudioCheck('level').client_tools.includes('discover_editor_capabilities'));
    assert.deepEqual(routeStudioCheck('unknown'), { ok: false, error: 'unknown_studio_check', known: ['level', 'cinematic', 'performance'] });
    for (const intent of ['level', 'cinematic', 'performance']) {
      const route = routeStudioCheck(intent);
      assert.equal(route.ok, true);
      assert.ok(route.skills.length > 0);
      for (const tool of route.client_tools) assert.ok(registered.has(tool), tool);
      for (const kind of route.evidence_upload.kinds) assert.ok(EVIDENCE_UPLOAD_KINDS.includes(kind), kind);
      assert.equal(route.evidence_upload.tool, 'upload_playtest_evidence');
      assert.equal(route.execution.destructive_native_tools, 'require_explicit_request');
      assert.equal(route.execution.uncertainty, 'reconcile_same_request_do_not_retry');
      assert.deepEqual(route.execution.identity, ['project_id', 'editor_pid', 'window_pid']);
      assert.equal(route.execution.offline_index_proves, 'snapshot_only_not_live_availability');
      for (const id of route.skills) assert.ok(CHECK_ROUTE_SKILL_IDS.includes(id), id);
      assert.equal(route.measured_evidence, MEASURED_EVIDENCE);
      assert.ok(route.execution.out_of_scope.includes('no new upload endpoint'));
      assert.ok(route.execution.out_of_scope.includes('uncertainty is not retried'));
      assert.ok(route.execution.out_of_scope.includes('no public screenshot or content publish'));
    }
    const performance = routeStudioCheck('performance');
    assert.deepEqual(performance.enable_before_build_performance_audit, ['playtest', 'performance']);
    assert.equal(performance.client_tools[0], 'discover_editor_capabilities');
    assert.ok(performance.client_tools.indexOf('upload_playtest_evidence') < performance.client_tools.indexOf('build_performance_audit'));
    assert.equal(performance.measured_evidence.not_a_pass.profiler_png, 'not_fps_or_gameplay_pass');
    assert.equal(performance.measured_evidence.not_a_pass.raw_utrace, 'not_parsed_metrics');
    assert.deepEqual(performance.measured_evidence.receipt_fields, ['evidence.id', 'evidence.sha256', 'revision']);
    assert.deepEqual(performance.measured_evidence.run_fields, ['actor_uid', 'client_id']);
    assert.equal(performance.measured_evidence.relay_identity_not_run_ownership, 'machine_id');
    assert.equal(performance.measured_evidence.evidence_kinds_include, 'screenshot');
    assert.equal(performance.measured_evidence.check_kind_not_evidence_kind, 'inference');
    assert.equal(EVIDENCE_UPLOAD_KINDS.includes('screenshot'), true);
    assert.equal(EVIDENCE_UPLOAD_KINDS.includes('inference'), false);
    assert.deepEqual(performance.measured_evidence.run_list.args, ['project_id', 'org_id', 'limit']);
    assert.equal(performance.measured_evidence.run_create.scenario, 'string_max_200');
  });

  it('reuses a private run only for whoami.uid and the upload client_id while queued or running and unreported', () => {
    const current = { uid: 'whoami-a', client_id: 'client-a' };
    const row = { actor_uid: 'whoami-a', client_id: 'client-a', machine_id: 'editor-1', lifecycle: 'running', report: null };
    assert.equal(reusePrivateRun(row, current).reuse, true);
    assert.equal(reusePrivateRun({ ...row, lifecycle: 'queued', report: undefined }, current).reuse, true);
    assert.equal(reusePrivateRun({ ...row, machine_id: 'other-relay' }, current).reuse, true);
    assert.equal(reusePrivateRun({ ...row, actor_uid: 'someone-else' }, current).reuse, false);
    assert.equal(reusePrivateRun({ ...row, client_id: 'other-client' }, current).reuse, false);
    assert.equal(reusePrivateRun({ client_id: 'client-a', machine_id: 'editor-1', lifecycle: 'queued' }, current).reuse, false);
    assert.equal(reusePrivateRun({ ...row, lifecycle: 'completed' }, current).reuse, false);
    assert.equal(reusePrivateRun({ ...row, report: { status: 'complete' } }, current).otherwise, 'playtest_run_create');
  });

  it('cites only snapshot families that exist in the offline catalog', () => {
    const sets = new Map(catalog.toolsets.map(set => [set.name, set.category]));
    for (const intent of ['cinematic', 'performance']) {
      const families = routeStudioCheck(intent).offline_snapshot_families;
      assert.ok(families.length > 0);
      for (const family of families) {
        assert.equal(sets.get(family.name), family.category, family.name);
        assert.equal(family.availability, 'observed_in_registry_snapshot');
        assert.equal(family.execution_verified, false);
      }
    }
    const names = catalog.tools.map(tool => tool.tool_name || tool.name);
    for (const prefix of routeStudioCheck('performance').execution.native_name_prefixes_require_live_discovery_and_user_confirmation) {
      assert.ok(names.some(name => name === prefix || name.endsWith(`.${prefix}`) || name.includes(`.${prefix}`)), prefix);
    }
    assert.equal(routeStudioCheck('level').offline_snapshot_families.length, 0);
  });

  it('keeps evidence kinds inside the private upload contract', () => {
    const source = read('src/playtest-tools.js');
    for (const kind of EVIDENCE_UPLOAD_KINDS) assert.match(source, new RegExp(`'${kind}'`));
    assert.match(routeStudioCheck('performance').note, /does not contact uefnmcp/);
    assert.equal(routeStudioCheck('performance').local_tool_does_not_upload, 'build_performance_audit');
    assert.equal(routeStudioCheck('performance').dry_run_first, true);
  });

  it('returns the routes from playtest and performance toolset activation', () => {
    const playtest = describeToolset('playtest');
    assert.deepEqual(playtest.check_routes.map(route => route.check), ['level', 'cinematic', 'performance']);
    assert.deepEqual(playtest.check_routes.find(route => route.check === 'cinematic').aliases, ['cinematics', 'sequencer', 'sequence']);
    const performance = describeToolset('performance');
    assert.deepEqual(performance.check_routes.map(route => route.check), ['performance']);
    assert.equal(describeToolset('scene').check_routes, undefined);
    const server = createUeFnMcpServer();
    const enabled = enableToolsetOnServer(server, 'playtest');
    assert.deepEqual(routesForToolset('playtest').map(route => route.check), enabled.check_routes.map(route => route.check));
  });

  it('steers task instructions toward discovery, skills, and private upload', () => {
    const files = ['src/server.js', 'AGENTS.md', 'CLAUDE.md', 'scripts/print-mcp-config.mjs'];
    for (const rel of files) {
      const text = read(rel);
      assert.match(text, new RegExp(STEER), rel);
      assert.match(text, /upload_playtest_evidence/, rel);
      assert.match(text, /discover_editor_capabilities/, rel);
      assert.match(text, /get_skill\('uefn-playtesting'\)/, rel);
      assert.match(text, /get_skill\('uefn-production-loops'\)/, rel);
      assert.match(text, /get_skill\('uefn-performance-audit'\)/, rel);
      assert.match(text, /enable_toolset\('playtest'\)/, rel);
      assert.match(text, /enable_toolset\('performance'\)/, rel);
      assert.match(text, /build_performance_audit does not upload/, rel);
      assert.match(text, /offline snapshot, not live availability/, rel);
      assert.match(text, /Do not auto-execute destructive native tools/, rel);
      assert.match(text, /Keep project, PID, and window identity/, rel);
      assert.match(text, /Uncertainty is not retried/, rel);
      assert.match(text, /Aliases include layout, placement, sequencer, and profiling/, rel);
      assert.doesNotMatch(text, /\b(?:Jev|TypeSafe|Sol)\b|uefn-jev-playtesting/i, rel);
    }
    const instructions = read('src/server.js').match(/instructions:\s*`([\s\S]*?)`/)[1];
    assert.match(instructions, new RegExp(STEER));
  });

  it('keeps hosted pointers compact and free of provider names', () => {
    for (const rel of [
      'skills/uefn-playtesting/SKILL.md',
      'skills/uefn-production-loops/SKILL.md',
      'skills/uefn-performance-audit/SKILL.md',
      'skills/uefn-tool-contracts/SKILL.md',
      'skills/epic-valkyrie-mcp/SKILL.md',
      'plugins/uefnmcp/skills/uefn-playtesting/SKILL.md',
      'plugins/uefnmcp/skills/uefn-production-loops/SKILL.md',
      'plugins/uefnmcp/skills/uefn-performance-audit/SKILL.md',
      'plugins/uefnmcp/skills/uefn-tool-contracts/SKILL.md',
      'plugins/uefnmcp/skills/epic-valkyrie-mcp/SKILL.md',
    ]) {
      const text = read(rel);
      assert.ok(text.split('\n').length < 30, rel);
      assert.match(text, /upload_playtest_evidence/);
      assert.match(text, /discover_editor_capabilities/);
      assert.match(text, /offline catalog/i);
      assert.match(text, /Do not auto-execute destructive native tools/);
      assert.match(text, /Uncertainty is not retried/);
      assert.doesNotMatch(text.replaceAll('JEV-PLAYTEST-SUITE.md', ''), /\b(?:Jev|TypeSafe|Sol)\b|uefn-jev-playtesting/i);
    }
  });
});
