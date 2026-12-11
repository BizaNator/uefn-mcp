// One outbound socket and one serial HTTPS fallback per editor registration.
const CONNECT_TIMEOUT_MS = 6000;
const PING_INTERVAL_MS = 27_000;
const PONG_TIMEOUT_MS = 10_000;
const RECEIPT_TIMEOUT_MS = 10_000;
const MAX_BACKOFF_MS = 60_000;

function retryDelay(attempt, random) {
  const upper = Math.min(MAX_BACKOFF_MS, 500 * 2 ** Math.min(attempt, 7));
  return Math.round(upper * (0.5 + 0.5 * random()));
}

export function editorRelayTransport({
  openSocket, poll, complete,
  now = Date.now, random = Math.random, setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  let closed = false, ready = false, connecting = false, polling = false;
  let socket, reconnectTimer, deadline, pingTimer, wake, receipt, terminalError;
  let attempts = 0, pollAt = Infinity;
  const pending = new Map();
  const signal = () => wake?.();
  const fallbackDelay = () => Math.round(30_000 + 30_000 * random());

  function sleep(ms) {
    return new Promise(resolve => {
      const timer = Number.isFinite(ms) ? setTimer(finish, Math.max(0, ms)) : undefined;
      function finish() {
        if (timer !== undefined) clearTimer(timer);
        wake = undefined;
        resolve();
      }
      wake = finish;
    });
  }

  function reconnect() {
    if (closed || terminalError) return;
    if (!Number.isFinite(pollAt)) pollAt = now();
    signal();
    reconnectTimer = setTimer(() => { void connect(); }, retryDelay(attempts++, random));
  }

  function disconnect(current, code, reason) {
    if (socket !== current) return;
    socket = undefined;
    clearConnection();
    current.terminate();
    if (code === 1008 && reason?.toString() === 'Connector session replaced') {
      terminalError = new Error('editor_relay_session_replaced');
      signal();
    } else reconnect();
  }

  function clearConnection() {
    ready = false;
    clearTimer(deadline);
    clearTimer(pingTimer);
    receipt?.finish(false);
  }

  function schedulePing(current) {
    pingTimer = setTimer(() => {
      deadline = setTimer(() => disconnect(current), PONG_TIMEOUT_MS);
      try {
        current.send('ping', error => { if (error) disconnect(current); });
      } catch { disconnect(current); }
    }, PING_INTERVAL_MS);
  }

  async function connect() {
    if (closed || connecting || socket) return;
    connecting = true;
    let current;
    try { current = await openSocket(); } catch { /* Fall back while credentials or the network recover. */ }
    connecting = false;
    if (closed) {
      current?.on('error', () => {});
      current?.terminate();
      return;
    }
    if (!current) {
      reconnect();
      return;
    }
    socket = current;
    const drop = (code, reason) => disconnect(current, code, reason);
    current.once('close', drop);
    current.on('error', () => drop());
    current.on('message', (data, binary) => {
      if (socket !== current || binary) return;
      const text = data.toString();
      if (ready && text === 'pong') {
        clearTimer(deadline);
        clearTimer(pingTimer);
        attempts = 0;
        schedulePing(current);
        return;
      }
      let message;
      try { message = JSON.parse(text); } catch { return; }
      if (message?.type === 'ready' && !ready) {
        clearTimer(deadline);
        ready = true;
        schedulePing(current);
        signal();
      } else if (ready && message?.type === 'command') {
        const command = message.command;
        if (typeof command?.call_id !== 'string' || !command.call_id || pending.size >= 16) return;
        if (!pending.has(command.call_id)) pending.set(command.call_id, command);
        signal();
      } else if (ready && message?.type === 'completed' && receipt && message.call_id === receipt.callId && message.status === receipt.status) {
        receipt.finish(true);
      } else if (ready && message?.type === 'error') {
        receipt?.finish(false);
      }
    });
    deadline = setTimer(() => drop(), CONNECT_TIMEOUT_MS);
  }

  function sendReceipt(data) {
    if (!ready || !socket) return Promise.resolve(false);
    const current = socket;
    return new Promise(resolve => {
      const timer = setTimer(() => finish(false), RECEIPT_TIMEOUT_MS);
      function finish(accepted) {
        clearTimer(timer);
        receipt = undefined;
        resolve(accepted);
      }
      receipt = { callId: data.call_id, status: data.status, finish };
      try {
        current.send(JSON.stringify({ type: 'complete', ...data }), error => {
          if (error && receipt?.finish === finish) finish(false);
        });
      } catch { finish(false); }
    });
  }

  function close() {
    closed = true;
    clearTimer(reconnectTimer);
    const current = socket;
    socket = undefined;
    clearConnection();
    current?.terminate();
    signal();
  }

  return {
    start() { void connect(); },
    get online() { return ready; },
    async next() {
      while (!closed) {
        if (terminalError) throw terminalError;
        const first = pending.entries().next();
        if (!first.done) {
          const [id, command] = first.value;
          pending.delete(id);
          return command;
        }
        if (!ready && now() >= pollAt) {
          pollAt = now() + fallbackDelay();
          try {
            polling = true;
            const result = await poll();
            if (result.command) return result.command;
          } catch (error) {
            if (error.hosted?.message === 'Connector actor or session mismatch.') {
              throw new Error('editor_relay_session_replaced');
            }
            if (error.hosted?.message === 'Editor connector not found.') throw error;
          } finally { polling = false; }
          continue;
        }
        await sleep(ready ? Infinity : pollAt - now());
      }
    },
    async complete(data, stopping) {
      if (await sendReceipt(data)) return;
      for (let attempt = 0; ; attempt++) {
        try {
          await complete(data);
          return;
        } catch (error) {
          const rejected = /^hosted_http_4\d\d$/.test(error.message) && !/^hosted_http_(408|429)$/.test(error.message);
          if (closed || terminalError || stopping() || error.hosted || rejected) throw error;
          await sleep(retryDelay(attempt, random));
          if (closed || terminalError || stopping()) throw error;
        }
      }
    },
    close,
    closeIfIdle() {
      if (closed || polling || connecting || pending.size || receipt) return false;
      close();
      return true;
    },
  };
}
