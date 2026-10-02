"""Exact candidate socket handler with fake connection and game-thread engine."""
import ast
import json
from pathlib import Path
import socket
import unittest
from test_relay_lifecycle import module

class FakeConnection:
    def __init__(self, payload): self.data = (json.dumps(payload)+'\n').encode(); self.responses = []
    def settimeout(self, value): pass
    def recv(self, size, flags=0):
        if flags: return b''  # caller disconnected
        data, self.data = self.data, b''; return data
    def sendall(self, data): self.responses.append(json.loads(data))
    def close(self): pass

class HandlerTests(unittest.TestCase):
    def test_timeout_and_disconnected_red_controls_now_green(self):
        for expired in [False, True]:
            with self.subTest(expired=expired):
                now, calls = [0], []
                engine = module.Lifecycle(lambda p: ('project', 1, 'lane', 2), lambda p: calls.append(p), lambda: now[0])
                submit = engine.submit
                class FakeEvent:
                    def wait(self, delay):
                        if expired: now[0] = 2
                        return False
                    def set(self): pass
                def wrapped(payload):
                    request = submit(payload); request.event = FakeEvent(); return request
                engine.submit = wrapped
                tree = ast.parse((Path(__file__).parents[2]/'client/relay-v2/uefn_pyrelay.py').read_text())
                functions = ast.Module(body=[n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == '_handle'], type_ignores=[])
                ns = {'json': json, 'socket': socket, 'engine': engine}
                exec(compile(functions, 'candidate-handler', 'exec'), ns)
                payload = {'protocol':2,'request_id':'request-test','operation':'save_assets','assets':['/Owned'],'timeout':1}
                ns['_handle'](FakeConnection(payload)); engine.drain()
                self.assertEqual(calls, [])
                self.assertEqual(engine.requests['request-test'].state, 'cancelled')
