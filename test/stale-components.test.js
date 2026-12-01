import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';

import {
  STALE_COMPONENTS_ADVICE,
  STALE_COMPONENTS_GUIDANCE,
  annotateStaleComponents,
  annotateStaleMcpResult,
  evidenceFromPushText,
  sceneGraphComponentClasses,
  staleComponentAdvisory,
} from '../src/stale-components.js';
import { annotateLeakedObjects } from '../src/verse-push-warning.js';

const BAG = `using { /Verse.org/SceneGraph }

bag := class(inventory_component):
    var Charges : int = 1
`;

const DEVICE = `using { /Fortnite.com/Devices }

marker_device := class(creative_device):
    OnBegin<override>()<suspends>:void = Print("ready")
`;

describe('Scene Graph component push advisory (FORT-1198903)', () => {
  it('reads a component class and ignores a device class and comments', () => {
    assert.deepEqual(sceneGraphComponentClasses(BAG).map((item) => item.name), ['bag']);
    assert.deepEqual(sceneGraphComponentClasses('plain := class(component):').map((item) => item.bases), [['component']]);
    assert.deepEqual(sceneGraphComponentClasses('labeled<public> := class<final>(component):').map((item) => item.name), ['labeled']);
    assert.deepEqual(sceneGraphComponentClasses(DEVICE), []);
    assert.deepEqual(sceneGraphComponentClasses('# bag := class(component):\n<# holder := class(mesh_component): #>'), []);
    assert.deepEqual(sceneGraphComponentClasses('"bag := class(component):"'), []);
  });

  it('sets a structured advisory when a changed file declares a component class, and keeps ok', () => {
    const payload = { ok: true, result: 'pushed' };
    const out = annotateStaleComponents(payload, {
      detectable: true,
      changedFiles: ['Content/Verse/bag.verse'],
      sources: { 'Content/Verse/bag.verse': BAG },
    });
    assert.equal(out.ok, true);
    assert.equal(out.stale_components_possible, true);
    assert.equal(out.ticket, 'FORT-1198903');
    assert.equal(out.advice, STALE_COMPONENTS_ADVICE);
    assert.match(out.advice, /close the Fortnite client/);
    assert.match(out.advice, /FindDescendantComponents/);
    assert.equal(out.stale_components.status, 'Unconfirmed');
    assert.deepEqual(out.stale_components.components, ['bag']);
    assert.deepEqual(out.stale_components.files, ['Content/Verse/bag.verse']);
    assert.equal(out.result, 'pushed');
    assert.doesNotMatch(JSON.stringify(out), /ask the user|wait for the user/i);
  });

  it('accepts a component symbol when the file text is not available', () => {
    const advisory = staleComponentAdvisory({
      changedSymbols: [{ name: 'bag', bases: ['component'], file: 'Content/Verse/bag.verse' }],
    });
    assert.equal(advisory.kind, 'structured');
    assert.deepEqual(advisory.components, ['bag']);
  });

  it('leaves a push alone when the changed files are not component classes', () => {
    const payload = { ok: true, result: 'pushed' };
    const out = annotateStaleComponents(payload, {
      detectable: true,
      changedFiles: ['Content/Verse/marker_device.verse'],
      sources: { 'Content/Verse/marker_device.verse': DEVICE },
    });
    assert.equal(out, payload);
    assert.equal(out.stale_components_possible, undefined);
    assert.equal(out.guidance, undefined);
  });

  it('puts the advisory on guidance when the changed files are not visible', () => {
    const out = annotateStaleComponents({ ok: true, result: 'pushed' }, { detectable: false });
    assert.equal(out.ok, true);
    assert.equal(out.stale_components_possible, undefined);
    assert.equal(out.guidance, STALE_COMPONENTS_GUIDANCE);
    assert.match(out.guidance, /FORT-1198903/);
    assert.match(out.guidance, /Not a failed push/);
  });

  it('keeps a leaked-objects success and adds the component advisory beside it', () => {
    const leaked = annotateLeakedObjects(
      { ok: true, result: 'pushed' },
      'Pushing Verse-only changes leaked objects',
    );
    const out = annotateStaleComponents(leaked, {
      detectable: true,
      changedFiles: ['Content/Verse/bag.verse'],
      sources: { 'Content/Verse/bag.verse': BAG },
    });
    assert.equal(out.ok, true);
    assert.equal(out.leaked_objects, true);
    assert.equal(out.ticket, 'FORT-1196365');
    assert.equal(out.stale_components_possible, true);
    assert.equal(out.stale_components.ticket, 'FORT-1198903');
    assert.match(out.advice, /FORT-1196365/);
    assert.match(out.advice, /FORT-1198903/);
  });

  it('reads a verse path named in the push window and skips digest paths', () => {
    const dir = mkdtempSync(join(tmpdir(), 'stale-comp-'));
    try {
      const rel = 'Content/Verse/bag.verse';
      writeFileSync(join(dir, 'bag.verse'), BAG);
      const text = [
        'Compiling Fortnite.digest.verse',
        `updated ${rel}`,
      ].join('\n');
      const evidence = evidenceFromPushText(text, {
        projectPath: dir,
        readFile: (file) => {
          if (file.endsWith(`${dir}/bag.verse`) || file.endsWith(rel)) return BAG;
          throw new Error('missing');
        },
      });
      assert.equal(evidence.detectable, true);
      assert.deepEqual(evidence.changedFiles, [rel]);
      const out = annotateStaleComponents({ ok: true }, evidence);
      assert.equal(out.ok, true);
      assert.equal(out.stale_components_possible, true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps a hotkey push successful and does not mark the MCP result as an error', () => {
    const mcp = {
      content: [{ type: 'text', text: JSON.stringify({ ok: true, action: 'push_verse_only' }) }],
    };
    const named = annotateStaleMcpResult(mcp, 'compiled Content/Verse/bag.verse', {
      readFile: (file) => (file.endsWith('bag.verse') ? BAG : ''),
    });
    const body = JSON.parse(named.content[0].text);
    assert.equal(body.ok, true);
    assert.equal(body.stale_components_possible, true);
    assert.equal(named.isError, undefined);

    const unseen = annotateStaleMcpResult(mcp, 'VerseBuild: SUCCESS');
    const guidance = JSON.parse(unseen.content[0].text);
    assert.equal(guidance.ok, true);
    assert.equal(guidance.stale_components_possible, undefined);
    assert.match(guidance.guidance, /FORT-1198903/);
    assert.equal(unseen.isError, undefined);
  });

  it('push_verse_changes wires the advisory and does not treat it as a failure', () => {
    const server = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
    assert.match(server, /annotateStaleComponents\(annotateLeakedObjects/);
    assert.match(server, /evidenceFromPushText/);
    assert.match(server, /stale_components_possible/);
    assert.match(server, /FORT-1198903/);
    assert.match(server, /Not a failed push/);
    const tool = server.slice(server.indexOf("'push_verse_changes'"), server.indexOf('// Tool: run_editor_python'));
    assert.match(tool, /ok stays true and the result sets stale_components_possible/);
    assert.doesNotMatch(tool, /isError:\s*true[\s\S]{0,80}stale_components/);
  });
});
