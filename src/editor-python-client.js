// Copyright BrainDead Guild.
//
// Run Python INSIDE the live UEFN editor via the localhost socket relay
// (uefn_pyrelay.py, armed in the editor's Python console). UEFN doesn't expose
// UE's Python Remote Execution, so we bridge through a loopback TCP server the
// relay runs inside the editor: send one JSON request, the relay executes it on
// the game thread (full `unreal` API) and returns one JSON line. Loopback-only,
// so no firewall rule and no file share — uefn-mcp connects locally on the host.

import net from 'net';

const HOST = process.env.UEFN_RELAY_HOST || '127.0.0.1';
const PORT = Number(process.env.UEFN_RELAY_PORT) || 8765;

/**
 * Send Python to the live editor and await its result.
 * Set `RESULT = <value>` in your code to return a value.
 * Resolves to { ok, stdout, result, error }.
 *
 * Options:
 *   - timeoutMs: How long to wait for the result (default 30s).
 *   - async: If true, returns immediately after the job is queued in the editor.
 *            The response will contain { ok: true, status: "queued", job_id: "..." }.
 */
export function runEditorPython(code, { timeoutMs = 30_000, host = HOST, port = PORT, async = false } = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(port, host);
    let buf = '';
    let done = false;
    const finish = (fn, arg) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch { /* ignore */ }
      fn(arg);
    };
    const timer = setTimeout(
      () => finish(reject, new Error(`Editor relay timed out after ${timeoutMs}ms — is it armed and UEFN open?`)),
      timeoutMs
    );
    sock.on('connect', () => {
      sock.write(JSON.stringify({ code, timeout: Math.ceil(timeoutMs / 1000), async }) + '\n', 'utf8');
    });
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl >= 0) {
        try { finish(resolve, JSON.parse(buf.slice(0, nl))); }
        catch (e) { finish(reject, e); }
      }
    });
    sock.on('error', (e) => finish(
      reject,
      new Error(`Cannot reach editor relay ${host}:${port} — is the relay armed (uefn_pyrelay.py) and UEFN open? (${e.code || e.message})`)
    ));
  });
}

/**
 * Check the status of an asynchronous job in the editor.
 */
export function getEditorJobStatus(jobId, { timeoutMs = 5_000, host = HOST, port = PORT } = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(port, host);
    let buf = '';
    let done = false;
    const finish = (fn, arg) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { sock.destroy(); } catch { /* ignore */ }
      fn(arg);
    };
    const timer = setTimeout(
      () => finish(reject, new Error(`Editor relay status check timed out after ${timeoutMs}ms`)),
      timeoutMs
    );
    sock.on('connect', () => {
      sock.write(JSON.stringify({ command: 'status', job_id: jobId }) + '\n', 'utf8');
    });
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl >= 0) {
        try { finish(resolve, JSON.parse(buf.slice(0, nl))); }
        catch (e) { finish(reject, e); }
      }
    });
    sock.on('error', (e) => finish(
      reject,
      new Error(`Cannot reach editor relay ${host}:${port} to check job status (${e.code || e.message})`)
    ));
  });
}
