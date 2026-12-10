import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'http';
import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createUeFnMcpServer } from '../src/server.js';
import {
  MAX_SHARE_BYTES,
  contentTypeForImagePath,
  deleteSharedScreenshot,
  formatShareToolResult,
  shareScreenshot,
} from '../src/share-screenshot.js';

const PNG = Buffer.from('png-bytes-marker');
const KEY = 'uefn_sk_test';

function tempFile(name, contents) {
  const dir = mkdtempSync(join(tmpdir(), 'share-shot-'));
  const file = join(dir, name);
  writeFileSync(file, contents);
  return file;
}

function withServer(handler) {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, 'http://127.0.0.1');
    requests.push({
      method: req.method,
      pathname: url.pathname,
      search: url.search,
      params: url.searchParams,
      headers: req.headers,
      body,
    });
    await handler(req, { url, body, requests }, res);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port;
      resolve({
        port,
        requests,
        close: () => new Promise((done) => server.close(done)),
      });
    });
  });
}

function json(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function okShare(res, extra = {}) {
  json(res, 200, {
    id: 'shr_ok',
    url: 'https://uefnmcp.com/s/shr_ok',
    width: 640,
    height: 360,
    bytes: 15,
    expires_at: '2026-11-08T00:00:00Z',
    base64: 'LEAKED_BASE64',
    ...extra,
  });
}

describe('share_screenshot', () => {
  it('uploads a png and returns the public link without image bytes', async () => {
    const file = tempFile('level.png', PNG);
    const srv = await withServer((_req, _ctx, res) => okShare(res));
    try {
      const result = await shareScreenshot(
        { source: 'path', path: file, title: 'Level view' },
        { url: `http://127.0.0.1:${srv.port}/mcp`, key: KEY },
      );
      assert.equal(srv.requests.length, 1);
      const req = srv.requests[0];
      assert.equal(req.method, 'POST');
      assert.equal(req.pathname, '/mcp-api/shares');
      assert.equal(req.params.get('title'), 'Level view');
      assert.equal(req.params.get('source'), 'path');
      assert.ok(req.search.indexOf('title=') < req.search.indexOf('source='));
      assert.equal(req.headers.authorization, `Bearer ${KEY}`);
      assert.equal(req.headers['content-type'], 'image/png');
      assert.equal(req.headers.accept, 'application/json');
      assert.deepEqual(req.body, PNG);
      assert.equal(result.ok, true);
      assert.deepEqual(
        {
          url: result.url,
          id: result.id,
          expires_at: result.expires_at,
          width: result.width,
          height: result.height,
          local_path: result.local_path,
        },
        {
          url: 'https://uefnmcp.com/s/shr_ok',
          id: 'shr_ok',
          expires_at: '2026-11-08T00:00:00Z',
          width: 640,
          height: 360,
          local_path: file,
        },
      );
      assert.equal('base64' in result, false);
      assert.equal('bytes' in result, false);
      const formatted = formatShareToolResult(result);
      const text = formatted.content.map((c) => c.text).join('\n');
      assert.match(text, /^Public link \(anyone with this link can view it; it expires\): https:\/\/uefnmcp.com\/s\/shr_ok\n/);
      assert.deepEqual(JSON.parse(text.split('\n')[1]), {
        url: 'https://uefnmcp.com/s/shr_ok',
        id: 'shr_ok',
        expires_at: '2026-11-08T00:00:00Z',
        width: 640,
        height: 360,
        local_path: file,
      });
      assert.equal(formatted.isError, undefined);
      assert.doesNotMatch(text, /LEAKED_BASE64|base64|uefn_sk_test|png-bytes-marker/);
    } finally {
      await srv.close();
    }
  });

  it('uploads a viewport capture with the OAuth access token', async () => {
    const raw = Buffer.from('viewport-png');
    let oauthCalls = 0;
    const srv = await withServer((_req, _ctx, res) => okShare(res, { width: 800, height: 600 }));
    try {
      const result = await shareScreenshot(
        { source: 'viewport', width: 800, height: 600, title: 'Viewport' },
        {
          url: `http://127.0.0.1:${srv.port}/mcp`,
          key: '',
          oauth: {
            resolveAccessToken: async () => {
              oauthCalls += 1;
              return { ok: true, accessToken: 'oauth-access-token', source: 'oauth' };
            },
          },
          takeScreenshot: async ({ width, height }) => ({
            path: join(tmpdir(), 'missing-shot.png'),
            width,
            height,
            bytes: raw.length,
            base64: raw.toString('base64'),
          }),
        },
      );
      assert.equal(oauthCalls, 1);
      assert.equal(srv.requests.length, 1);
      const req = srv.requests[0];
      assert.equal(req.params.get('source'), 'viewport');
      assert.equal(req.headers.authorization, 'Bearer oauth-access-token');
      assert.equal(req.headers['content-type'], 'image/png');
      assert.deepEqual(req.body, raw);
      assert.equal(result.ok, true);
      assert.equal(result.width, 800);
      assert.equal(result.height, 600);
      assert.equal('base64' in result, false);
      const text = formatShareToolResult(result).content[0].text;
      assert.doesNotMatch(text, /base64|oauth-access-token|viewport-png/);
    } finally {
      await srv.close();
    }
  });

  it('sends image/jpeg for .jpg and image/webp for .webp', async () => {
    assert.equal(contentTypeForImagePath('shot.JPEG'), 'image/jpeg');
    assert.equal(contentTypeForImagePath('shot.PNG'), 'image/png');
    const jpg = tempFile('level.jpg', Buffer.from('jpeg-bytes'));
    const webp = tempFile('level.webp', Buffer.from('webp-bytes'));
    const srv = await withServer((_req, _ctx, res) => okShare(res));
    try {
      const jpgResult = await shareScreenshot(
        { source: 'path', path: jpg },
        { url: `http://127.0.0.1:${srv.port}/mcp`, key: KEY },
      );
      const webpResult = await shareScreenshot(
        { source: 'path', path: webp },
        { url: `http://127.0.0.1:${srv.port}/mcp`, key: KEY },
      );
      assert.equal(jpgResult.ok, true);
      assert.equal(webpResult.ok, true);
      assert.equal(srv.requests[0].headers['content-type'], 'image/jpeg');
      assert.equal(srv.requests[1].headers['content-type'], 'image/webp');
      assert.equal(srv.requests[0].params.get('source'), 'path');
      assert.equal(srv.requests[0].params.get('title'), null);
    } finally {
      await srv.close();
    }
  });

  for (const [status, code, message] of [
    [401, 'unauthorized', 'sign in required'],
    [413, 'payload_too_large', 'image too large'],
    [415, 'unsupported_media_type', 'unsupported image type'],
    [429, 'rate_limited', 'too many shares'],
  ]) {
    it(`surfaces HTTP ${status} ${code}`, async () => {
      const file = tempFile('level.png', PNG);
      const srv = await withServer((_req, _ctx, res) => {
        json(res, status, { error: { code, message } });
      });
      try {
        const result = await shareScreenshot(
          { source: 'path', path: file },
          { url: `http://127.0.0.1:${srv.port}/mcp`, key: KEY },
        );
        assert.equal(result.ok, false);
        assert.equal(result.status, status);
        assert.deepEqual(result.error, { code, message });
        assert.equal('base64' in result, false);
        const formatted = formatShareToolResult(result);
        assert.equal(formatted.isError, true);
        assert.match(formatted.content[0].text, new RegExp(`${status}`));
        assert.match(formatted.content[0].text, new RegExp(code));
        assert.match(formatted.content[0].text, new RegExp(message));
      } finally {
        await srv.close();
      }
    });
  }

  it('rejects a missing path before any upload', async () => {
    const srv = await withServer(() => {
      throw new Error('should not upload');
    });
    try {
      const missing = join(tmpdir(), 'does-not-exist-share.png');
      const result = await shareScreenshot(
        { source: 'path', path: missing },
        { url: `http://127.0.0.1:${srv.port}/mcp`, key: KEY },
      );
      assert.equal(result.ok, false);
      assert.equal(result.error.code, 'bad_path');
      assert.match(result.error.message, /not found/);
      assert.equal(srv.requests.length, 0);
      const omitted = await shareScreenshot(
        { source: 'path' },
        { url: `http://127.0.0.1:${srv.port}/mcp`, key: KEY },
      );
      assert.equal(omitted.error.code, 'bad_path');
      assert.equal(srv.requests.length, 0);
    } finally {
      await srv.close();
    }
  });

  it('rejects the wrong extension before any upload', async () => {
    const file = tempFile('notes.gif', Buffer.from('GIF89a'));
    const srv = await withServer(() => {
      throw new Error('should not upload');
    });
    try {
      const result = await shareScreenshot(
        { source: 'path', path: file },
        { url: `http://127.0.0.1:${srv.port}/mcp`, key: KEY },
      );
      assert.equal(result.ok, false);
      assert.equal(result.error.code, 'bad_extension');
      assert.match(result.error.message, /\.png/);
      assert.equal(srv.requests.length, 0);
      assert.equal(contentTypeForImagePath(file), null);
    } finally {
      await srv.close();
    }
  });

  it('rejects an image over 10 MB before any upload', async () => {
    const file = tempFile('huge.png', Buffer.alloc(MAX_SHARE_BYTES + 1, 1));
    const srv = await withServer(() => {
      throw new Error('should not upload');
    });
    try {
      const result = await shareScreenshot(
        { source: 'path', path: file },
        { url: `http://127.0.0.1:${srv.port}/mcp`, key: KEY },
      );
      assert.equal(result.ok, false);
      assert.equal(result.error.code, 'too_large');
      assert.equal(srv.requests.length, 0);
    } finally {
      await srv.close();
    }
  });

  it('does not reference object-store credentials', () => {
    const src = readFileSync(new URL('../src/share-screenshot.js', import.meta.url), 'utf8');
    assert.doesNotMatch(src, /process\.env\.(R2|CLOUDFLARE|AWS_|CF_)/);
    assert.doesNotMatch(src, /R2_ACCESS_KEY|CLOUDFLARE_API_TOKEN|AWS_SECRET_ACCESS_KEY/);
  });
});

describe('delete_shared_screenshot', () => {
  it('DELETEs /mcp-api/shares/:id', async () => {
    const srv = await withServer((_req, ctx, res) => {
      assert.equal(ctx.url.pathname, '/mcp-api/shares/shr_ok');
      res.writeHead(204);
      res.end();
    });
    try {
      const result = await deleteSharedScreenshot('shr_ok', {
        url: `http://127.0.0.1:${srv.port}/mcp`,
        key: KEY,
      });
      assert.equal(result.ok, true);
      assert.equal(result.id, 'shr_ok');
      assert.equal(srv.requests.length, 1);
      assert.equal(srv.requests[0].method, 'DELETE');
      assert.equal(srv.requests[0].headers.authorization, `Bearer ${KEY}`);
      assert.equal(srv.requests[0].body.length, 0);
    } finally {
      await srv.close();
    }
  });

  it('surfaces HTTP 401 from delete', async () => {
    const srv = await withServer((_req, _ctx, res) => {
      json(res, 401, { error: { code: 'unauthorized', message: 'sign in required' } });
    });
    try {
      const result = await deleteSharedScreenshot('shr_ok', {
        url: `http://127.0.0.1:${srv.port}/mcp`,
        key: KEY,
      });
      assert.equal(result.ok, false);
      assert.equal(result.status, 401);
      assert.equal(result.error.code, 'unauthorized');
    } finally {
      await srv.close();
    }
  });

  it('rejects a path-like id before any request', async () => {
    const srv = await withServer(() => {
      throw new Error('should not call');
    });
    try {
      const result = await deleteSharedScreenshot('../shr_ok', {
        url: `http://127.0.0.1:${srv.port}/mcp`,
        key: KEY,
      });
      assert.equal(result.ok, false);
      assert.equal(result.error.code, 'bad_id');
      assert.equal(srv.requests.length, 0);
    } finally {
      await srv.close();
    }
  });
});

describe('share tool registration', () => {
  it('lists share_screenshot and delete_shared_screenshot with the public-link annotations', async () => {
    const server = createUeFnMcpServer({ toolsets: 'all' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'share-shot-test', version: '0' }, { capabilities: {} });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const { tools } = await client.listTools();
      const share = tools.find((t) => t.name === 'share_screenshot');
      const del = tools.find((t) => t.name === 'delete_shared_screenshot');
      assert.ok(share, 'share_screenshot missing');
      assert.ok(del, 'delete_shared_screenshot missing');
      assert.match(share.description, /public to anyone who has it/);
      assert.match(share.description, /expires/);
      assert.deepEqual(share.annotations, {
        readOnlyHint: false,
        destructiveHint: false,
        openWorldHint: true,
      });
      assert.equal(del.annotations.readOnlyHint, false);
      assert.equal(del.annotations.destructiveHint, true);
      assert.equal(del.annotations.openWorldHint, true);
      assert.equal(share.inputSchema.properties.source.enum.includes('viewport'), true);
      assert.equal(share.inputSchema.properties.source.enum.includes('path'), true);
    } finally {
      await client.close();
    }
  });
});

describe('screenshot metadata and galleries', () => {
  it('sends description, tags, gallery, project and studio fields as query params', async () => {
    const { sharesCollectionUrl } = await import('../src/share-screenshot.js');
    const url = new URL(sharesCollectionUrl('https://uefnmcp.com/mcp', {
      title: 'Dock', source: 'path', description: 'North dock', tags: 'lighting, dock', gallery: 'Harbor',
      project_id: 'harbor-island', studio_gallery: 'Docks', org_id: 'org_1',
    }));
    assert.equal(url.pathname, '/mcp-api/shares');
    assert.deepEqual(url.searchParams.getAll('tag'), ['lighting', 'dock']);
    assert.equal(url.searchParams.get('description'), 'North dock');
    assert.equal(url.searchParams.get('gallery'), 'Harbor');
    assert.equal(url.searchParams.get('project_id'), 'harbor-island');
    assert.equal(url.searchParams.get('studio_gallery'), 'Docks');
  });

  it('PATCHes metadata, lists /mine, and POSTs gallery actions with the bearer', async () => {
    const { updateSharedScreenshot, listSharedScreenshots, manageScreenshotGalleries } = await import('../src/share-screenshot.js');
    const seen = [];
    const fetchImpl = async (url, init) => {
      seen.push({ url: String(url), method: init.method, body: init.body ? JSON.parse(init.body) : null, auth: init.headers.Authorization });
      return new Response(JSON.stringify({ ok: 1 }), { status: 200 });
    };
    const opts = { url: 'https://uefnmcp.com/mcp', key: KEY, fetchImpl };
    assert.equal((await updateSharedScreenshot({ id: 'ABC', tags: ['ui'], gallery: 'Lobby' }, opts)).ok, true);
    assert.equal((await listSharedScreenshots({ tag: 'ui' }, opts)).ok, true);
    assert.equal((await manageScreenshotGalleries({ action: 'add', scope: 'studio', project_id: 'harbor-island', name: 'Docks', ids: ['ABC'] }, opts)).ok, true);
    assert.equal((await manageScreenshotGalleries({ action: 'explode' }, opts)).ok, false);
    assert.equal(seen[0].method, 'PATCH');
    assert.match(seen[0].url, /\/mcp-api\/shares\/ABC$/);
    assert.deepEqual(seen[0].body, { gallery: 'Lobby', tags: ['ui'] });
    assert.match(seen[1].url, /\/mcp-api\/shares\/mine\?tag=ui$/);
    assert.equal(seen[2].method, 'POST');
    assert.match(seen[2].url, /\/mcp-api\/shares\/galleries$/);
    assert.equal(seen[2].body.scope, 'studio');
    assert.ok(seen.every((r) => r.auth === `Bearer ${KEY}`));
  });
});
