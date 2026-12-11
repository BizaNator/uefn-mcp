"""UEFN-593 server-owned request lifecycle. No Unreal or socket dependency."""
import hashlib
import copy
import json
import math
import threading
import time
from collections import deque

TERMINAL = {'completed', 'failed', 'cancelled', 'expired', 'rejected'}

class Request:
    def __init__(self, request_id, fingerprint, payload, deadline, binding):
        self.request_id = request_id
        self.fingerprint = fingerprint
        self.payload = copy.deepcopy(payload)
        self.deadline = deadline
        self.binding = copy.deepcopy(binding)
        self.state = 'queued'
        self.result = None
        self.event = threading.Event()

    def response(self):
        return {'request_id': self.request_id, 'state': self.state,
                'ok': self.state == 'completed', 'result': self.result,
                'outcome_unknown': self.state == 'running'}

class Lifecycle:
    """Authority is trusted server code, never caller-supplied claim fields.

    authorize(payload) must return the current project/lane generation binding
    or None. dispatch(payload) must implement typed operations and scoped saves;
    arbitrary exec is deliberately unsupported. Both callbacks run on the game
    thread at execution; enqueue authorization must be thread-safe/cache-only.
    """
    def __init__(self, authorize=None, dispatch=None, clock=time.monotonic,
                 limit=1024, retention=300):
        self.authorize = authorize
        self.dispatch = dispatch
        self.clock = clock
        self.limit = limit
        self.retention = retention
        self.lock = threading.RLock()
        self.requests = {}
        self.queue = deque()
        self.finished_at = {}

    def _finish(self, request, state, result=None):
        request.state, request.result = state, result
        self.finished_at[request.request_id] = self.clock()
        request.event.set()

    def _prune(self):
        now = self.clock()
        for ident, ended in list(self.finished_at.items()):
            if now - ended >= self.retention:
                self.requests.pop(ident, None)
                self.finished_at.pop(ident, None)
        # Cancelled entries must not exhaust queue capacity after record pruning.
        self.queue = deque(r for r in self.queue if r.state == 'queued')

    def submit(self, payload):
        received_at = self.clock()
        if payload.get('protocol') != 2:
            raise ValueError('protocol 2 required; legacy execution disabled')
        ident = payload.get('request_id')
        if not isinstance(ident, str) or not 8 <= len(ident) <= 128:
            raise ValueError('bounded request_id required')
        if payload.get('operation') not in {'read_state', 'save_assets'}:
            raise ValueError('typed operation required; exec/save-all unsupported')
        seconds = payload.get('timeout', 30)
        if isinstance(seconds, bool) or not isinstance(seconds, (int, float)) or not math.isfinite(seconds) or not 0 < seconds <= 300:
            raise ValueError('timeout must be finite and within 0..300 seconds')
        fingerprint = hashlib.sha256(json.dumps(payload, sort_keys=True, allow_nan=False).encode()).hexdigest()
        with self.lock:
            self._prune()
            old = self.requests.get(ident)
            if old:
                if old.fingerprint != fingerprint:
                    raise ValueError('request_id reused with changed payload')
                return old
            if len(self.requests) >= self.limit:
                raise ValueError('request capacity exceeded')
            # Adapter absence/error always fails closed, including mutations.
            binding = None
            if self.authorize is not None and self.dispatch is not None:
                try:
                    binding = self.authorize(payload)
                except Exception:
                    pass
            request = Request(ident, fingerprint, payload, received_at + seconds, binding)
            self.requests[ident] = request
            if binding is None or self.dispatch is None:
                self._finish(request, 'rejected', 'trusted authority/dispatcher unavailable')
            elif self.clock() >= request.deadline:
                self._finish(request, 'expired')
            else:
                self.queue.append(request)
            return request

    def cancel(self, ident):
        with self.lock:
            request = self.requests.get(ident)
            if request is None:
                return {'request_id': ident, 'state': 'unknown', 'outcome_unknown': True}
            if request.state == 'queued':
                self._finish(request, 'cancelled')
            # Running code is never described as rolled back or retriable.
            return request.response()

    def drain(self, count=8):
        for _ in range(count):
            with self.lock:
                if not self.queue:
                    return
                request = self.queue.popleft()
                if request.state != 'queued':
                    continue
                if self.clock() >= request.deadline:
                    self._finish(request, 'expired')
                    continue
                try:
                    current = self.authorize(request.payload) if self.authorize else None
                except Exception:
                    current = None
                if self.clock() >= request.deadline:
                    self._finish(request, 'expired')
                    continue
                if current is None or current != request.binding:
                    self._finish(request, 'rejected', 'project/lane binding changed or unavailable')
                    continue
                request.state = 'running'
            try:
                result = self.dispatch(request.payload)
            except Exception as exc:
                with self.lock:
                    self._finish(request, 'failed', str(exc))
            else:
                with self.lock:
                    self._finish(request, 'completed', result)
