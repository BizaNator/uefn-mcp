import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'fs';
import { dirname, join, relative } from 'path';
import { fileURLToPath } from 'url';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const Ajv = require('ajv');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLUGIN_SKILLS = join(ROOT, 'plugins', 'uefnmcp', 'skills');

/** Generic hosted-pointer skills copied into plugins/uefnmcp. Local install/editor skills stay in skills/. */
export const COPIED_SKILLS = [
  'uefn-tool-contracts/SKILL.md',
  'verse-change-workflow/SKILL.md',
  'uefn-welcome/SKILL.md',
  'uefn-production-workflow/SKILL.md',
  'uefn-environment-dressing/SKILL.md',
  'uefn-verse-pitfalls/SKILL.md',
  'uefn-verse-naming/SKILL.md',
  'uefn-asset-org/SKILL.md',
  'uefn-asset-validation/SKILL.md',
  'uefn-materials/SKILL.md',
  'uefn-audio/SKILL.md',
  'uefn-audio/uefn-audio-metasound/SKILL.md',
  'uefn-audio/uefn-audio-attenuation/SKILL.md',
  'uefn-audio/uefn-audio-mixer/SKILL.md',
  'uefn-audio/uefn-audio-clips/SKILL.md',
  'uefn-audio/uefn-audio-patchwork/SKILL.md',
  'uefn-audio/uefn-audio-sync/SKILL.md',
  'uefn-audio/uefn-audio-optimize/SKILL.md',
  'uefn-audio/uefn-audio-midi/SKILL.md',
  'epic-valkyrie-mcp/SKILL.md',
  'epic-unreal-mcp/SKILL.md',
  'uefn-jev-playtesting/SKILL.md',
  'uefn-playtesting/SKILL.md',
  'uefn-console-playtest/SKILL.md',
  'uefn-production-loops/SKILL.md',
  'uefn-python-scripting/SKILL.md',
  'uefn-level-scripting/SKILL.md',
  'uefn-day-sequence/SKILL.md',
  'uefn-scene-building/SKILL.md',
  'uefn-scene-graph-perception/SKILL.md',
  'uefn-scene-building/uefn-building/SKILL.md',
  'uefn-scene-building/uefn-scene-graph-kits/SKILL.md',
  'UI/SKILL.md',
  'uefn-ui-artist/SKILL.md',
  'uefn-characters/SKILL.md',
  'uefn-character-import/SKILL.md',
  'blender-to-uefn/SKILL.md',
  'blender-character-interchange/SKILL.md',
  'uefn-canvas/SKILL.md',
  'uefn-character-animation/SKILL.md',
  'uefn-stylized-characters/SKILL.md',
  'uefn-modular-characters/SKILL.md',
  'uefn-npc-personas/SKILL.md',
  'uefn-scene-graph-vehicles/SKILL.md',
  'uefn-shared-project-no-team/SKILL.md',
  'uefn-geometry-bake-and-prune/SKILL.md',
  'uefn-ai-crew-production/SKILL.md',
  'uefn-tag-driven-gameplay/SKILL.md',
  'uefn-scene-graph-props/SKILL.md',
  'uefn-editor-production-pitfalls/SKILL.md',
  'uefn-ai-generated-heads/SKILL.md',
  'unreal-uefn-migration/SKILL.md',
  'uefn-vcol-items/SKILL.md',
  'uefn-itemization/SKILL.md',
  'uefn-inventory/SKILL.md',
  'uefn-loot-pools/SKILL.md',
  'uefn-custom-weapons/SKILL.md',
  'uefn-p4/SKILL.md',
  'uefn-lore/SKILL.md',
  'uefn-concept-mode/SKILL.md',
  'uefn-multiplayer-state/SKILL.md',
  'uefn-epic-update-troubleshooting/SKILL.md',
  'uefn-editor-dialogs/SKILL.md',
  'uefn-performance-audit/SKILL.md',
  'uefn-voice-lines/SKILL.md',
  'uefn-validation-loops/SKILL.md',
  'uefn-reports/SKILL.md',
  'uefn-voice-loop-test/SKILL.md',
  'uefn-persona-voice-test/SKILL.md',
  'uefn-agent-messaging/SKILL.md',
  'uefn-mcp-connectivity/SKILL.md',
  'verse-dependency-audit/SKILL.md',
  'uefn-progression-quests/SKILL.md',
  'uefn-publishing-package/SKILL.md',
  'uefn-in-island-transactions/SKILL.md',
  'uefn-creator-publishing/SKILL.md',
  'uefn-island-metrics/SKILL.md',
  'uefn-performance-audit/references/PERFORMANCE_AUDIT_EXPORT_SCHEMA.md',
];

const PATCHED_COPIES = new Set([
  'uefn-lore/SKILL.md',
  'uefn-epic-update-troubleshooting/SKILL.md',
]);

// These pointers are nested two levels deeper in the plugin; only their local
// document targets differ. Keep checking the rest of each copy byte-for-byte.
const REBASED_DOCUMENT_LINKS = new Set([
  'uefn-jev-playtesting/SKILL.md',
  'uefn-playtesting/SKILL.md',
  'uefn-production-loops/SKILL.md',
]);

/**
 * Island, creator, and account names that must not ship inside the plugin.
 * The word "island" by itself is the UEFN project concept and is allowed.
 */
export const PLUGIN_NAME_PATTERNS = [
  /\bBizaNator\b/i,
  /\bBiloxi(?:Studios)?\b/i,
  /\bVerseIsland\b/,
  /verseisland/i,
  /\bMyIsland\b/,
  /\bHYDRA\b/,
  /\bEROS\b/,
  /\bCityOfBrains\b/,
  /\bGrae\b/,
  /Template_CharacterCameras/,
  /GameDev[\\/]+UEFN[\\/]+[A-Za-z0-9_.-]+/,
  /github\.com\/[A-Za-z0-9_.-]+\/(?:uefn-mcp|VerseIsland)/,
];

function readJson(rel) {
  return JSON.parse(readFileSync(join(ROOT, rel), 'utf8'));
}

function walkFiles(dir, acc = []) {
  for (const name of readdirSync(dir, { withFileTypes: true })) {
    const abs = join(dir, name.name);
    if (name.isDirectory()) walkFiles(abs, acc);
    else acc.push(abs);
  }
  return acc;
}

function ajv() {
  return new Ajv({ allErrors: true, strict: false, validateFormats: false });
}

function errorsOf(validate) {
  return (validate.errors || []).map((e) => `${e.instancePath} ${e.message}`).join('; ');
}

describe('plugin marketplace manifests', () => {
  const marketplaceSchema = JSON.parse(readFileSync(
    join(ROOT, 'test', 'fixtures', 'claude-code-marketplace.schema.json'),
    'utf8',
  ));
  const pluginSchema = JSON.parse(readFileSync(
    join(ROOT, 'test', 'fixtures', 'claude-code-plugin-manifest.schema.json'),
    'utf8',
  ));

  it('marketplace.json matches the Claude Code marketplace schema and lists both plugins', () => {
    const validate = ajv().compile(marketplaceSchema);
    const doc = readJson('.claude-plugin/marketplace.json');
    assert.equal(validate(doc), true, errorsOf(validate));
    assert.equal(doc.name, 'uefn-mcp');
    assert.equal(doc.owner.name, 'uefn-mcp');
    assert.deepEqual(doc.plugins.map((p) => p.name), ['uefnmcp', 'uefn-mcp']);
    assert.deepEqual(doc.plugins.map((p) => p.source), ['./plugins/uefnmcp', './plugins/uefn-mcp']);
    for (const entry of doc.plugins) {
      assert.equal(entry.policy.installation, 'AVAILABLE');
      assert.equal(entry.policy.authentication, 'ON_INSTALL');
    }
  });

  it('both plugin.json files match the Claude Code plugin manifest schema', () => {
    const validate = ajv().compile(pluginSchema);
    for (const rel of [
      'plugins/uefnmcp/.claude-plugin/plugin.json',
      'plugins/uefn-mcp/.claude-plugin/plugin.json',
    ]) {
      const doc = readJson(rel);
      assert.equal(validate(doc), true, `${rel}: ${errorsOf(validate)}`);
    }
  });

  it('hosted .mcp.json is the HTTP server entry Codex and Claude Code load under mcpServers', () => {
    const doc = readJson('plugins/uefnmcp/.mcp.json');
    assert.deepEqual(doc.mcpServers.uefnmcp, {
      type: 'http',
      url: 'https://uefnmcp.com/mcp',
    });
  });

  it('local stdio server path and HOSTED_MCP_URL come from userConfig defaults', () => {
    const manifest = readJson('plugins/uefn-mcp/.claude-plugin/plugin.json');
    assert.equal(manifest.userConfig.index_js.default, '%LOCALAPPDATA%\\uefn-mcp\\index.js');
    assert.equal(manifest.userConfig.hosted_mcp_url.default, 'https://uefnmcp.com/mcp');
    const mcp = readJson('plugins/uefn-mcp/.mcp.json');
    assert.equal(mcp.mcpServers['uefn-mcp'].command, 'node');
    assert.deepEqual(mcp.mcpServers['uefn-mcp'].args, ['${user_config.index_js}']);
    assert.equal(mcp.mcpServers['uefn-mcp'].env.HOSTED_MCP_URL, '${user_config.hosted_mcp_url}');
  });

  it('Codex display metadata points at skills and .mcp.json', () => {
    for (const rel of [
      'plugins/uefnmcp/.codex-plugin/plugin.json',
      'plugins/uefn-mcp/.codex-plugin/plugin.json',
    ]) {
      const doc = readJson(rel);
      assert.equal(typeof doc.interface.displayName, 'string');
      assert.ok(doc.interface.displayName.length > 0);
      assert.ok(doc.interface.displayName.length <= 80);
      assert.equal(typeof doc.interface.shortDescription, 'string');
      assert.ok(doc.interface.shortDescription.length > 0);
      assert.equal(doc.mcpServers, './.mcp.json');
    }
    const hosted = readJson('plugins/uefnmcp/.codex-plugin/plugin.json');
    assert.equal(hosted.skills, './skills/');
    assert.equal(existsSync(join(ROOT, 'plugins', 'uefn-mcp', 'skills')), false);
  });

  it('the native Codex marketplace offers the hosted plugin', () => {
    const catalogPath = '.agents/plugins/marketplace.json';
    assert.ok(existsSync(join(ROOT, catalogPath)), 'Codex marketplace is missing');
    const catalog = readJson(catalogPath);
    assert.equal(catalog.name, 'uefn-mcp');
    assert.deepEqual(catalog.plugins, [{
      name: 'uefnmcp',
      source: { source: 'local', path: './plugins/uefnmcp' },
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
      category: 'Knowledge',
    }]);
    assert.equal(readJson('plugins/uefnmcp/.codex-plugin/plugin.json').name, catalog.plugins[0].name);
  });

  it('Google packages point only to the existing hosted MCP endpoint', () => {
    const google = 'plugins/uefnmcp-google';
    assert.ok(existsSync(join(ROOT, google, 'plugin.json')), 'Antigravity manifest is missing');
    const antigravity = readJson(`${google}/plugin.json`);
    const gemini = readJson(`${google}/gemini-extension.json`);
    const claude = readJson('plugins/uefnmcp/.mcp.json');
    const url = claude.mcpServers.uefnmcp.url;
    assert.equal(antigravity.name, 'uefnmcp');
    assert.equal(gemini.name, antigravity.name);
    assert.deepEqual(readJson(`${google}/mcp_config.json`), {
      mcpServers: { hosted: { serverUrl: url } },
    });
    assert.deepEqual(gemini.mcpServers, { uefnmcp: { httpUrl: url } });
  });

  it('local plugin README says install.ps1 must run first and replaces the hosted plugin', () => {
    const readme = readFileSync(join(ROOT, 'plugins', 'uefn-mcp', 'README.md'), 'utf8');
    assert.match(readme, /install\.ps1/);
    assert.match(readme, /%LOCALAPPDATA%\\uefn-mcp\\index\.js/);
    assert.match(readme, /https:\/\/uefnmcp\.com\/mcp/);
    assert.match(readme, /replaces the hosted/i);
    assert.match(readme, /forwards hosted tools/);
    assert.match(readme, /CONNECT\.md/);
    assert.match(readme, /second remote server/);
  });
});

describe('copied plugin skills stay generic', () => {
  it('copies the generic skill set and strips island, creator, and account names', () => {
    const found = walkFiles(PLUGIN_SKILLS)
      .map((abs) => relative(PLUGIN_SKILLS, abs).replace(/\\/g, '/'))
      .sort();
    assert.deepEqual(found, [...COPIED_SKILLS].sort());
    for (const rel of COPIED_SKILLS) {
      const copy = readFileSync(join(PLUGIN_SKILLS, rel), 'utf8');
      for (const pattern of PLUGIN_NAME_PATTERNS) {
        assert.doesNotMatch(copy, pattern, `${rel} matches ${pattern}`);
      }
      if (!PATCHED_COPIES.has(rel)) {
        const source = readFileSync(join(ROOT, 'skills', rel), 'utf8');
        const expected = REBASED_DOCUMENT_LINKS.has(rel)
          ? source.replaceAll('../../docs/', '../../../../docs/')
          : source;
        assert.equal(copy, expected, `${rel} drifted from skills/${rel}`);
      }
    }
    const lore = readFileSync(join(PLUGIN_SKILLS, 'uefn-lore', 'SKILL.md'), 'utf8');
    assert.doesNotMatch(lore, /Biloxi/i);
    assert.doesNotMatch(lore, /verseisland/i);
    const update = readFileSync(join(PLUGIN_SKILLS, 'uefn-epic-update-troubleshooting', 'SKILL.md'), 'utf8');
    assert.doesNotMatch(update, /\.\.\/\.\.\/docs\//);
  });

  it('plugin manifests and the local README contain none of those names', () => {
    const files = [
      ...walkFiles(join(ROOT, 'plugins')),
      join(ROOT, '.claude-plugin', 'marketplace.json'),
      join(ROOT, '.agents', 'plugins', 'marketplace.json'),
    ];
    for (const abs of files) {
      const text = readFileSync(abs, 'utf8');
      const rel = relative(ROOT, abs);
      for (const pattern of PLUGIN_NAME_PATTERNS) {
        assert.doesNotMatch(text, pattern, `${rel} matches ${pattern}`);
      }
    }
  });
});
