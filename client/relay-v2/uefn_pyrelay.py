"""Protocol-2 relay candidate. SOURCE ONLY; maintained installation not approved.
Legacy exec and save-all are unsupported. Trusted authority/typed dispatcher
adapters must be installed by server code, never from incoming requests.
"""
import builtins
import json
import socket
import threading

# The staging module defines the protocol without registering a tick or
# binding a port. A future reviewed integration must build the engine and
# own activation at the authenticated entry point.
engine = None


def _drain_tick(delta_seconds):
    engine.drain()


def _handle(conn):
    request = None
    try:
        conn.settimeout(1)
        # Bound incoming data and require a complete line before enqueuing.
        data = bytearray()
        while b'\n' not in data:
            block = conn.recv(4096)
            if not block:
                return
            data.extend(block)
            if len(data) > 1024 * 1024:
                raise ValueError('request too large')
        payload = json.loads(bytes(data).split(b'\n', 1)[0])
        if payload.get('command') == 'cancel':
            result = engine.cancel(payload.get('request_id'))
        else:
            request = engine.submit(payload)
            while not request.event.wait(0.05):
                if engine.clock() >= request.deadline:
                    # Expiry at response-wait end prevents future queue execution.
                    engine.cancel(request.request_id)
                    break
                try:
                    conn.settimeout(0.001)
                    if conn.recv(1, socket.MSG_PEEK) == b'':
                        engine.cancel(request.request_id)
                        return
                except socket.timeout:
                    pass
            result = request.response()
        conn.sendall((json.dumps(result, default=str) + '\n').encode())
    except Exception as exc:
        if request:
            engine.cancel(request.request_id)
        try:
            conn.sendall((json.dumps({'ok': False, 'state': 'rejected', 'error': str(exc)}) + '\n').encode())
        except Exception:
            pass
    finally:
        conn.close()


def _serve(server):
    try:
        while True:
            conn, _ = server.accept()
            threading.Thread(target=_handle, args=(conn,), daemon=True).start()
    finally:
        server.close()
        with builtins._PYRELAY_V2_START_LOCK:
            if getattr(builtins, '_PYRELAY_V2_SERVER', None) is server:
                builtins._PYRELAY_V2_STARTED = False


def _start_server():
    if engine is None:
        raise RuntimeError('staged relay has no authenticated integration')
    with builtins._PYRELAY_V2_START_LOCK:
        old = getattr(builtins, '_PYRELAY_V2_THREAD', None)
        if getattr(builtins, '_PYRELAY_V2_STARTED', False) and old and old.is_alive():
            return
        server = socket.socket()
        try:
            server.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            server.bind(('127.0.0.1', 8765))
            server.listen(8)
            worker = threading.Thread(target=_serve, args=(server,), daemon=True)
            builtins._PYRELAY_V2_SERVER = server
            builtins._PYRELAY_V2_THREAD = worker
            worker.start()
            # The worker's failure cleanup takes this same lock afterward.
            builtins._PYRELAY_V2_STARTED = True
        except Exception:
            server.close()
            builtins._PYRELAY_V2_STARTED = False
            raise
