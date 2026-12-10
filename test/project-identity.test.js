import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { resolve, sep } from 'path';
import {
  detectProjectIdentity,
  isBogusProjectLabel,
  noteEditorProjectInfo,
  parseProjectFile,
  projectHeaderValue,
  resetProjectIdentity,
  currentProjectIdentity,
} from '../src/project-identity.js';

function fakeFs(files) {
  const entries = Object.fromEntries(Object.entries(files).map(([path, text]) => [resolve(path), text]));
  return {
    existsSync: (p) => Object.keys(entries).some((f) => f === p || f.startsWith(p + sep)),
    statSync: (p) => ({ isDirectory: () => !(p in entries) }),
    readdirSync: (p) => Object.keys(entries).filter((f) => f.startsWith(p + sep)).map((f) => f.slice(p.length + 1)),
    readFileSync: (p) => entries[p],
  };
}

const GUID = '0123456789abcdef0123456789abcdef';

describe('project identity', () => {
  beforeEach(() => resetProjectIdentity());

  it('never treats client or agent labels as project names', () => {
    for (const l of ['uefn-mcp', 'Grok', 'uefn-mcp-smoke', 'cursor', 'default']) assert.equal(isBogusProjectLabel(l), true, l);
    assert.equal(isBogusProjectLabel('Coastal Race'), false);
  });

  it('reads guid, title and island code from a .uefnproject (nested, any key case)', () => {
    const c = parseProjectFile(JSON.stringify({ Title: 'Coastal Race', Meta: { ProjectGuid: '01234567-89AB-CDEF-0123-456789ABCDEF', IslandCode: '1234-5678-9012' } }), '/i/Coastal/Coastal.uefnproject');
    assert.deepEqual(c, { source: 'uefnproject', uefn_project_id: GUID, name: 'Coastal Race', island_code: '1234-5678-9012' });
  });

  it('falls back to the file name when the file is not JSON', () => {
    assert.deepEqual(parseProjectFile('not json', '/i/Harbor/Harbor.uefnproject'), { source: 'folder', name: 'Harbor' });
  });

  it('detects from UEFN_PROJECT_PATH; user env overrides win; no paths on the wire', () => {
    const io = fakeFs({ '/i/Coastal/Coastal.uefnproject': JSON.stringify({ ProjectId: GUID }) });
    const env = { UEFN_PROJECT_PATH: '/i/Coastal', UEFN_ISLAND_CODE: '1111 2222 3333', UEFN_PROJECT_DISPLAY_NAME: 'Coastal Race (Live)' };
    const c = detectProjectIdentity({ env, io, editor: null });
    assert.equal(c.uefn_project_id, GUID);
    assert.equal(c.island_code, '1111-2222-3333');
    assert.equal(c.name, 'Coastal Race (Live)');
    assert.equal(c.source, 'creator_portal');
    const wire = JSON.parse(decodeURIComponent(projectHeaderValue(c)));
    assert.equal(wire.detected_from, undefined);
    assert.ok(!JSON.stringify(wire).includes('/i/'));
  });

  it('uses the live editor project dir when no env path is set, and ignores bogus editor names', () => {
    const io = fakeFs({ '/x/Harbor/Harbor.uefnproject': '{}' });
    assert.equal(detectProjectIdentity({ env: {}, io, editor: { project_dir: '/x/Harbor', project_name: 'Harbor' } }).name, 'Harbor');
    assert.equal(detectProjectIdentity({ env: {}, io: fakeFs({}), editor: { project_dir: '', project_name: 'uefn-mcp' } }), null);
  });

  it('sends nothing when nothing is detected', () => {
    assert.equal(detectProjectIdentity({ env: {}, io: fakeFs({}), editor: null }), null);
    assert.equal(projectHeaderValue(null), '');
  });

  it('editor project change clears the cache', () => {
    noteEditorProjectInfo({ project_dir: '', project_name: 'Alpha' });
    const a = currentProjectIdentity();
    noteEditorProjectInfo({ project_dir: '', project_name: 'Bravo' });
    const b = currentProjectIdentity();
    if (!process.env.UEFN_PROJECT_PATH) {
      assert.equal(a?.name, 'Alpha');
      assert.equal(b?.name, 'Bravo');
    }
  });
});
