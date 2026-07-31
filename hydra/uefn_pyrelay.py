import unreal
import socket
import threading
import json
import traceback
import io
import contextlib
import queue
import builtins
import uuid

HOST = "127.0.0.1"
PORT = 8765
_run_code = exec   # bind the builtin to a plain name

# Persist namespace, queue and job tracker across re-arms.
if not hasattr(builtins, "_PYRELAY_NS"):
    builtins._PYRELAY_NS = {"unreal": unreal}
if not hasattr(builtins, "_PYRELAY_Q"):
    builtins._PYRELAY_Q = queue.Queue()
if not hasattr(builtins, "_PYRELAY_JOBS"):
    builtins._PYRELAY_JOBS = {}
_NS = builtins._PYRELAY_NS
_Q = builtins._PYRELAY_Q
_JOBS = builtins._PYRELAY_JOBS

def _run_one(code):
    out = {"ok": True, "stdout": "", "result": None, "error": None}
    try:
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            _run_code(compile(code, "<relay>", "exec"), _NS)
        out["stdout"] = buf.getvalue()
        out["result"] = _NS.pop("RESULT", None)
    except Exception:
        out["ok"] = False
        out["error"] = traceback.format_exc()
    return out

def _drain_tick(delta_seconds):
    # GAME THREAD: execute queued requests (capped per tick so we never stall long).
    for _ in range(8):
        try:
            item = _Q.get_nowait()
            if len(item) == 3:
                code, box, ev = item
                job_id = None
            else:
                code, box, ev, job_id = item
        except queue.Empty:
            return

        def _execute():
            res = _run_one(code)
            if box is not None:
                box.append(res)
            if job_id:
                _JOBS[job_id] = {"status": "succeeded" if res["ok"] else "failed", "result": res}
            if ev:
                ev.set()

        # SBAI-5867: Defer execution to a timer tick if possible.
        # Pumping Slate (progress dialogs / scoped slow tasks) from inside a
        # Slate post-tick callback deadlocks because the tick cannot advance.
        # Escaping the callback via the timer subsystem allows recursive Slate
        # pumping to succeed.
        try:
            ts = unreal.get_editor_subsystem(unreal.EditorTimerSubsystem)
            if ts:
                ts.set_timer_for_next_tick(_execute)
                if job_id:
                    _JOBS[job_id] = {"status": "running"}
                continue
        except Exception:
            pass
            
        # Fallback: execute synchronously if timer subsystem is unavailable.
        _execute()

def _handle(conn):
    conn.settimeout(300)
    f = conn.makefile("rwb")
    try:
        line = f.readline()
        if not line:
            return
        req = json.loads(line.decode("utf-8"))
        
        # SBAI-5867: Status check command
        if req.get("command") == "status":
            jid = req.get("job_id")
            job = _JOBS.get(jid, {"status": "not_found"})
            f.write((json.dumps({"ok": True, "job": job}) + "\n").encode("utf-8"))
            f.flush()
            return

        code = req.get("code", "")
        timeout = req.get("timeout", 60)
        is_async = req.get("async", False)
        job_id = str(uuid.uuid4())
        
        if is_async:
            _JOBS[job_id] = {"status": "queued"}
            _Q.put((code, None, None, job_id))
            f.write((json.dumps({"ok": True, "status": "queued", "job_id": job_id}) + "\n").encode("utf-8"))
            f.flush()
        else:
            box = []
            ev = threading.Event()
            _Q.put((code, box, ev, job_id))
            if not ev.wait(timeout=timeout):
                out = {"ok": False, "error": "game-thread timeout", "job_id": job_id}
            else:
                out = box[0] if box else {"ok": False, "error": "no result", "job_id": job_id}
            f.write((json.dumps(out, default=str) + "\n").encode("utf-8"))
            f.flush()
    except Exception:
        try:
            f.write((json.dumps({"ok": False, "error": traceback.format_exc()}) + "\n").encode("utf-8"))
            f.flush()
        except Exception:
            pass
    finally:
        try:
            conn.close()
        except Exception:
            pass

def _serve():
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    try:
        srv.bind((HOST, PORT))
    except OSError:
        unreal.log_warning("pyrelay: %s:%d busy (already armed?)" % (HOST, PORT))
        return
    srv.listen(8)
    builtins._PYRELAY_SRV = srv
    while True:
        try:
            conn, _addr = srv.accept()
        except OSError:
            break
        threading.Thread(target=_handle, args=(conn,), daemon=True).start()

# Register the game-thread drain tick. unregister old one if re-arming.
if hasattr(builtins, "_PYRELAY_TICK"):
    try:
        unreal.unregister_slate_post_tick_callback(builtins._PYRELAY_TICK)
    except Exception:
        pass
builtins._PYRELAY_TICK = unreal.register_slate_post_tick_callback(_drain_tick)

# Start the socket server once.
if not getattr(builtins, "_PYRELAY_STARTED", False):
    builtins._PYRELAY_STARTED = True
    threading.Thread(target=_serve, daemon=True).start()
    unreal.log("UEFN-MCP socket relay ARMED on %s:%d" % (HOST, PORT))
    print("UEFN-MCP socket relay ARMED on %s:%d" % (HOST, PORT))
else:
    print("UEFN-MCP relay already armed on %s:%d" % (HOST, PORT))
