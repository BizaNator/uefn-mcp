// Regression test for SBAI-5884: on a game-thread RPC timeout, runEditorPython
// makes a best-effort screenshot attempt through an INDEPENDENT transport (not
// the blocked editor relay), only reports a saved path after observed capture
// success, reports a structured failure otherwise, and never lets capture
// delay the timeout return beyond a small bounded slack.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import net from 'net';
import { runEditorPython, captureIndependentScreenshot } from '../src/editor-python-client.js';

// The dialog check (editor-dialogs.js) has its own tests; stub it so these stay bounded.
const noDialogs = async () => ({ checked: true, editorRunning: true, dialogs: [] });

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

describe('captureIndependentScreenshot', () => {
  it('reports ok:true with a path only when the transport observes success', async () => {
    let calls = 0;
    const result = await captureIndependentScreenshot({
      timeoutMs: 200,
      transport: (targetPath) => { calls += 1; return Promise.resolve({ ok: true }); },
    });
    assert.strictEqual(calls, 1, 'expected the independent transport to be invoked exactly once');
    assert.strictEqual(result.attempted, true);
    assert.strictEqual(result.ok, true);
    assert.ok(result.path, 'expected a target path to be reported');
  });

  it('reports a structured failure without claiming success when the transport fails', async () => {
    const result = await captureIndependentScreenshot({
      timeoutMs: 200,
      transport: () => Promise.resolve({ ok: false, error: 'powershell exited 1' }),
    });
    assert.strictEqual(result.attempted, true);
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.error, 'powershell exited 1');
  });

  it('remains bounded even if the transport never settles', async () => {
    const start = Date.now();
    const result = await captureIndependentScreenshot({
      timeoutMs: 200,
      transport: () => new Promise(() => {}), // never resolves/rejects
    });
    const elapsed = Date.now() - start;
    assert.ok(elapsed < 1000, `capture took ${elapsed}ms — expected bounded by timeoutMs + slack`);
    assert.strictEqual(result.ok, false);
  });

  it('does not throw when the transport throws synchronously', async () => {
    const result = await captureIndependentScreenshot({
      timeoutMs: 200,
      transport: () => { throw new Error('boom'); },
    });
    assert.strictEqual(result.ok, false);
    assert.match(result.error, /boom/);
  });
});

describe('runEditorPython timeout screenshot capture', () => {
  it('attempts capture via the independent transport (not the blocked relay) and reports success truthfully', async () => {
    // Server that never responds — simulates a blocked/deadlocked game thread.
    const server = net.createServer();
    const port = await listen(server);

    let transportCalls = 0;
    const start = Date.now();
    try {
      await runEditorPython('RESULT = 1', {
        timeoutMs: 300,
        port,
        screenshotTimeoutMs: 200,
        dialogCheck: noDialogs,
        screenshotTransport: (targetPath) => {
          transportCalls += 1;
          return Promise.resolve({ ok: true });
        },
      });
      assert.fail('expected timeout error');
    } catch (err) {
      const elapsed = Date.now() - start;
      assert.strictEqual(transportCalls, 1, 'independent capture transport must be invoked exactly once on timeout');
      assert.ok(elapsed < 1000, `timeout took ${elapsed}ms — screenshot capture delayed the return`);
      assert.match(err.message, /Best-effort screenshot captured: /);
      assert.ok(
        !err.message.includes('secret') && !err.message.includes('password') && !err.message.includes('token'),
        `error message may expose secrets: ${err.message}`
      );
    } finally {
      server.close();
    }
  });

  it('reports capture failure truthfully instead of claiming a saved path', async () => {
    const server = net.createServer();
    const port = await listen(server);

    try {
      await runEditorPython('RESULT = 1', {
        timeoutMs: 300,
        port,
        screenshotTimeoutMs: 200,
        dialogCheck: noDialogs,
        screenshotTransport: () => Promise.resolve({ ok: false, error: 'no display available' }),
      });
      assert.fail('expected timeout error');
    } catch (err) {
      assert.match(err.message, /Best-effort screenshot attempt failed \(no display available\); no artifact saved/);
      assert.ok(!err.message.includes('captured:'), 'must not falsely claim the screenshot was captured');
    } finally {
      server.close();
    }
  });

  it('returns normally when the editor responds before timeout (screenshot path untouched)', async () => {
    const server = net.createServer((conn) => {
      conn.on('data', () => {
        conn.write(JSON.stringify({ ok: true, stdout: '', result: 42, error: null }) + '\n');
        conn.end();
      });
    });
    const port = await listen(server);

    let transportCalls = 0;
    const result = await runEditorPython('RESULT = 42', {
      timeoutMs: 5000,
      port,
      screenshotTransport: () => { transportCalls += 1; return Promise.resolve({ ok: true }); },
    });
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.result, 42);
    assert.strictEqual(transportCalls, 0, 'screenshot transport must not run on the non-timeout path');
    server.close();
  });
});
