// SBAI-11375: the cu_* tools against a scripted bridge. The bridge script deployed
// in a project is only as new as the last setup run, while this code auto-updates,
// so every behaviour here is checked against BOTH the v1 (pyautogui) reply shape
// and the v2 one.

import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import net from 'net';

let server;
let requests = [];
let reply = () => ({ ok: true });
let cu;
let status;

before(async () => {
  server = net.createServer((sock) => {
    let buf = '';
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      const req = JSON.parse(buf.slice(0, nl));
      requests.push(req);
      sock.end(JSON.stringify(reply(req)) + '\n');
    });
    sock.on('error', () => {});
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  // cu-bridge-client reads the address at import time.
  process.env.CU_BRIDGE_HOST = '127.0.0.1';
  process.env.CU_BRIDGE_PORT = String(server.address().port);
  cu = await import('../src/computer-use.js');
  status = await import('../src/client-status.js');
});

after(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => { requests = []; reply = () => ({ ok: true }); });

const PNG = Buffer.from('fake').toString('base64');

describe('cu_screenshot', () => {
  it('downscales by default and tells the agent to send the shot id back', async () => {
    reply = () => ({ ok: true, width: 1568, height: 441, bytes: 4, base64: PNG, scale: 0.204167, origin: [0, 0], shot: 's7' });
    const out = await cu.cuScreenshot();
    assert.deepEqual(requests, [{ cmd: 'screenshot', max_edge: cu.DEFAULT_MAX_EDGE }]);
    assert.match(out.content[0].text, /shot=s7/);
    assert.match(out.content[0].text, /NOT desktop pixels/);
    assert.equal(out.content[1].type, 'image');
  });

  it('max_edge 0 asks for native pixels', async () => {
    reply = () => ({ ok: true, width: 1920, height: 1080, bytes: 4, base64: PNG, scale: 1, origin: [0, 0], shot: 's1' });
    const out = await cu.cuScreenshot({ maxEdge: 0 });
    assert.deepEqual(requests, [{ cmd: 'screenshot' }]);
    assert.match(out.content[0].text, /Image pixels are desktop pixels/);
  });

  it('a region is described as offset even at scale 1', async () => {
    reply = () => ({ ok: true, width: 470, height: 900, bytes: 4, base64: PNG, scale: 1, origin: [1450, 96], shot: 's2' });
    const out = await cu.cuScreenshot({ region: [1450, 96, 470, 900] });
    assert.deepEqual(requests[0].region, [1450, 96, 470, 900]);
    assert.match(out.content[0].text, /origin=\[1450,96\]/);
    assert.match(out.content[0].text, /pass shot:"s2"/);
  });

  it('a v1 bridge (no shot id) is called out, with a warning when the image is too big to trust', async () => {
    reply = () => ({ ok: true, width: 7680, height: 2160, bytes: 4, base64: PNG });
    const out = await cu.cuScreenshot();
    assert.match(out.content[0].text, /Legacy bridge/);
    assert.match(out.content[0].text, /re-run setup\.ps1/);
  });

  it('surfaces a bridge error instead of an empty image', async () => {
    reply = () => ({ ok: false, error: 'pyautogui/Pillow not available in this Python' });
    const out = await cu.cuScreenshot();
    assert.equal(out.isError, true);
    assert.match(out.content[0].text, /pyautogui/);
  });
});

describe('coordinates', () => {
  it('pass the shot id through, and omit it entirely when not given', async () => {
    await cu.cuClick({ x: 10, y: 20, shot: 's7' });
    await cu.cuClick({ x: 10, y: 20 });
    assert.deepEqual(requests[0], { cmd: 'click', x: 10, y: 20, button: 'left', clicks: 1, shot: 's7' });
    assert.ok(!('shot' in requests[1]), 'a v1 bridge must never see shot: undefined/null');
    await cu.cuDrag({ x1: 1, y1: 2, x2: 3, y2: 4, shot: 's7' });
    assert.equal(requests[2].shot, 's7');
  });
});

describe('cu_scroll', () => {
  it('amount is wheel notches: sends clicks for v2 and the raw delta for v1', () => {
    assert.deepEqual(cu.scrollRequest({ amount: -3 }), { cmd: 'scroll', amount: -360, clicks: -3 });
    assert.deepEqual(cu.scrollRequest({ amount: 1 }), { cmd: 'scroll', amount: 120, clicks: 1 });
  });

  it('60 or more is already a raw delta (callers who worked around the old bug)', () => {
    assert.deepEqual(cu.scrollRequest({ amount: -360 }), { cmd: 'scroll', amount: -360 });
    assert.deepEqual(cu.scrollRequest({ amount: 600 }), { cmd: 'scroll', amount: 600 });
  });

  it('moves the cursor to the point first — the wheel goes to whatever is under it', async () => {
    await cu.cuScroll({ amount: -2, x: 500, y: 300, shot: 's3' });
    assert.deepEqual(requests.map((r) => r.cmd), ['move', 'scroll']);
    assert.deepEqual(requests[0], { cmd: 'move', x: 500, y: 300, shot: 's3' });
    assert.deepEqual(requests[1], { cmd: 'scroll', amount: -240, clicks: -2, x: 500, y: 300, shot: 's3' });
  });

  it('without a point it only scrolls', async () => {
    await cu.cuScroll({ amount: 3 });
    assert.deepEqual(requests.map((r) => r.cmd), ['scroll']);
  });

  it('stops if the move is refused', async () => {
    reply = (req) => (req.cmd === 'move' ? { ok: false, error: 'unknown shot id' } : { ok: true });
    const out = await cu.cuScroll({ amount: -1, x: 1, y: 1, shot: 'gone' });
    assert.equal(out.isError, true);
    assert.deepEqual(requests.map((r) => r.cmd), ['move']);
  });
});

describe('bridgeHealth', () => {
  it('v1 that cannot import pyautogui: reachable, NOT usable', async () => {
    reply = () => ({ ok: true, pong: true, screen: null, warning: 'pyautogui unavailable' });
    const h = await cu.bridgeHealth();
    assert.equal(h.reachable, true);
    assert.equal(h.usable, false);
    assert.equal(h.version, 1);
    assert.match(h.problem, /pyautogui unavailable/);
  });

  it('healthy v1: usable, version 1', async () => {
    reply = () => ({ ok: true, pong: true, screen: [1920, 1080] });
    const h = await cu.bridgeHealth();
    assert.equal(h.usable, true);
    assert.equal(h.version, 1);
  });

  it('v2 with the desktop locked: not usable, with its own explanation', async () => {
    reply = () => ({ ok: true, pong: true, version: 2, usable: false, screen: [1920, 1080], problem: 'the desktop is locked' });
    const h = await cu.bridgeHealth();
    assert.equal(h.usable, false);
    assert.equal(h.version, 2);
    assert.equal(h.problem, 'the desktop is locked');
  });

  it('healthy v2', async () => {
    reply = () => ({ ok: true, pong: true, version: 2, usable: true, screen: [1920, 1080], session: 1 });
    const h = await cu.bridgeHealth();
    assert.deepEqual([h.usable, h.version, h.problem], [true, 2, null]);
  });
});

describe('client_status bridge report', () => {
  it('reads BRIDGE_VERSION from the script in this checkout', () => {
    assert.ok(status.shippedBridgeVersion() >= 2);
  });

  it('flags a running bridge older than the checkout', () => {
    const d = status.describeBridge({ reachable: true, usable: true, version: 1, problem: null }, 2);
    assert.equal(d.stale, true);
    assert.match(d.howToUpdate, /setup\.ps1/);
  });

  it('reports why an unusable bridge is unusable', () => {
    const d = status.describeBridge({ reachable: true, usable: false, version: 1, problem: 'bridge cannot drive the desktop: pyautogui unavailable' }, 2);
    assert.equal(d.usable, false);
    assert.match(d.problem, /pyautogui/);
  });

  it('a current, working bridge is neither stale nor a problem', () => {
    const d = status.describeBridge({ reachable: true, usable: true, version: 2, problem: null }, 2);
    assert.deepEqual(d, { usable: true, version: 2, shippedVersion: 2 });
  });
});
