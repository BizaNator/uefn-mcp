import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerPlaytestClientTools } from '../src/playtest-tools.js';

function registeredTools() {
  const tools = new Map();
  registerPlaytestClientTools({ tool(name, description, schema, handler) {
    tools.set(name, { description, schema, handler });
  } });
  return tools;
}

test('playtest and its deprecated compatibility alias share the runner and schema', () => {
  const tools = registeredTools();
  const canonical = tools.get('playtest');
  const alias = tools.get('run_playtest');
  assert.ok(canonical, 'playtest is the public task name');
  assert.ok(alias, 'existing callers retain run_playtest');
  assert.equal(alias.handler, canonical.handler);
  assert.equal(alias.schema, canonical.schema);
  assert.match(alias.description, /deprecated compatibility alias for playtest/i);
  assert.deepEqual(canonical.schema.mode.unwrap().options, ['observe', 'control']);
  assert.equal(Object.hasOwn(canonical.schema, 'model'), false);
  for (const name of ['collect_logs', 'preflight', 'attachments', 'private_version_receipt']) {
    assert.ok(canonical.schema[name], `preserve ${name}`);
  }
});

test('public task descriptions do not present backend models as user choices', () => {
  for (const [name, tool] of registeredTools()) {
    assert.doesNotMatch(tool.description, /\b(?:Jev|TypeSafe|Sol)\b/i, name);
  }
});

test('review_scene advertises local concept references and optional HUD comparison', () => {
  const tool = registeredTools().get('review_scene');
  assert.match(tool.description, /concept_match/);
  assert.match(tool.description, /stdio/);
  assert.equal(tool.schema.reference_path.safeParse('concept.jpg').success, true);
  assert.equal(tool.schema.reference_path.safeParse('').success, false);
  assert.deepEqual(tool.schema.kind.unwrap().options, ['scene', 'hud']);
  assert.ok(tool.schema.reference_source);
});
