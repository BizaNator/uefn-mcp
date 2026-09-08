import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'path';
import {
  describeLogMeta,
  filterLines,
  getLogTail,
  PLAYTEST_LOG_SOURCES,
  CLOUD_SERVER_LOG_NOTE,
} from '../src/get-log-tail.js';
import { LOG_STALE_AFTER_MS } from '../src/config.js';

describe('get_log_tail helpers', () => {
  it('PLAYTEST_LOG_SOURCES is editor, client, server', () => {
    assert.deepEqual(PLAYTEST_LOG_SOURCES, ['editor', 'client', 'server']);
  });

  it('describeLogMeta marks missing files stale', () => {
    const d = describeLogMeta(null, 1_000_000);
    assert.equal(d.exists, false);
    assert.equal(d.stale, true);
    assert.equal(d.path, null);
  });

  it('describeLogMeta flags a days-old FortniteGame.log as stale', () => {
    const now = Date.now();
    const d = describeLogMeta({ path: 'FortniteGame.log', name: 'FortniteGame.log', mtimeMs: now - 4 * 24 * 3600 * 1000 }, now);
    assert.equal(d.exists, true);
    assert.equal(d.stale, true);
    assert.ok(d.ageSeconds > 3 * 24 * 3600);
  });

  it('describeLogMeta treats a just-written editor log as fresh', () => {
    const now = Date.now();
    const d = describeLogMeta({ path: 'UnrealEditorFortnite.log', name: 'UnrealEditorFortnite.log', mtimeMs: now - 5_000 }, now);
    assert.equal(d.stale, false);
    assert.equal(d.ageSeconds, 5);
    assert.ok(LOG_STALE_AFTER_MS > 5_000);
  });

  it('filterLines applies a case-insensitive regex', () => {
    const lines = ['UEFNValidation: Error: PHYS_Body', 'LogVerse: Display: hi', 'UEFNValidation: Warning: LOD'];
    const hits = filterLines(lines, 'uefnvalidation: error');
    assert.deepEqual(hits, ['UEFNValidation: Error: PHYS_Body']);
  });
});

describe('getLogTail', () => {
  it('reports missing server log with the cloud-DS note and does not invent a path', () => {
    const io = {
      readdirSync: () => [],
      statSync: () => { throw new Error('no'); },
      readFileSync: () => '',
    };
    const result = getLogTail({ sources: ['server'], io, now: Date.now(), lines: 10 });
    assert.equal(result.sources.length, 1);
    assert.equal(result.sources[0].exists, false);
    assert.equal(result.sources[0].path, null);
    assert.match(result.sources[0].note, /Epic cloud/);
    assert.match(CLOUD_SERVER_LOG_NOTE, /Epic cloud/);
  });

  it('tails the newest matching editor log and flags stale client', () => {
    const now = 1_700_000_000_000;
    const files = {
      [join('dir', 'UnrealEditorFortnite.log')]: {
        mtimeMs: now - 1_000,
        body: 'a\nUEFNValidation: Error: PHYS_Body\nLogVerse: Error: boom\n',
      },
      [join('dir', 'FortniteGame.log')]: {
        mtimeMs: now - 4 * 24 * 3600 * 1000,
        body: 'old client\n',
      },
    };
    const io = {
      readdirSync: (dir) => {
        if (String(dir).includes('UnrealEditorFortnite')) return ['UnrealEditorFortnite.log'];
        return ['FortniteGame.log'];
      },
      statSync: (p) => {
        const f = files[p] || Object.values(files).find((_, i) => p.endsWith(Object.keys(files)[i].split(/[/\\]/).pop()));
        // resolveNewestMeta joins src.dir + filename
        const hit = Object.entries(files).find(([k]) => p === k || p.endsWith(k.split(/[/\\]/).pop()));
        if (!hit) throw new Error(`stat ${p}`);
        return { mtimeMs: hit[1].mtimeMs };
      },
      readFileSync: (p) => {
        const hit = Object.entries(files).find(([k]) => p === k || p.endsWith(k.split(/[/\\]/).pop()));
        return hit[1].body;
      },
    };
    const result = getLogTail({ sources: ['editor', 'client'], io, now, lines: 20, pattern: 'UEFNValidation' });
    const editor = result.sources.find((s) => s.key === 'editor');
    const client = result.sources.find((s) => s.key === 'client');
    assert.equal(editor.exists, true);
    assert.equal(editor.stale, false);
    assert.deepEqual(editor.lines, ['UEFNValidation: Error: PHYS_Body']);
    assert.equal(client.exists, true);
    assert.equal(client.stale, true);
    assert.match(client.note, /STALE/);
  });
});
