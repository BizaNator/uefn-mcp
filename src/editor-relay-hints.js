const POLL_HINT = '{"type":"poll"}';
const RECONNECT_DELAYS_MS = [250, 500, 1000, 2000];
const STABLE_CONNECTION_MS = 10_000;
const SOCKET_DEADLINE_MS = 35_000;
const MIN_POLL_INTERVAL_MS = 100;

export function editorRelayHints(openSocket) {
  let socket, reconnectTimer, deadline, wait;
  let closed = false, pending = false, attempts = 0, polledAt = 0;

  function connect() {
    let current;
    try {
      current = openSocket();
    } catch {
      reconnect();
      return;
    }
    if (!current) return;

    socket = current;
    let openedAt;
    const disconnect = () => {
      if (socket !== current) return;
      socket = undefined;
      clearTimeout(deadline);
      current.terminate();
      if (openedAt !== undefined && performance.now() - openedAt >= STABLE_CONNECTION_MS) attempts = 0;
      reconnect();
    };
    current.once('open', () => { openedAt = performance.now(); });
    current.once('close', disconnect);
    current.on('error', disconnect);
    current.on('message', (data, binary) => {
      if (socket !== current || binary || data.toString() !== POLL_HINT || pending) return;
      pending = true;
      wait?.hint();
    });
    deadline = setTimeout(disconnect, SOCKET_DEADLINE_MS);
  }

  function reconnect() {
    if (closed || attempts >= RECONNECT_DELAYS_MS.length) return;
    reconnectTimer = setTimeout(connect, RECONNECT_DELAYS_MS[attempts++]);
  }

  return {
    start: connect,
    beforePoll() {
      polledAt = performance.now();
      pending = false;
    },
    waitForPoll(fallbackMs) {
      if (closed) return Promise.resolve();
      return new Promise(resolve => {
        let timer;
        const finish = () => {
          clearTimeout(timer);
          wait = undefined;
          resolve();
        };
        wait = {
          finish,
          hint() {
            clearTimeout(timer);
            timer = setTimeout(finish, Math.max(0, MIN_POLL_INTERVAL_MS - (performance.now() - polledAt)));
          },
        };
        if (pending) wait.hint();
        else timer = setTimeout(finish, fallbackMs);
      });
    },
    close() {
      closed = true;
      clearTimeout(reconnectTimer);
      clearTimeout(deadline);
      const current = socket;
      socket = undefined;
      current?.terminate();
      wait?.finish();
    },
  };
}
