import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join, dirname, basename, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { resolveProjectLayout, requireProjectLayout } from '../src/project-layout.js';
import { buildMcpServers, writeProjectMcpJson, parsePrintMcpArgs } from '../scripts/print-mcp-config.mjs';

function fixture(t) {
  const project = mkdtempSync(join(tmpdir(), 'uefn-project-layout-'));
  writeFileSync(join(project, 'Example.uefnproject'), JSON.stringify({ plugins: [] }));
  t.after(() => {
    assert.equal(dirname(project), resolve(tmpdir()));
    assert.ok(basename(project).startsWith('uefn-project-layout-'));
    rmSync(project, { recursive: true, force: true });
  });
  return project;
}
function plugin(project, name) {
  const path = join(project, 'Plugins', name);
  mkdirSync(join(path, 'Content', 'Verse'), { recursive: true });
  writeFileSync(join(path, `${name}.uplugin`), '{}');
  return join(path, 'Content', 'Verse');
}

test('existing standard Verse directory wins over plugin candidates', t => {
  const project = fixture(t), standard = join(project, 'Content', 'Verse');
  mkdirSync(standard, { recursive: true }); plugin(project, 'One'); plugin(project, 'Two');
  const layout = resolveProjectLayout({ projectPath: project, env: {} });
  assert.equal(layout.verseRoot, standard); assert.equal(layout.source, 'standard'); assert.equal(layout.exists, true);
});

test('one physically owned plugin resolves without a shallow plugin declaration', t => {
  const project = fixture(t), verse = plugin(project, 'Owned');
  const layout = resolveProjectLayout({ projectPath: join(project, 'Example.uefnproject'), env: {} });
  assert.equal(layout.verseRoot, verse); assert.equal(layout.source, 'owned_plugin'); assert.deepEqual(layout.candidates, [verse]);
  assert.equal(layout.contentRoot, dirname(verse));
  const untouched = readFileSync(join(project, 'Example.uefnproject'), 'utf8');
  const config = buildMcpServers({ indexJs: join(project, 'index.js'), projectPath: project });
  assert.equal(config.mcpServers['uefn-mcp'].env.UEFN_PROJECT_ROOT, verse.replace(/\\/g, '/'));
  assert.equal(config.mcpServers['uefn-mcp'].env.UEFN_CONTENT_ROOT, dirname(verse).replace(/\\/g, '/'));
  assert.equal(readFileSync(join(project, 'Example.uefnproject'), 'utf8'), untouched);
});

test('zero plugin candidates preserve the standard fresh-project fallback', t => {
  const project = fixture(t);
  mkdirSync(join(project, 'Plugins', 'NotAPlugin', 'Content', 'Verse'), { recursive: true });
  const layout = resolveProjectLayout({ projectPath: project, env: {} });
  assert.equal(layout.verseRoot, join(project, 'Content', 'Verse')); assert.equal(layout.source, 'standard_fallback'); assert.equal(layout.exists, false);
});

test('explicit Verse and Content roots override ambiguous automatic candidates', t => {
  const project = fixture(t); plugin(project, 'One'); plugin(project, 'Two');
  const content = join(project, 'CustomContent'), verse = join(project, 'CustomVerse');
  const explicit = requireProjectLayout({ projectPath: project, verseRoot: verse, contentRoot: content, env: {} });
  assert.equal(explicit.verseRoot, verse); assert.equal(explicit.contentRoot, content);
  const environment = requireProjectLayout({ projectPath: project, env: { UEFN_PROJECT_ROOT: verse, UEFN_CONTENT_ROOT: content } });
  assert.equal(environment.verseRoot, verse); assert.equal(environment.contentRoot, content);
  assert.equal(requireProjectLayout({ projectPath: project, contentRoot: content, env: {} }).verseRoot, join(content, 'Verse'));
  const cli = parsePrintMcpArgs(['--verse-root', verse, '--content-root', content]);
  const config = buildMcpServers({ indexJs: join(project, 'index.js'), projectPath: project, ...cli });
  assert.equal(config.mcpServers['uefn-mcp'].env.UEFN_PROJECT_ROOT, verse.replace(/\\/g, '/'));
  assert.equal(config.mcpServers['uefn-mcp'].env.UEFN_CONTENT_ROOT, content.replace(/\\/g, '/'));
});

test('ambiguous roots report candidates and refuse config writes before changing files', t => {
  const project = fixture(t), one = plugin(project, 'One'), two = plugin(project, 'Two');
  const existing = '{"mcpServers":{"unrelated":{"command":"keep"}}}\n';
  writeFileSync(join(project, '.mcp.json'), existing);
  const layout = resolveProjectLayout({ projectPath: project, env: {} });
  assert.equal(layout.status, 'ambiguous'); assert.equal(layout.verseRoot, null); assert.deepEqual(layout.candidates, [one, two]);
  assert.throws(() => writeProjectMcpJson({ projectPath: project, indexJs: join(project, 'index.js') }), /Multiple.*Candidates:/);
  assert.equal(readFileSync(join(project, '.mcp.json'), 'utf8'), existing);
  assert.equal(existsSync(join(project, '.cursor', 'mcp.json')), false);
});

test('runtime config shares plugin resolution and preserves explicit overrides', t => {
  const project = fixture(t), verse = plugin(project, 'Owned');
  const configUrl = new URL('../src/config.js', import.meta.url).href;
  const code = `const m=await import(${JSON.stringify(configUrl)});console.log(JSON.stringify({root:m.CONFIG.projectRoot,layout:m.PROJECT_LAYOUT}));`;
  const env = { ...process.env, UEFN_PROJECT_PATH: project, UEFN_PROJECT_ROOT: '', UEFN_CONTENT_ROOT: '' };
  const auto = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8' }));
  assert.equal(auto.root, verse);
  const custom = join(project, 'Explicit');
  const explicit = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { env: { ...env, UEFN_PROJECT_ROOT: custom }, encoding: 'utf8' }));
  assert.equal(explicit.root, custom);
});
