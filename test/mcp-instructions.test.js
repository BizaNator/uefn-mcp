import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function read(rel) {
  return readFileSync(join(ROOT, rel), 'utf8');
}

describe('McpServer instructions + scene/setup gotchas (rescued from c723d5e)', () => {
  const serverJs = read('src/server.js');
  const sceneSkill = read('skills/uefn-scene-building/SKILL.md');
  const setupSkill = read('skills/uefn-mcp-setup/SKILL.md');

  it('createUeFnMcpServer passes an instructions field on McpServer', () => {
    assert.match(serverJs, /new McpServer\(/);
    assert.match(serverJs, /instructions:\s*`/);
    assert.doesNotMatch(serverJs, /THIS MCP HAS NO DIGEST/);
    assert.doesNotMatch(serverJs, /verse-cortex/);
  });

  it('instructions keep the load-bearing editor gotchas', () => {
    assert.match(serverJs, /Select Content to Save/);
    assert.match(serverJs, /\/Game\//);
    assert.match(serverJs, /\/<ProjectName>\//);
    assert.match(serverJs, /2\+ clean-compile cycles/);
    assert.match(serverJs, /spawn_actor_from_object/);
    assert.match(serverJs, /spawn_actor_from_class/);
    assert.match(serverJs, /RESEARCH \(search_digest \/ search_hosted_kb\)/);
    assert.match(serverJs, /WRITE \(edit \.verse under Content\/Verse/);
    assert.match(serverJs, /BUILD \(compile_project or/);
    assert.match(serverJs, /CHECK \(get_verse_errors \/ get_build_status/);
  });

  it('instructions describe current digest + hosted KB, not a second mcpServers entry', () => {
    assert.match(serverJs, /search_digest/);
    assert.match(serverJs, /search_hosted_kb/);
    assert.match(serverJs, /Do not add a second mcpServers entry/);
    assert.match(serverJs, /no local embeddings/);
  });

  it('scene-building skill prefers spawn_actor_from_object for bound VerseDevice_C', () => {
    assert.match(sceneSkill, /spawn_actor_from_object/);
    assert.match(sceneSkill, /DOES work/);
    assert.match(sceneSkill, /VerseDevice_C/);
    assert.match(sceneSkill, /PREFERRED relay method/);
    assert.match(sceneSkill, /shared FORTNITE EDITOR content/);
    assert.match(sceneSkill, /\/<ProjectName>\/\.\.\./);
    assert.doesNotMatch(
      sceneSkill,
      /not relay-spawnable \(`spawn_actor_from_class` rejects it; the generic/
    );
  });

  it('setup skill documents session-0 relaunch without silent ONSTART tasks', () => {
    assert.match(setupSkill, /## 6\. Editor closed/);
    assert.match(setupSkill, /session 0/);
    assert.match(setupSkill, /rubber-stamps/);
    assert.match(setupSkill, /-UseScheduledTask/);
    assert.match(setupSkill, /client\\relaunch_editor\.ps1/);
    assert.match(setupSkill, /one-shot/);
    assert.match(setupSkill, /Unregister-ScheduledTask/);
    assert.match(setupSkill, /\*\*not\*\* an ONSTART/);
    assert.match(setupSkill, /Epic-enforced authored \/ import root/);
    assert.match(setupSkill, /Verse-source convention/);
    assert.match(setupSkill, /launch_editor/);
    assert.doesNotMatch(setupSkill, /hydra\\relaunch_editor\.ps1/);
  });

  it('registers teleport_player_to_viewport and ensure_editor_keybinds as default tools', () => {
    assert.match(serverJs, /server\.tool\(\s*'teleport_player_to_viewport'/);
    assert.match(serverJs, /server\.tool\(\s*'ensure_editor_keybinds'/);
    assert.match(serverJs, /inside a mesh/);
    assert.match(serverJs, /teleport_player_to_viewport/);
    assert.match(read('src/session-control.js'), /ValkyrieTeleportPlayerViewport/);
    assert.match(read('src/session-control.js'), /ensureEditorKeybinds/);
    assert.match(read('client/init_unreal.py'), /ValkyrieTeleportPlayerViewport/);
    assert.match(read('scripts/smoke.js'), /'teleport_player_to_viewport'/);
    assert.match(read('scripts/smoke.js'), /'ensure_editor_keybinds'/);
  });

  it('place_verse_device is a registered CLIENT tool', () => {
    assert.match(serverJs, /server\.tool\(\s*'place_verse_device'/);
    assert.match(serverJs, /server\.tool\(\s*'list_verse_devices'/);
    assert.match(read('scripts/smoke.js'), /'place_verse_device'/);
    assert.match(read('scripts/smoke.js'), /'list_verse_devices'/);
    assert.match(read('src/place-verse-device.js'), /spawn_actor_from_object/);
    assert.match(sceneSkill, /place_verse_device/);
  });

  it('launch_editor is a registered CLIENT tool wrapping relaunch_editor.ps1', () => {
    assert.match(serverJs, /server\.tool\(\s*'launch_editor'/);
    assert.match(serverJs, /client\/relaunch_editor\.ps1/);
    assert.match(read('scripts/smoke.js'), /'launch_editor'/);
  });

  it('relaunch_editor applies Epic MCP Editor Preferences after kill', () => {
    const ps1 = read('client/relaunch_editor.ps1');
    assert.match(ps1, /epic-mcp-settings\.js/);
    assert.match(ps1, /EpicMcpUrl/);
    assert.match(ps1, /after kill, before start/);
    assert.match(ps1, /EditorPerProjectUserSettings\.ini/);
  });
});
