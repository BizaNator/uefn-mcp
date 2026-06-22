# Drop this in your UEFN project's Content/Python/init_unreal.py to auto-arm the
# uefn-mcp relay on editor Python startup. Edit the path to where you put uefn_pyrelay.py.
import os, runpy
_relay = os.environ.get("UEFN_PYRELAY", r"uefnmcp\uefn_pyrelay.py")
if os.path.exists(_relay):
    runpy.run_path(_relay)
