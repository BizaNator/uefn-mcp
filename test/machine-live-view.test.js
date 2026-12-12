import assert from 'node:assert/strict';
import test from 'node:test';
import { PlaytestHostedClient } from '../src/playtest-hosted.js';

const offer = { hub: 'live:u1:eros', session_id: 's1', ticket: 't1', expires_at: 5, socket: '/mcp-api/machines/live/pc', protocol: 'uefnmcp-live' };

function transport(handle, url = 'https://uefnmcp.com/mcp') {
  const sent = [];
  const hosted = new PlaytestHostedClient({
    url,
    auth: async () => ({ ok: true, token: 'live-view-fixture' }),
    fetchImpl: async (_url, options) => {
      const rpc = JSON.parse(options.body);
      if (rpc.method === 'notifications/initialized') return new Response(null, { status: 202 });
      if (rpc.method === 'initialize') return Response.json({ jsonrpc: '2.0', id: rpc.id, result: {} });
      sent.push(rpc.params.arguments);
      return Response.json({ jsonrpc: '2.0', id: rpc.id, ...handle(rpc.params.arguments) });
    },
  });
  return { sent, hosted };
}
const answer = fields => ({ result: { structuredContent: { studios: [], ...fields } } });

test('only a client that can stream says so, and a waiting session goes to the app and nowhere else', async () => {
  const { hosted, sent } = transport(args => answer(args.live_view ? { live: offer } : {}));
  const plain = await hosted.checkInMachine({ machine_id: 'Eros' });
  assert.equal(sent[0].live_view, undefined);
  assert.equal(plain.liveSession, undefined);
  const app = await hosted.checkInMachine({ machine_id: 'Eros' }, { liveView: true });
  assert.equal(sent[1].live_view, true);
  assert.deepEqual(app.liveSession, { ...offer, origin: 'https://uefnmcp.com' });
  assert.equal(app.checkin.live, undefined, 'the ticket is not left in the check-in answer');
});

test('a session the client did not ask for is dropped, and a caller cannot ask through the arguments', async () => {
  const { hosted, sent } = transport(() => answer({ live: offer }));
  const result = await hosted.checkInMachine({ machine_id: 'Eros', live_view: true });
  assert.equal(sent[0].live_view, undefined);
  assert.equal(result.liveSession, undefined);
  assert.equal(result.checkin.live, undefined);
});

test('a paused PC and another endpoint never offer live view', async () => {
  const paused = transport(() => answer({ live: offer }));
  const privacy = { allowed: feature => feature !== 'stills', prepare: async () => undefined, accept: async () => {}, stop() {} };
  const result = await paused.hosted.checkInMachine({ machine_id: 'Eros' }, { liveView: true, privacy });
  assert.equal(paused.sent[0].live_view, undefined);
  assert.equal(result.liveSession, undefined);
  const other = transport(() => answer({ live: offer }), 'https://example.net/mcp');
  await other.hosted.checkInMachine({ machine_id: 'Eros' }, { liveView: true });
  assert.equal(other.sent[0].live_view, undefined);
});

test('an older server that refuses the field still gets the check-in', async () => {
  let refused = 0;
  const { hosted, sent } = transport(args => {
    if (args.live_view) { refused++; return { error: { code: -32602, message: "Invalid arguments: unrecognized key 'live_view'" } }; }
    return answer({});
  });
  const first = await hosted.checkInMachine({ machine_id: 'Eros' }, { liveView: true });
  assert.deepEqual(first.checkin.studios, []);
  await hosted.checkInMachine({ machine_id: 'Eros' }, { liveView: true });
  assert.equal(refused, 1, 'the field is left out for a while after a refusal');
  assert.equal(sent.at(-1).live_view, undefined);
});
