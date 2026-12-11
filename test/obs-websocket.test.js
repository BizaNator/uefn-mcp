import assert from 'node:assert/strict';
import test from 'node:test';
import { connectObs, obsAuthResponse, ObsRequestError, OBS_STATUS } from '../src/obs-websocket.js';

class FakeSocket {
  static last = null;
  constructor(url) {
    this.url = url;
    this.sent = [];
    this.listeners = {};
    this.closed = false;
    FakeSocket.last = this;
  }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
  emit(type, event = {}) { for (const listener of this.listeners[type] || []) listener(event); }
  send(text) { this.sent.push(JSON.parse(text)); }
  close() { this.closed = true; }
  message(op, d) { this.emit('message', { data: JSON.stringify({ op, d }) }); }
}

async function identified(options = {}) {
  const pending = connectObs({ port: 4455, WebSocketImpl: FakeSocket, ...options });
  const socket = FakeSocket.last;
  socket.message(0, { obsWebSocketVersion: '5.6.3', rpcVersion: 1, ...(options.hello || {}) });
  socket.message(2, { negotiatedRpcVersion: 1 });
  return { obs: await pending, socket };
}

test('the authentication string matches the obs-websocket protocol example', () => {
  assert.equal(
    obsAuthResponse('supersecretpassword', 'lM1GncleQOaCu9lT1yeUZhFYnqhsLLP1G5lAGo3ixaI=', '+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeYcTNS3PDaeY='),
    '1Ct943GAT+6YQUUX47Ia/ncufilbe6+oD6lY+5kaCu4=',
  );
});

test('a challenge is answered and no events are subscribed', async () => {
  const { obs, socket } = await identified({ password: 'pw', hello: { authentication: { salt: 'salt', challenge: 'challenge' } } });
  assert.equal(socket.url, 'ws://127.0.0.1:4455');
  assert.deepEqual(socket.sent[0], { op: 1, d: { rpcVersion: 1, eventSubscriptions: 0, authentication: obsAuthResponse('pw', 'salt', 'challenge') } });
  assert.deepEqual(obs.hello, { obsWebSocketVersion: '5.6.3', rpcVersion: 1, authRequired: true });
});

test('an open server gets no authentication field', async () => {
  const { socket } = await identified();
  assert.deepEqual(socket.sent[0], { op: 1, d: { rpcVersion: 1, eventSubscriptions: 0 } });
});

test('a request resolves to its response data', async () => {
  const { obs, socket } = await identified();
  const call = obs.call('GetRecordStatus');
  const request = socket.sent[1];
  assert.equal(request.op, 6);
  assert.equal(request.d.requestType, 'GetRecordStatus');
  socket.message(7, { requestId: request.d.requestId, requestStatus: { result: true, code: 100 }, responseData: { outputActive: false } });
  assert.deepEqual(await call, { outputActive: false });
});

test('a refused request rejects with the status code', async () => {
  const { obs, socket } = await identified();
  const call = obs.call('GetSceneItemId', { sceneName: 'a', sourceName: 'b' });
  socket.message(7, { requestId: socket.sent[1].d.requestId, requestStatus: { result: false, code: 600, comment: 'No scene items were found.' } });
  await assert.rejects(call, (error) => {
    assert.ok(error instanceof ObsRequestError);
    assert.equal(error.code, OBS_STATUS.resourceNotFound);
    assert.equal(error.requestType, 'GetSceneItemId');
    assert.match(error.message, /No scene items were found/);
    return true;
  });
});

test('a rejected password is reported as auth_failed', async () => {
  const pending = connectObs({ port: 4455, password: 'wrong', WebSocketImpl: FakeSocket });
  const socket = FakeSocket.last;
  socket.message(0, { rpcVersion: 1, authentication: { salt: 's', challenge: 'c' } });
  socket.emit('close', { code: 4009 });
  await assert.rejects(pending, { code: 'auth_failed' });
});

test('a closed connection rejects the calls still waiting', async () => {
  const { obs, socket } = await identified();
  const call = obs.call('GetVersion');
  socket.emit('close', { code: 1006 });
  await assert.rejects(call, { code: 'connection_closed' });
  await assert.rejects(obs.call('GetVersion'), { code: 'not_connected' });
});

test('a request with no answer times out', async () => {
  const { obs } = await identified();
  await assert.rejects(obs.call('GetVersion', {}, { timeoutMs: 5 }), { code: 'request_timeout' });
});

test('a server that never says hello times out', async () => {
  await assert.rejects(connectObs({ port: 4455, timeoutMs: 5, WebSocketImpl: FakeSocket }), { code: 'connect_timeout' });
  assert.equal(FakeSocket.last.closed, true);
});

test('a refused socket is reported as connect_failed', async () => {
  const pending = connectObs({ port: 4455, WebSocketImpl: FakeSocket });
  FakeSocket.last.emit('error');
  await assert.rejects(pending, { code: 'connect_failed' });
});

test('a Node.js without a WebSocket client and a bad port are refused before any connection', async () => {
  await assert.rejects(connectObs({ port: 4455, WebSocketImpl: null }), { code: 'websocket_unavailable' });
  await assert.rejects(connectObs({ port: 0, WebSocketImpl: FakeSocket }), { code: 'invalid_port' });
  await assert.rejects(connectObs({ port: 70000, WebSocketImpl: FakeSocket }), { code: 'invalid_port' });
});
