"""BMON-1242: inert capture contract; injected OS surfaces, never a desktop."""
import base64
import copy
import hashlib
import re
import unittest
from pathlib import Path
from unittest.mock import patch
import uefn_cu_bridge as bridge


# The literal real editor image name, not bridge.CAPTURE_TARGETS: a fixture that
# reuses the constant under test cannot catch a wrong constant.
UEFN_EXE = 'UnrealEditorFortnite-Win64-Shipping.exe'
MAIN_TITLE = 'Island - Unreal Editor for Fortnite'
ROOT = Path(__file__).resolve().parent.parent


def window(hwnd='101', pid=42, started='123', rect=None, owners=None):
    return dict(hwnd=hwnd, pid=pid, process_started=started,
                executable=UEFN_EXE, rect=list(rect or [-100, 50, 100, 50]), owner_chain=list(owners or []))


def painted(w, h):
    return (bytes([12, 34, 56, 255, 78, 90, 123, 255]) * ((w*h+1)//2))[:w*h*4]


class ExecutableNames(unittest.TestCase):
    def test_uefn_target_is_the_editor_image_every_launcher_uses(self):
        self.assertEqual(bridge.CAPTURE_TARGETS['uefn'], UEFN_EXE)
        self.assertEqual(bridge.CAPTURE_TARGETS['fortnite'], 'FortniteClient-Win64-Shipping.exe')
        for rel in ('client/setup.ps1', 'client/relaunch_editor.ps1', 'client/uefn-watchdog.cmd',
                    'src/editor-settings/service.js', 'src/window-capture.js'):
            names = set(re.findall(r'UnrealEditorFortnite[A-Za-z0-9-]*\.exe', (ROOT/rel).read_text(encoding='utf-8')))
            self.assertLessEqual(names, {UEFN_EXE}, rel)
        js = (ROOT/'src/editor-dialogs.js').read_text(encoding='utf-8')
        self.assertIn("EDITOR_PROCESS_NAME = '%s'" % UEFN_EXE[:-4], js)


class OwnerApprovedTargets(unittest.TestCase):
    # Literal image names (MJ26 owner list, 2026-11-16), not the constants under test.
    EXPECTED = {'obs': 'obs64.exe', 'p4v': 'p4v.exe', 'lore': 'lore-desktop.exe', 'vscode': 'Code.exe',
                'epic_launcher': 'EpicGamesLauncher.exe', 'explorer': 'explorer.exe'}

    def test_extra_targets_are_the_owner_list(self):
        for name, exe in self.EXPECTED.items():
            self.assertEqual(bridge.CAPTURE_TARGETS[name], exe)
        self.assertEqual(set(bridge.CAPTURE_TARGETS), {'uefn', 'fortnite', *self.EXPECTED})

    def test_js_and_python_target_maps_match(self):
        js = (ROOT/'src/window-capture.js').read_text(encoding='utf-8')
        for name, exe in self.EXPECTED.items():
            self.assertRegex(js, r"%s: '%s'" % (re.escape(name), re.escape(exe)))
        server = (ROOT/'src/server.js').read_text(encoding='utf-8')
        self.assertIn("z.enum(WINDOW_CAPTURE_TARGETS)", server)

    def test_shell_windows_are_never_targets(self):
        self.assertTrue({'Progman', 'WorkerW', 'Shell_TrayWnd', 'Shell_SecondaryTrayWnd'} <= bridge.SHELL_WINDOW_CLASSES)
        with patch.object(bridge, '_window_class', create=True, return_value='Shell_TrayWnd'):
            self.assertTrue(bridge._is_shell_window(1))
        with patch.object(bridge, '_window_class', create=True, return_value='CabinetWClass'):
            self.assertFalse(bridge._is_shell_window(1))


class Capture(unittest.TestCase):
    def setUp(self):
        self.w = window()
        self.calls = []
        self.context = []
        for name, value in {
            '_list_capture_windows': lambda target: [(copy.deepcopy(self.w), MAIN_TITLE)],
            '_capture_window_identity': lambda hwnd: copy.deepcopy(self.w),
            '_capture_window_pixels': self.pixels,
            'capture': lambda *a: self.fail('desktop capture forbidden'),
        }.items():
            p = patch.object(bridge, name, value, create=True); p.start(); self.context.append(p)
    def tearDown(self):
        for p in reversed(self.context): p.stop()
    def pixels(self, identity, roi, edge, timeout=None):
        self.calls.append((copy.deepcopy(identity), roi, edge, timeout))
        scale, w, h = bridge.window_capture_size(roi[2], roi[3], edge)
        return painted(w, h), w, h, scale, 'full_content'
    def run_capture(self, **req):
        return bridge._run_one(dict(cmd='window_screenshot', **req))
    def test_timed_editor_pins_process_and_rejects_locked_desktop_before_or_after_paint(self):
        selector = {key: self.w[key] for key in ('pid', 'process_started')}
        foreign = dict(self.w, hwnd='999', pid=self.w['pid'] + 1)
        with patch.object(bridge, '_WIN', True), patch.object(bridge, '_list_capture_windows',
                return_value=[(foreign, MAIN_TITLE), (self.w, MAIN_TITLE)]):
            with patch.object(bridge, 'desktop_problem', return_value=None, create=True):
                out = bridge._do_window_screenshot({'timed_editor': selector})
                self.assertTrue(out['timed_editor'])
                self.assertEqual(out['window']['hwnd'], self.w['hwnd'])
                with self.assertRaisesRegex(ValueError, 'window_missing'):
                    bridge._do_window_screenshot({'timed_editor': dict(selector, process_started='1')})
            with patch.object(bridge, 'desktop_problem', return_value='locked', create=True):
                with self.assertRaisesRegex(ValueError, 'timed_editor_desktop_unavailable'):
                    bridge._do_window_screenshot({'timed_editor': selector})
            self.assertEqual(len(self.calls), 1)
            with patch.object(bridge, 'desktop_problem', side_effect=[None, None, 'locked'], create=True):
                with self.assertRaisesRegex(ValueError, 'timed_editor_desktop_unavailable'):
                    bridge._do_window_screenshot({'timed_editor': selector})
            self.assertEqual(len(self.calls), 2)

    def test_legacy_screenshot_refuses_before_desktop_capture(self):
        with patch.object(bridge, '_WIN', True), patch.object(bridge, 'desktop_problem', lambda: None, create=True):
            result = bridge._run_one({'cmd':'screenshot','monitor':'all'})
        self.assertFalse(result['ok']); self.assertIn('scoped_capture_required', result['error'])
    def test_console_app_windows_are_exact_targets_and_keep_click_coordinates_scoped(self):
        apps = [
            ('xbox', 'XboxPcApp.exe', 'Microsoft.GamingApp_8wekyb3d8bbwe'),
            ('xbox', 'XboxPcAppCE.exe', 'Microsoft.GamingApp_8wekyb3d8bbwe'),
        ]
        for target, image, package in apps:
            with self.subTest(target=target, image=image):
                self.w.update(executable=image, window_class='FixtureApp', cloaked=False)
                self.w['package_family'] = package
                out = bridge._do_window_screenshot({'target': target})
                self.assertEqual(out['window'], self.w)
                self.assertEqual(out['backend'], 'printwindow')
                self.assertNotIn('capture_only', out)
                bridge._point({'shot': out['shot'], 'x': 0, 'y': 0})

    def test_xbox_frame_host_requires_distinct_packaged_child(self):
        child = dict(hwnd='211', pid=43, process_started='456', executable='XboxPcApp.exe',
                     package_family='Microsoft.GamingApp_8wekyb3d8bbwe')
        self.w.update(executable='ApplicationFrameHost.exe', window_class='ApplicationFrameWindow',
                      cloaked=False, hosted_app=child)
        selector = {key: self.w[key] for key in ('hwnd', 'pid', 'process_started')}
        out = bridge._do_window_screenshot({'target': 'xbox', 'window': selector})
        self.assertEqual(out['window']['hosted_app'], child)
        self.assertNotIn('capture_only', out)
        bridge._point({'shot': out['shot'], 'x': 0, 'y': 0})
        for wrong in [dict(child, package_family='Other.App'), dict(child, executable='Other.exe'),
                      dict(child, pid=self.w['pid']), dict(child, hwnd=self.w['hwnd'])]:
            self.w['hosted_app'] = wrong
            with self.assertRaisesRegex(ValueError, 'window_target_mismatch'):
                bridge._do_window_screenshot({'target': 'xbox', 'window': selector})
        self.w['hosted_app'] = child

        def replace(*args):
            pixels = self.pixels(*args)
            self.w['hosted_app'] = dict(child, process_started='789')
            return pixels

        with patch.object(bridge, '_capture_window_pixels', replace):
            with self.assertRaisesRegex(ValueError, 'window_identity_changed'):
                bridge._do_window_screenshot({'target': 'xbox', 'window': selector})

    def test_unverified_console_installations_are_disabled_before_capture(self):
        for target, image in [('ps_remote_play', 'RemotePlay.exe'), ('chiaki', 'chiaki.exe')]:
            with self.subTest(target=target):
                self.w.update(executable=image, window_class='FixtureApp', cloaked=False)
                with self.assertRaisesRegex(ValueError, 'console_capture_target_unverified'):
                    bridge._do_window_screenshot({'target': target})
                self.assertIsNone(bridge._capture_target(self.w))
        self.assertEqual(self.calls, [])

    def test_console_capture_denies_wrong_app_package_hidden_shell_and_stale_selector(self):
        base = dict(self.w, executable='XboxPcApp.exe', window_class='FixtureApp', cloaked=False,
                    package_family='Microsoft.GamingApp_8wekyb3d8bbwe')
        selector = {'hwnd': '101', 'pid': 42, 'process_started': '123'}
        cases = [
            ({'executable': 'msedge.exe'}, 'window_target_mismatch'),
            ({'executable': 'ApplicationFrameHost.exe'}, 'window_target_mismatch'),
            ({'package_family': 'Fixture.Unrelated'}, 'window_target_mismatch'),
            ({'cloaked': True}, 'window_target_mismatch'),
            ({'window_class': 'ApplicationFrameWindow'}, 'window_target_mismatch'),
            ({'owner_chain': ['500']}, 'window_target_mismatch'),
            ({'process_started': '456'}, 'window_identity_changed'),
        ]
        for fields, error in cases:
            with self.subTest(fields=fields):
                self.w = dict(base, **fields)
                with self.assertRaisesRegex(ValueError, error):
                    bridge._do_window_screenshot({'target': 'xbox', 'window': selector})
        with self.assertRaisesRegex(ValueError, 'window_capture_requires_full_identity'):
            bridge._do_window_screenshot({'target': 'xbox', 'window': {'hwnd': '101'}})
        self.assertEqual(self.calls, [])

    def test_console_capture_discards_pixels_when_target_is_replaced(self):
        self.w.update(executable='XboxPcApp.exe', window_class='FixtureApp', cloaked=False,
                      package_family='Microsoft.GamingApp_8wekyb3d8bbwe')

        def replaced(*args):
            pixels = self.pixels(*args)
            self.w['process_started'] = '999'
            return pixels

        with patch.object(bridge, '_capture_window_pixels', replaced):
            with self.assertRaisesRegex(ValueError, 'window_identity_changed'):
                bridge._do_window_screenshot({'target': 'xbox'})

    def test_exact_default_is_bounded_and_has_pixels_digest_and_identity(self):
        with patch.object(bridge, '_WIN', True), patch.object(bridge, 'desktop_problem', lambda: None, create=True): out=self.run_capture()
        self.assertTrue(out['ok'], out)
        self.assertEqual(out['target'], 'uefn'); self.assertEqual(out['window'], self.w)
        self.assertEqual(out['backend'], 'printwindow'); self.assertEqual(out['capture_version'], 1)
        self.assertEqual(out['sha256'], hashlib.sha256(base64.b64decode(out['base64'])).hexdigest())
        self.assertEqual(out['origin'], [-100, 50]); self.assertEqual(self.calls[0][2], 1280)
        self.assertEqual(out['print_mode'], 'full_content'); self.assertEqual(out['dialogs'], [])
        self.assertEqual(self.calls[0][3], bridge.CAPTURE_TIMEOUT_S)
    def test_title_and_its_uniqueness_are_reported_for_a_title_bound_recorder(self):
        other = window('102', 43)
        cases = [([(copy.deepcopy(self.w), MAIN_TITLE)], MAIN_TITLE, True),
                 ([(copy.deepcopy(self.w), MAIN_TITLE), (other, MAIN_TITLE)], MAIN_TITLE, False),
                 ([(copy.deepcopy(self.w), MAIN_TITLE), (other, 'Message Log')], MAIN_TITLE, True),
                 ([(copy.deepcopy(self.w), '')], None, False),
                 ([(other, 'Message Log')], None, False)]
        for listed, title, unique in cases:
            with patch.object(bridge, '_list_capture_windows', lambda target, listed=listed: listed, create=True), patch.object(bridge, '_WIN', True), patch.object(bridge, 'desktop_problem', lambda: None, create=True):
                out = self.run_capture(window={'hwnd': self.w['hwnd'], 'pid': self.w['pid']})
            self.assertTrue(out['ok'], out)
            self.assertEqual((out['title'], out['title_unique']), (title, unique), listed)
    def test_ambiguity_refuses_without_capture(self):
        # Two editor processes, both main-titled or both untitled: refuse.
        for pair in ([(window(), MAIN_TITLE), (window('102', 43), MAIN_TITLE)],
                     [(window(), ''), (window('102', 43), '')]):
            with patch.object(bridge, '_list_capture_windows', lambda target, pair=pair: pair, create=True), patch.object(bridge, '_WIN', True), patch.object(bridge, 'desktop_problem', lambda: None, create=True): out=self.run_capture()
            self.assertFalse(out['ok']); self.assertIn('window_ambiguous', out['error']); self.assertEqual(self.calls, [])
    def test_unowned_dialog_does_not_block_default_capture_and_is_reported(self):
        dialog = window('202', rect=[300, 300, 640, 200])
        owned = window('203', rect=[400, 400, 300, 120], owners=['101'])
        listed = [(dialog, 'Message Log'), (copy.deepcopy(self.w), MAIN_TITLE), (owned, 'Save Content')]
        with patch.object(bridge, '_list_capture_windows', lambda target: listed, create=True), patch.object(bridge, '_WIN', True), patch.object(bridge, 'desktop_problem', lambda: None, create=True): out=self.run_capture()
        self.assertTrue(out['ok'], out); self.assertEqual(out['window']['hwnd'], '101')
        self.assertEqual([(d['hwnd'], d['owned'], d['title']) for d in out['dialogs']],
                         [('202', False, 'Message Log'), ('203', True, 'Save Content')])
        self.assertEqual(out['dialogs'][1]['selector'], {'hwnd': '203', 'pid': 42, 'process_started': '123'})
    def test_untitled_single_process_prefers_strictly_largest_window(self):
        big, small = window('101', rect=[0, 0, 2000, 1000]), window('202', rect=[0, 0, 600, 200])
        for w in (big, small): w['executable'] = 'FortniteClient-Win64-Shipping.exe'
        self.w = big
        with patch.object(bridge, '_list_capture_windows', lambda target: [(small, ''), (copy.deepcopy(big), '')], create=True), patch.object(bridge, '_WIN', True), patch.object(bridge, 'desktop_problem', lambda: None, create=True): out=self.run_capture(target='fortnite')
        self.assertTrue(out['ok'], out); self.assertEqual(out['window']['hwnd'], '101'); self.assertEqual(out['target'], 'fortnite')
        self.assertEqual([d['hwnd'] for d in out['dialogs']], ['202'])
    def test_owned_only_windows_are_missing_not_captured(self):
        owned = window('203', owners=['999'])
        with patch.object(bridge, '_list_capture_windows', lambda target: [(owned, 'Save Content')], create=True), patch.object(bridge, '_WIN', True), patch.object(bridge, 'desktop_problem', lambda: None, create=True): out=self.run_capture()
        self.assertFalse(out['ok']); self.assertIn('window_missing', out['error']); self.assertEqual(self.calls, [])
    def test_dialog_hwnd_from_get_editor_dialogs_is_an_exact_selector(self):
        # get_editor_dialogs returns hwnd (and pid) but not process_started.
        self.w = window('203', rect=[400, 400, 300, 120], owners=['101'])
        with patch.object(bridge, '_WIN', True), patch.object(bridge, 'desktop_problem', lambda: None, create=True):
            out=self.run_capture(window={'hwnd':'203'})
            self.assertTrue(out['ok'], out); self.assertEqual(out['window']['owner_chain'], ['101'])
            out=self.run_capture(window={'hwnd':'203','pid':42})
            self.assertTrue(out['ok'], out)
            out=self.run_capture(window={'hwnd':'203','pid':43})
            self.assertFalse(out['ok']); self.assertIn('window_identity_changed', out['error'])
            for bad in ({'pid':42}, {'hwnd':203}, {'hwnd':'203','title':'x'}):
                out=self.run_capture(window=bad); self.assertFalse(out['ok'], bad)
    def test_free_max_edge_keeps_both_sides_in_jev_range(self):
        self.w = window(rect=[0, 0, 3840, 2160])
        with patch.object(bridge, '_WIN', True), patch.object(bridge, 'desktop_problem', lambda: None, create=True):
            for edge, size in ((1568, (1568, 882)), (5000, (1568, 882)), (700, (700, 394)), (100, (498, 280)), (300, (498, 280))):
                out=self.run_capture(max_edge=edge); self.assertTrue(out['ok'], out)
                self.assertEqual((out['width'], out['height']), size, edge)
        for w, h in ((100, 50), (3840, 2160), (300, 120), (1280, 5), (1, 1), (5000, 4000)):
            for edge in (280, 700, 1280, 1568):
                scale, ow, oh = bridge.window_capture_size(w, h, edge)
                self.assertLessEqual(max(ow, oh), 1568, (w, h, edge))
                if max(w, h) * 280 <= min(w, h) * 1568:  # aspect allows it
                    self.assertGreaterEqual(min(ow, oh), 280, (w, h, edge))
    def test_capture_timeout_is_configurable_and_bounded(self):
        with patch.object(bridge, '_WIN', True), patch.object(bridge, 'desktop_problem', lambda: None, create=True):
            out=self.run_capture(capture_timeout=12); self.assertTrue(out['ok'], out); self.assertEqual(self.calls[-1][3], 12)
            n=len(self.calls)
            for bad in (0, 31, '8', None):
                out=self.run_capture(capture_timeout=bad); self.assertFalse(out['ok'], bad)
            self.assertEqual(len(self.calls), n)
        self.assertEqual(bridge.CAPTURE_TIMEOUT_S, 8.0)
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
            for req in [{'monitor':'all'},{'region':[0,0,20,20]},{'target':'active'},{'max_edge':0},{'max_edge':999999},{'roi':[0,0,5,5]},{'window':{'hwnd':101}},{'window':{'pid':42}},{'capture_timeout':0}]:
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
            scale, w, h = bridge.window_capture_size(100, 50, 1280)
            dark = bytes([3, 9, 6, 255, 0, 0, 0, 255]) * (w*h//2)          # near-black, not all-zero
            grey = bytes([128, 128, 128, 255, 130, 129, 128, 255]) * (w*h//2)  # one flat fill
            frame = bytearray(dark)  # black GPU viewport inside a thin painted frame row
            frame[:w*4] = painted(w, 1)
            for blank in (b'\0'*w*h*4, dark, grey, bytes(frame)):
                with patch.object(bridge, '_capture_window_pixels', return_value=(blank,w,h,scale,'full_content'), create=True): out=self.run_capture()
                self.assertFalse(out['ok']); self.assertIn('window_capture_blank',out['error']); self.assertNotIn('base64',out)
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
            self.assertEqual(kwargs['timeout'], bridge.CAPTURE_TIMEOUT_S)
            req=json.loads(kwargs['input'])
            self.assertEqual(req['window'], window())
            self.assertEqual(req['roi'], [0,0,100,50])
            return SimpleNamespace(returncode=0, stdout=json.dumps({'ok':False,'error':'window_capture_failed'}).encode(), stderr=b'')
        with patch.object(bridge.subprocess, 'run', run):
            with self.assertRaisesRegex(RuntimeError, 'window_capture_failed'):
                call(window(), [0,0,100,50], 1280)
        def run_ok(argv, **kwargs):
            self.assertEqual(kwargs['timeout'], 12)
            scale, w, h = bridge.window_capture_size(100, 50, 1280)
            return SimpleNamespace(returncode=0, stderr=b'', stdout=json.dumps({'ok':True,'scale':scale,'width':w,'height':h,
                'print_mode':'legacy','pixels':base64.b64encode(painted(w, h)).decode()}).encode())
        with patch.object(bridge.subprocess, 'run', run_ok):
            self.assertEqual(call(window(), [0,0,100,50], 1280, 12)[4], 'legacy')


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
        def dib(*args):
            n=args[3]*(args[3]*2)  # rows * (width = 2 * rows for a 2:1 window)
            ctypes.memmove(args[4], bytes([1,2,3,255])*n, n*4); return args[3]
        ns={'ctypes':ctypes,'window_capture_size':bridge.window_capture_size,'PW_RENDERFULLCONTENT':bridge.PW_RENDERFULLCONTENT,'BITMAPINFOHEADER':Header,
            'GetDC':record('GetDC',100),'CreateCompatibleDC':lambda *_:next(dc),'CreateCompatibleBitmap':lambda *_:next(bmp),
            'SelectObject':record('SelectObject',999),'PatBlt':record('PatBlt'),'PrintWindow':record('PrintWindow'),
            'SetStretchBltMode':record('SetStretchBltMode'),'SetBrushOrgEx':record('SetBrushOrgEx'),
            'StretchBlt':record('StretchBlt'),'GetDIBits':dib,'DeleteObject':record('DeleteObject'),
            'DeleteDC':record('DeleteDC'),'ReleaseDC':record('ReleaseDC')}
        fn=self.load('_capture_window_pixels_native',ns)
        out=fn(window(rect=[0,0,1000,500]),[0,0,1000,500],1280)
        self.assertEqual(out[1:3],(1000,500)); self.assertEqual(out[4],'full_content')
        names=[c[0] for c in calls]
        self.assertIn('PatBlt',names,'unpainted bitmap must not contain stale GDI pixels')
        self.assertLess(names.index('PatBlt'),names.index('PrintWindow'))
        # GPU-rendered UEFN / Fortnite surfaces need PW_RENDERFULLCONTENT (0x2).
        self.assertEqual(next(args for name,args in calls if name=='PrintWindow'),(101,101,2))
        stretch=next(args for name,args in calls if name=='StretchBlt')
        self.assertEqual(stretch[5],101);self.assertNotEqual(stretch[5],100)
        self.assertEqual(sum(n=='ReleaseDC' for n,_ in calls),1)
        # A PrintWindow that rejects the flag falls back to legacy, re-clearing first.
        calls.clear(); dc=iter([111,112]); bmp=iter([211,212]); modes=[]
        def print_window(*args):
            calls.append(('PrintWindow',args)); modes.append(args[2]); return 0 if args[2]==2 else 1
        ns.update(PrintWindow=print_window,CreateCompatibleDC=lambda *_:next(dc),CreateCompatibleBitmap=lambda *_:next(bmp))
        fn=self.load('_capture_window_pixels_native',ns)
        out=fn(window(rect=[0,0,1000,500]),[0,0,1000,500],1280)
        self.assertEqual(out[4],'legacy'); self.assertEqual(modes,[2,0])
        names=[c[0] for c in calls]
        self.assertLess(names.index('PatBlt',names.index('PrintWindow')),len(names))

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


class VideoCapture(unittest.TestCase):
    def setUp(self):
        self.identity = window(rect=[0, 0, 640, 360])
        self.request = {"target": "uefn", "window": {key: self.identity[key] for key in ("hwnd", "pid", "process_started")},
                        "width": 640, "height": 360, "seconds": 2}
        self.frames = []
        self.now = 0

    def sleep(self, delay):
        self.now += delay

    def write(self, pixels):
        self.frames.append(len(pixels))

    def flush(self):
        pass

    def test_streams_the_exact_window_at_bounded_frame_count(self):
        pixels = bytes(640 * 360 * 4)
        with patch.object(bridge, '_capture_window_identity', return_value=self.identity, create=True), \
             patch.object(bridge, '_capture_window_pixels_native', return_value=(pixels, 640, 360, 1, 'full_content'), create=True) as paint:
            bridge._record_window_frames(self.request, self, lambda: self.now, self.sleep)
        self.assertEqual(self.frames, [len(pixels)] * 60)
        self.assertEqual(paint.call_count, 60)
        paint.assert_called_with(self.identity, [0, 0, 640, 360], bridge.CAPTURE_DEFAULT_EDGE)
        self.assertAlmostEqual(self.now, 59 / 30)

    def test_process_change_before_frame_write_refuses(self):
        other = dict(self.identity, process_started='124')
        with patch.object(bridge, '_capture_window_identity', side_effect=[self.identity, self.identity, other], create=True), \
             patch.object(bridge, '_capture_window_pixels_native', return_value=(b'', 640, 360, 1, 'full_content'), create=True):
            with self.assertRaisesRegex(ValueError, 'window_identity_changed'):
                bridge._record_window_frames(self.request, self)
        self.assertEqual(self.frames, [])

    def test_slower_frames_preserve_media_wall_time(self):
        pixels = bytes(640 * 360 * 4)
        def paint(*_):
            self.now += 0.05
            return pixels, 640, 360, 1, 'full_content'
        with patch.object(bridge, '_capture_window_identity', return_value=self.identity, create=True), \
             patch.object(bridge, '_capture_window_pixels_native', side_effect=paint, create=True) as calls:
            bridge._record_window_frames(self.request, self, lambda: self.now, self.sleep)
        self.assertEqual(len(self.frames), 60)
        self.assertLess(calls.call_count, 60)
        self.assertLess(self.now, 2.1)

    def test_video_selector_requires_all_identity_pins(self):
        del self.request['window']['pid']
        with patch.object(bridge, '_capture_window_identity', side_effect=AssertionError('unexpected OS capture'), create=True):
            with self.assertRaisesRegex(ValueError, 'invalid_video_target'):
                bridge._record_window_frames(self.request, self)

if __name__ == '__main__': unittest.main()
