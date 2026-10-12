import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'http';
import { mkdtempSync, writeFileSync, mkdirSync } from 'fs';
import { tmpdir } from 'os';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { spawn, spawnSync } from 'child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const py = process.platform === 'win32' ? 'python' : 'python3';

function listen(handler) {
  return new Promise((resolve) => {
    const server = createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port });
    });
  });
}

describe('client compile worker (VISL-85 / VISL-6)', () => {
  it('fail-closed when BROKER_SECRET is empty', () => {
    const r = spawnSync(py, [join(ROOT, 'client', 'compile_worker.py')], {
      encoding: 'utf8',
      env: { ...process.env, BROKER_URL: 'http://127.0.0.1:9', BROKER_SECRET: '', WORKER_ONCE: '1' },
    });
    assert.notEqual(r.status, 0);
    assert.match(`${r.stderr}${r.stdout}`, /BROKER_SECRET/);
  });

  it('polls GET /work outbound and POSTs /work/{id}/result', async () => {
    const seen = { get: 0, post: null };
    const { server, port } = await listen((req, res) => {
      if (req.url === '/work' && req.method === 'GET') {
        seen.get += 1;
        assert.equal(req.headers['x-broker-key'], 'k');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ job_id: 'job-1', verse_code: 'x := class {}', timeout: 5 }));
        return;
      }
      if (req.url === '/work/job-1/result' && req.method === 'POST') {
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
          seen.post = JSON.parse(body);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"ok":true}');
        });
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const gate = mkdtempSync(join(tmpdir(), 'gate-'));
    // spawn (not spawnSync): this process must keep serving HTTP while the worker runs.
    const r = await new Promise((resolve, reject) => {
      const child = spawn(py, [join(ROOT, 'client', 'compile_worker.py')], {
        env: {
          ...process.env,
          BROKER_URL: `http://127.0.0.1:${port}`,
          BROKER_SECRET: 'k',
          WORKER_ONCE: '1',
          GATE_DIR: gate,
          MCP_ROOT: join(tmpdir(), 'no-such-mcp-root'),
        },
      });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => { stdout += d; });
      child.stderr.on('data', (d) => { stderr += d; });
      child.on('error', reject);
      child.on('close', (status) => resolve({ status, stdout, stderr }));
    });
    server.close();
    assert.equal(r.status, 0, r.stderr);
    assert.equal(seen.get, 1);
    assert.ok(seen.post, 'expected a result POST');
    assert.ok(seen.post.error || seen.post.result);
  });

  it('upload_digests skips Internal and Published-Assets', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dig-'));
    mkdirSync(join(dir, 'FortniteGame', 'Fortnite'), { recursive: true });
    mkdirSync(join(dir, 'FortniteGame', 'FortniteInternal'), { recursive: true });
    mkdirSync(join(dir, 'X-Published-Assets'), { recursive: true });
    writeFileSync(join(dir, 'FortniteGame', 'Fortnite', 'Fortnite.digest.verse'), 'ok');
    writeFileSync(join(dir, 'FortniteGame', 'FortniteInternal', 'FortniteInternal.digest.verse'), 'no');
    writeFileSync(join(dir, 'X-Published-Assets', 'Assets.digest.verse'), 'blank');
    const r = spawnSync(py, ['-c', `
from pathlib import Path
from client.compile_worker import discover_upload_digests
files = discover_upload_digests(Path(${JSON.stringify(dir)}))
print(','.join(n for n,_ in files))
`], { encoding: 'utf8', cwd: ROOT });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(r.stdout.trim(), 'Fortnite');
  });
});
