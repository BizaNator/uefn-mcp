import ast
from pathlib import Path
import runpy
import threading
import types
import unittest

class FakeSocket:
    def __init__(self, fail=False): self.fail = fail; self.closed = False
    def setsockopt(self, *a): pass
    def bind(self, *a):
        if self.fail: raise OSError('busy')
    def listen(self, *a): pass
    def accept(self): raise OSError('listener failure')
    def close(self): self.closed = True

class FakeThread:
    def __init__(self, *a, **k): self.running = False
    def start(self): self.running = True
    def is_alive(self): return self.running

class ListenerTests(unittest.TestCase):
    def test_loading_staged_source_does_not_bind_or_activate(self):
        source = Path(__file__).parents[2] / 'client/relay-v2/uefn_pyrelay.py'
        namespace = runpy.run_path(str(source))
        self.assertIsNone(namespace['engine'])
        with self.assertRaisesRegex(RuntimeError, 'no authenticated integration'):
            namespace['_start_server']()


    def test_bind_failure_and_accept_failure_allow_rearm(self):
        tree=ast.parse((Path(__file__).parents[2]/'client/relay-v2/uefn_pyrelay.py').read_text())
        selected=ast.Module(body=[n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name in ('_serve','_start_server')],type_ignores=[])
        state=types.SimpleNamespace(_PYRELAY_V2_START_LOCK=threading.RLock())
        sock=FakeSocket(fail=True)
        sockets=types.SimpleNamespace(socket=lambda:sock,SOL_SOCKET=1,SO_REUSEADDR=2)
        ns={'engine':object(),'builtins':state,'socket':sockets,'threading':types.SimpleNamespace(Thread=FakeThread),'_handle':lambda c:None}
        exec(compile(selected,'listener-candidate','exec'),ns)
        with self.assertRaises(OSError): ns['_start_server']()
        self.assertFalse(state._PYRELAY_V2_STARTED); self.assertTrue(sock.closed)
        sock=FakeSocket(); ns['_start_server'](); self.assertTrue(state._PYRELAY_V2_STARTED)
        with self.assertRaises(OSError): ns['_serve'](sock)
        self.assertFalse(state._PYRELAY_V2_STARTED); self.assertTrue(sock.closed)
        sock=FakeSocket(); ns['_start_server'](); self.assertTrue(state._PYRELAY_V2_STARTED)
