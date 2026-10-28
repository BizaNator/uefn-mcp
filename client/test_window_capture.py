"""BMON-1242: inert capture contract; injected OS surfaces, never a desktop."""
import base64
import copy
import hashlib
import unittest
from unittest.mock import patch
import uefn_cu_bridge as bridge


def window(hwnd='101', pid=42, started='123'):
    return dict(hwnd=hwnd, pid=pid, process_started=started,
                executable='UnrealEditorFortnite.exe', rect=[-100, 50, 100, 50], owner_chain=[])


class Capture(unittest.TestCase):
    def setUp(self):
        self.w = window()
        self.calls = []
        self.context = []
        for name, value in {
            '_list_capture_windows': lambda target: [copy.deepcopy(self.w)],
            '_capture_window_identity': lambda hwnd: copy.deepcopy(self.w),
            '_capture_window_pixels': self.pixels,
            'capture': lambda *a: self.fail('desktop capture forbidden'),
        }.items():
            p = patch.object(bridge, name, value, create=True); p.start(); self.context.append(p)
    def tearDown(self):
        for p in reversed(self.context): p.stop()
    def pixels(self, identity, roi, edge):
        self.calls.append((copy.deepcopy(identity), roi, edge))
        scale, w, h = bridge.scaled_size(roi[2], roi[3], edge)
        return (bytes([12, 34, 56, 255, 78, 90, 123, 255]) * ((w*h+1)//2))[:w*h*4], w, h, scale
    def run_capture(self, **req):
        return bridge._run_one(dict(cmd='window_screenshot', **req))
    def test_legacy_screenshot_refuses_before_desktop_capture(self):
        with patch.object(bridge, '_WIN', True), patch.object(bridge, 'desktop_problem', lambda: None, create=True):
            result = bridge._run_one({'cmd':'screenshot','monitor':'all'})
        self.assertFalse(result['ok']); self.assertIn('scoped_capture_required', result['error'])
    def test_exact_default_is_bounded_and_has_pixels_digest_and_identity(self):
        with patch.object(bridge, '_WIN', True), patch.object(bridge, 'desktop_problem', lambda: None, create=True): out=self.run_capture()
        self.assertTrue(out['ok'], out)
        self.assertEqual(out['target'], 'uefn'); self.assertEqual(out['window'], self.w)
        self.assertEqual(out['backend'], 'printwindow'); self.assertEqual(out['capture_version'], 1)
        self.assertEqual(out['sha256'], hashlib.sha256(base64.b64decode(out['base64'])).hexdigest())
        self.assertEqual(out['origin'], [-100, 50]); self.assertEqual(self.calls[0][2], 1280)
    def test_ambiguity_refuses_without_capture(self):
        with patch.object(bridge, '_list_capture_windows', lambda target: [window(), window('102')], create=True), patch.object(bridge, '_WIN', True), patch.object(bridge, 'desktop_problem', lambda: None, create=True): out=self.run_capture()
        self.assertFalse(out['ok']); self.assertIn('window_ambiguous', out['error']); self.assertEqual(self.calls, [])
    def test_exact_selection_and_generation_drift(self):
        with patch.object(bridge, '_WIN', True), patch.object(bridge, 'desktop_problem', lambda: None, create=True):
            out=self.run_capture(window={'hwnd':'101','pid':42,'process_started':'124'})
        self.assertFalse(out['ok']); self.assertIn('window_identity_changed',out['error']); self.assertEqual(self.calls, [])
    def test_capture_revalidates_identity_after_pixels(self):
        def changed(*args):
            value=self.pixels(*args); self.w['process_started']='999'; return value
        with patch.object(bridge, '_capture_window_pixels', changed, create=True), patch.object(bridge, '_WIN', True), patch.object(bridge, 'desktop_problem', lambda: None, create=True): out=self.run_capture()
        self.assertFalse(out['ok']); self.assertIn('window_identity_changed',out['error']); self.assertNotIn('base64',out)
    def test_roi_is_bound_to_prior_shot_and_physical_window(self):
        with patch.object(bridge, '_WIN', True), patch.object(bridge, 'desktop_problem', lambda: None, create=True):
            first=self.run_capture(); self.assertTrue(first['ok'], first)
            out=self.run_capture(shot=first['shot'],roi=[10,5,30,20])
            self.assertTrue(out['ok'],out); self.assertEqual(out['origin'],[-90,55]); self.assertEqual(out['roi'],[10,5,30,20])
            self.w['rect'][0] += 1
            out=self.run_capture(shot=first['shot'],roi=[10,5,30,20])
        self.assertFalse(out['ok']); self.assertIn('shot_stale',out['error'])
    def test_refuses_legacy_regions_invalid_target_and_unbounded_sizes(self):
        with patch.object(bridge, '_WIN', True), patch.object(bridge, 'desktop_problem', lambda: None, create=True):
            for req in [{'monitor':'all'},{'region':[0,0,20,20]},{'target':'active'},{'max_edge':0},{'max_edge':999999},{'roi':[0,0,5,5]},{'window':{'hwnd':'101'}}]:
                out=self.run_capture(**req); self.assertFalse(out['ok'],req)
        self.assertEqual(self.calls,[])
    def test_malformed_target_is_finite_without_traceback(self):
        with patch.object(bridge, '_WIN', True), patch.object(bridge, 'desktop_problem', lambda: None, create=True):
            for target in ([], {}, None, 7):
                out=self.run_capture(target=target)
                self.assertEqual(out, {'ok':False, 'error':'invalid_capture_bounds'})
        self.assertEqual(self.calls,[])
    def test_failed_or_blank_capture_has_no_fallback(self):
        with patch.object(bridge, '_WIN', True), patch.object(bridge, 'desktop_problem', lambda: None, create=True):
            with patch.object(bridge, '_capture_window_pixels', side_effect=RuntimeError('window_capture_failed'), create=True): out=self.run_capture()
            self.assertFalse(out['ok']); self.assertNotIn('base64',out)
            with patch.object(bridge, '_capture_window_pixels', return_value=(b'\0'*100*50*4,100,50,1), create=True): out=self.run_capture()
            self.assertFalse(out['ok']); self.assertIn('window_capture_blank',out['error'])
    def test_wrong_executable_and_oversized_surface_refuse_before_allocation(self):
        with patch.object(bridge, '_WIN', True), patch.object(bridge, 'desktop_problem', lambda: None, create=True):
            self.w['executable']='Other.exe'; out=self.run_capture(window={'hwnd':'101','pid':42,'process_started':'123'})
            self.assertFalse(out['ok'])
            self.w=window(); self.w['rect']=[0,0,999999,999999]; out=self.run_capture()
            self.assertFalse(out['ok'])
        self.assertEqual(self.calls,[])

class NativeWorker(unittest.TestCase):
    def test_worker_timeout_returns_finite_failure(self):
        import subprocess
        call = getattr(bridge, '_capture_worker_call', None)
        self.assertTrue(callable(call), 'capture-only child timeout boundary missing')
        with patch.object(bridge.subprocess, 'run', side_effect=subprocess.TimeoutExpired('fixture', 2)):
            with self.assertRaisesRegex(RuntimeError, 'window_capture_timeout'):
                call(window(), [0, 0, 100, 50], 1280)
    def test_worker_invocation_is_same_python_isolated_no_shell_no_listener(self):
        import json
        import sys
        from types import SimpleNamespace
        call = getattr(bridge, '_capture_worker_call', None)
        self.assertTrue(callable(call), 'capture-only child boundary missing')
        def run(argv, **kwargs):
            self.assertEqual(argv[:3], [sys.executable, '-I', '-B'])
            self.assertEqual(argv[-1], '--window-capture-once')
            self.assertNotIn('shell', kwargs)
            self.assertEqual(kwargs['timeout'], 2)
            req=json.loads(kwargs['input'])
            self.assertEqual(req['window'], window())
            self.assertEqual(req['roi'], [0,0,100,50])
            return SimpleNamespace(returncode=0, stdout=json.dumps({'ok':False,'error':'window_capture_failed'}).encode(), stderr=b'')
        with patch.object(bridge.subprocess, 'run', run):
            with self.assertRaisesRegex(RuntimeError, 'window_capture_failed'):
                call(window(), [0,0,100,50], 1280)


# Execute the committed Windows function bodies against inert Win32 handles. This
# checks the native adapter's source surface without importing Windows DLLs.
class NativeAdapter(unittest.TestCase):
    def load(self, name, namespace):
        import ast
        from pathlib import Path
        tree=ast.parse(Path(bridge.__file__).read_text())
        node=next(n for n in ast.walk(tree) if isinstance(n,ast.FunctionDef) and n.name==name)
        exec(compile(ast.Module(body=[node],type_ignores=[]),bridge.__file__,'exec'),namespace)
        return namespace[name]
    def test_window_bitmap_is_cleared_and_screen_dc_is_never_pixel_source(self):
        import ctypes
        class Header(ctypes.Structure):
            _fields_=[('biSize',ctypes.c_uint32),('biWidth',ctypes.c_int32),('biHeight',ctypes.c_int32),('biPlanes',ctypes.c_uint16),('biBitCount',ctypes.c_uint16)]
        calls=[]; dc=iter([101,102]); bmp=iter([201,202])
        def record(name, result=1):
            def fn(*args): calls.append((name,args)); return result
            return fn
        def dib(*args): ctypes.memmove(args[4], bytes([1,2,3,255])*50, 200); return 5
        ns={'ctypes':ctypes,'scaled_size':bridge.scaled_size,'BITMAPINFOHEADER':Header,
            'GetDC':record('GetDC',100),'CreateCompatibleDC':lambda *_:next(dc),'CreateCompatibleBitmap':lambda *_:next(bmp),
            'SelectObject':record('SelectObject',999),'PatBlt':record('PatBlt'),'PrintWindow':record('PrintWindow'),
            'SetStretchBltMode':record('SetStretchBltMode'),'SetBrushOrgEx':record('SetBrushOrgEx'),
            'StretchBlt':record('StretchBlt'),'GetDIBits':dib,'DeleteObject':record('DeleteObject'),
            'DeleteDC':record('DeleteDC'),'ReleaseDC':record('ReleaseDC')}
        fn=self.load('_capture_window_pixels_native',ns)
        out=fn(window(),[0,0,10,5],1280)
        self.assertEqual(out[1:3],(10,5))
        names=[c[0] for c in calls]
        self.assertIn('PatBlt',names,'unpainted bitmap must not contain stale GDI pixels')
        self.assertLess(names.index('PatBlt'),names.index('PrintWindow'))
        self.assertEqual(next(args for name,args in calls if name=='PrintWindow'),(101,101,0))
        stretch=next(args for name,args in calls if name=='StretchBlt')
        self.assertEqual(stretch[5],101);self.assertNotEqual(stretch[5],100)
        self.assertEqual(sum(n=='ReleaseDC' for n,_ in calls),1)

class WorkerClosure(unittest.TestCase):
    def test_actual_disposable_child_is_reaped_after_timeout(self):
        import os
        import subprocess
        import sys
        import tempfile
        from pathlib import Path
        real_run=subprocess.run
        with tempfile.TemporaryDirectory() as root:
            pidfile=Path(root)/'pid'
            code="import os,time,pathlib; pathlib.Path("+repr(str(pidfile))+").write_text(str(os.getpid())); time.sleep(30)"
            def run(_argv, **kwargs):
                return real_run([sys.executable,'-I','-B','-c',code], **kwargs)
            with patch.object(bridge.subprocess,'run',run):
                with self.assertRaisesRegex(RuntimeError,'window_capture_timeout'):
                    bridge._capture_worker_call(window(),[0,0,100,50],1280)
            pid=int(pidfile.read_text())
            with self.assertRaises(ProcessLookupError): os.kill(pid,0)

if __name__ == '__main__': unittest.main()
