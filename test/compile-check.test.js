import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'path';
import {
  COMPILE_CHECK_KINDS,
  COMPILE_CHECK_TIMEOUT_MS,
  HOSTED_COMPILE_CHECK_TOOL,
  MAX_COMPILE_CHECK_PATHS,
  buildCompileCheckArgs,
  compileCheckName,
  displayCompileCheckName,
  projectRootFrom,
  runCompileCheck,
  summarizeCompileCheck,
} from '../src/compile-check.js';

function hostedEnvelope(payload, ok = true) {
  return {
    ok,
    remote: true,
    tool: 'compile_check',
    result: { content: [{ type: 'text', text: JSON.stringify(payload) }] },
  };
}

describe('projectRootFrom', () => {
  it('accepts a folder or a .uefnproject path', () => {
    assert.equal(projectRootFrom('C:\\VerseIsland\\projects\\VIC'), 'C:\\VerseIsland\\projects\\VIC');
    assert.equal(projectRootFrom('C:\\VerseIsland\\projects\\VIC\\VIC.uefnproject'), 'C:\\VerseIsland\\projects\\VIC');
    assert.equal(projectRootFrom(''), '');
    assert.equal(projectRootFrom(undefined), '');
  });
});

describe('buildCompileCheckArgs', () => {
  it('sends a single source as-is', async () => {
    const args = await buildCompileCheckArgs({ source: 'x := 1\n' });
    assert.deepEqual(args, { source: 'x := 1\n' });
  });

  it('reads paths[] relative to the project root and keeps forward-slash paths', async () => {
    const root = resolve('C:/island');
    const seen = [];
    const args = await buildCompileCheckArgs(
      { paths: ['Content/Verse/door.verse', join(root, 'Content', 'Verse', 'util.verse')], kind: 'MODULE', timeout: 60.9 },
      {
        projectRoot: root,
        readFileImpl: async (abs) => {
          seen.push(abs);
          return `// ${abs}\n`;
        },
      },
    );
    assert.equal(seen.length, 2);
    assert.deepEqual(args.files.map((f) => f.path), ['Content/Verse/door.verse', 'Content/Verse/util.verse']);
    assert.match(args.files[0].source, /door\.verse/);
    assert.equal(args.kind, 'module');
    assert.equal(args.timeout, 60);
    assert.equal(args.source, undefined);
  });

  it('falls back to the basename for a file outside the project root', async () => {
    const args = await buildCompileCheckArgs(
      { paths: [resolve('C:/elsewhere/thing.verse')] },
      { projectRoot: resolve('C:/island'), readFileImpl: async () => 'a' },
    );
    assert.deepEqual(args.files.map((f) => f.path), ['thing.verse']);
  });

  it('rejects non-verse paths, empty input, bad kinds, and too many files', async () => {
    await assert.rejects(buildCompileCheckArgs({ paths: ['notes.md'] }, { readFileImpl: async () => 'a' }), /not a \.verse file/);
    await assert.rejects(buildCompileCheckArgs({}), /needs source/);
    await assert.rejects(buildCompileCheckArgs({ source: 'a', kind: 'full-build' }), /not one of/);
    await assert.rejects(buildCompileCheckArgs({ files: [{ path: 'a.verse', source: '' }] }), /has no source/);
    const many = Array.from({ length: MAX_COMPILE_CHECK_PATHS + 1 }, (_, i) => `f${i}.verse`);
    await assert.rejects(buildCompileCheckArgs({ paths: many }, { readFileImpl: async () => 'a' }), /limit is/);
    assert.ok(!COMPILE_CHECK_KINDS.includes('full-build'));
  });
});

describe('summarizeCompileCheck', () => {
  it('unwraps a failing verdict as ok:true passed:false with the errors', () => {
    const out = summarizeCompileCheck(hostedEnvelope({
      tool: 'compile_check',
      tier: 'free',
      result: {
        job_id: 'j1',
        passed: false,
        numErrors: 1,
        numWarnings: 0,
        errors: [{ code: '3506', file: 'snippet.verse', line: 4, col: 9, message: 'Unknown identifier' }],
        message: '1 error',
        files: ['snippet.verse'],
        kind: 'snippet',
        elapsed_ms: 11700,
        guidance: 'fix it',
      },
      usage: { remaining: 59, limit: 60 },
    }));
    assert.equal(out.ok, true);
    assert.equal(out.passed, false);
    assert.equal(out.numErrors, 1);
    assert.equal(out.errors[0].code, '3506');
    assert.equal(out.source, 'verse-lsp');
    assert.equal(out.frontEndOnly, true);
    assert.deepEqual(out.usage, { remaining: 59, limit: 60 });
    assert.equal(out.tier, 'free');
  });

  it('unwraps a clean verdict', () => {
    const out = summarizeCompileCheck(hostedEnvelope({ tool: 'compile_check', tier: 'pro', result: { passed: true, numErrors: 0, errors: [] } }));
    assert.equal(out.ok, true);
    assert.equal(out.passed, true);
    assert.equal(out.numErrors, 0);
  });

  it('surfaces a hosted error payload (quota, tier, infra) as ok:false', () => {
    const out = summarizeCompileCheck(hostedEnvelope({ error: { code: 'rate_limited', message: 'Daily limit reached.' } }));
    assert.equal(out.ok, false);
    assert.equal(out.code, 'rate_limited');
    assert.match(out.error, /Daily limit/);
  });

  it('surfaces the MCP isError content, e.g. a rejected timeout', () => {
    const out = summarizeCompileCheck({
      ok: false,
      remote: true,
      error: 'hosted MCP tool returned isError',
      result: { content: [{ type: 'text', text: 'Invalid arguments for tool compile_check: timeout: Too small' }] },
    });
    assert.equal(out.ok, false);
    assert.match(out.error, /isError: Invalid arguments .*timeout/);
  });

  it('does not repeat a hosted error the client already unpacked', () => {
    const text = JSON.stringify({ error: { code: 'tool_error', message: '8004: Internal server error' } });
    const out = summarizeCompileCheck({
      ok: false,
      remote: true,
      error: '8004: Internal server error',
      code: 'tool_error',
      hint: 'This looks like a transient hosted server error (5xx). Retry this call once.',
      result: { content: [{ type: 'text', text }], structuredContent: {} },
    });
    assert.equal(out.ok, false);
    assert.equal(out.error, '8004: Internal server error');
    assert.equal(out.code, 'tool_error');
    assert.match(out.hint, /once/);
  });

  it('passes through a transport or sign-in failure', () => {
    const out = summarizeCompileCheck({ ok: false, remote: true, error: 'sign in first', hint: 'open browser' });
    assert.equal(out.ok, false);
    assert.equal(out.error, 'sign in first');
    assert.equal(out.hint, 'open browser');
    assert.equal(summarizeCompileCheck(null).ok, false);
    assert.match(summarizeCompileCheck({ ok: true, result: { content: [{ type: 'text', text: 'not json' }] } }).error, /no JSON verdict/);
  });
});

describe('runCompileCheck', () => {
  it('calls the hosted compile_check with the built args and a long timeout', async () => {
    const calls = [];
    const out = await runCompileCheck(
      { source: 'bad := \n' },
      {
        callHosted: async (tool, args, opts) => {
          calls.push({ tool, args, opts });
          return hostedEnvelope({ tool, tier: 'free', result: { passed: false, numErrors: 2, errors: [{}, {}] } });
        },
      },
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].tool, HOSTED_COMPILE_CHECK_TOOL);
    assert.deepEqual(calls[0].args, { source: 'bad := \n' });
    assert.equal(calls[0].opts.timeoutMs, COMPILE_CHECK_TIMEOUT_MS);
    assert.equal(out.ok, true);
    assert.equal(out.passed, false);
    assert.equal(out.numErrors, 2);
    assert.deepEqual(out.sent, { files: ['snippet.verse'], kind: 'snippet' });
  });
});

describe('compile_check file name for inline source', () => {
  it('forwards name with a one-file source and reports that file in sent', async () => {
    const calls = [];
    const out = await runCompileCheck(
      { source: 'bad := \n', name: 'door_device.verse' },
      {
        callHosted: async (tool, args) => {
          calls.push(args);
          return hostedEnvelope({ tool, result: { passed: false, numErrors: 1, errors: [{ file: 'door_device.verse', line: 2 }], files: ['door_device.verse'] } });
        },
      },
    );
    assert.deepEqual(calls, [{ source: 'bad := \n', name: 'door_device.verse' }]);
    assert.deepEqual(out.sent, { files: ['door_device.verse'], kind: 'snippet' });
    assert.equal(out.errors[0].file, 'door_device.verse');
  });

  it('accepts filename and file as aliases for name', async () => {
    assert.deepEqual(await buildCompileCheckArgs({ source: 'x := 1\n', filename: 'util.verse' }), { source: 'x := 1\n', name: 'util.verse' });
    assert.deepEqual(await buildCompileCheckArgs({ source: 'x := 1\n', file: 'util' }), { source: 'x := 1\n', name: 'util' });
    assert.deepEqual(await buildCompileCheckArgs({ source: 'x := 1\n', name: 'a.verse', filename: 'b.verse' }), { source: 'x := 1\n', name: 'a.verse' });
    assert.equal(compileCheckName({ name: '  ', filename: '', file: 'c.verse' }), 'c.verse');
    assert.equal(displayCompileCheckName('door_device'), 'door_device.verse');
    const out = await runCompileCheck({ source: 'x', file: 'door_device' }, { callHosted: async () => hostedEnvelope({ result: { passed: true } }) });
    assert.deepEqual(out.sent.files, ['door_device.verse']);
  });

  it('falls back to snippet.verse when no name is given', async () => {
    const calls = [];
    const out = await runCompileCheck(
      { source: 'x := 1\n', name: '' },
      { callHosted: async (tool, args) => { calls.push(args); return hostedEnvelope({ result: { passed: true } }); } },
    );
    assert.deepEqual(calls, [{ source: 'x := 1\n' }]);
    assert.deepEqual(out.sent, { files: ['snippet.verse'], kind: 'snippet' });
  });

  it('leaves the files[] path unchanged and does not attach a name', async () => {
    const args = await buildCompileCheckArgs({
      files: [{ path: 'a.verse', source: 'a' }, { path: 'b.verse', source: 'b' }],
      name: 'ignored.verse',
    });
    assert.deepEqual(args, { files: [{ path: 'a.verse', source: 'a' }, { path: 'b.verse', source: 'b' }] });
    const out = await runCompileCheck(
      { files: [{ path: 'a.verse', source: 'a' }, { path: 'b.verse', source: 'b' }] },
      { callHosted: async () => hostedEnvelope({ result: { passed: true } }) },
    );
    assert.deepEqual(out.sent, { files: ['a.verse', 'b.verse'], kind: 'module' });
    const viaPaths = await buildCompileCheckArgs(
      { paths: ['Content/Verse/door.verse'], name: 'ignored.verse' },
      { projectRoot: resolve('C:/island'), readFileImpl: async () => 'd' },
    );
    assert.deepEqual(viaPaths, { files: [{ path: 'Content/Verse/door.verse', source: 'd' }] });
  });
});
