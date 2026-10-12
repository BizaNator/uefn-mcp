# Running uefn-mcp against a REMOTE UEFN editor (SSH tunnel)

**Default is local** (agent + editor on the same box, all channels on `127.0.0.1`). This doc is
for the other case: the **agent / uefn-mcp node process runs on one host (e.g. a Linux agent host) and the
UEFN editor runs on another (e.g. a Windows workstation)**. It works today with no code changes — the three
channels are all host-configurable via env vars, and an SSH local-forward defeats UEFN's
loopback-only Verse Workflow Server.

## The three channels

| Channel | Port | Server runs on | Client env var |
|---|---|---|---|
| Verse Workflow Server (compile/push) | 1962 | the editor host (Epic's own, **loopback-only**) | `VERSE_WORKFLOW_HOST` / `VERSE_WORKFLOW_PORT` |
| In-editor Python relay (`uefn_pyrelay.py`) | 8765 | the editor host | `UEFN_RELAY_HOST` / `UEFN_RELAY_PORT` |
| Computer-Use bridge (`uefn_cu_bridge.py`) | 8766 | the editor host's **interactive desktop** | `CU_BRIDGE_HOST` / `CU_BRIDGE_PORT` |

## Why an SSH tunnel (not just pointing the env vars at the LAN IP)

UEFN's `:1962` Verse Workflow Server is **Epic's**, and it binds to `127.0.0.1` only — you cannot
make it listen on the LAN. An SSH **local-forward** solves this: the forwarded connection arrives
at the editor host *as `127.0.0.1`*, which Epic's server accepts. Forward all three ports the same
way for a uniform setup.

## Setup (agent host, e.g. a Linux box → editor host, e.g. a Windows workstation)

```bash
# 1. One SSH command forwards all three ports. Local (agent-side) ports -> editor host's loopback.
ssh -N \
  -L 1962:127.0.0.1:1962 \
  -L 8765:127.0.0.1:8765 \
  -L 8766:127.0.0.1:8766 \
  <user>@<editor-host>          # e.g. dev@workstation
# add -o ServerAliveInterval=15 -o ServerAliveCountMax=3 so a dropped tunnel is detected fast;
# wrap in autossh for auto-reconnect if this is long-lived.

# 2. Point uefn-mcp at the tunneled (now-local) ports. Because the tunnel presents on the agent
#    host's own 127.0.0.1, the DEFAULT env values already work — you only set these if you
#    forwarded to different local ports:
export VERSE_WORKFLOW_HOST=127.0.0.1   # (default)
export UEFN_RELAY_HOST=127.0.0.1       # (default)
export CU_BRIDGE_HOST=127.0.0.1        # (default)
```

If instead you bind OUR relays (`:8765`/`:8766`, which are ours, not Epic's) to the LAN and skip
the tunnel for those, set `UEFN_RELAY_HOST` / `CU_BRIDGE_HOST` to the editor host's LAN IP. `:1962`
still needs the tunnel (Epic's, loopback-only).

## What works remotely

- ✅ **`compile_project`, `get_build_status`, `push_verse_changes`** (`:1962`) — full compile loop.
- ✅ **`run_editor_python`** and everything built on it (`:8765`) — enumerate/place/destroy actors,
  reload level, GC, scene graph. **This is ~95% of editor automation.**
- ✅ **`cu_screenshot` / `cu_click` / `cu_hotkey`** (`:8766`) — the bridge injects OS input on the
  **editor host's desktop**, which is exactly what you want. So even **playtest launch (Alt+P via
  `cu_hotkey`)** works from the remote agent.
- ✅ **Log parsing / verdicts** — the parser reads the editor log file; if the agent is remote,
  point it at a share/synced copy, or run the log-reading tools over the same SSH host.

## Caveats (the "network pain" to weigh vs running local)

- The tunnel is a **new failure mode**: it drops, needs `ServerAliveInterval` + autossh; a drop
  mid-operation loses the editor. Local sockets don't have this.
- The bridge must have been started **from that desktop** (the editor's `init_unreal.py` does it). A
  bridge launched from the SSH session itself is in session 0, has no desktop, and now exits
  instead of holding the port.
- `cu_*` still needs the editor host's **desktop present, unlocked, editor foreground** — same as
  local; the tunnel doesn't change that. A forwarded `:8766` is not enough — check
  `client_status.cuBridge.usable`; when reading coords off `cu_screenshot`, pass the returned `shot`.
- The `:8765` relay is a **file-drop** relay under the hood — over a tunnel the socket handshake is
  fine, but if you relocated the drop FOLDER to a network share, watch added latency.
- Editor restarts on the editor host don't kill a co-located agent, so "move the agent off the
  editor box to avoid restart churn" buys less isolation than it sounds — the agent survives editor
  churn either way. Prefer **local execution + AgentComms for fleet coordination**; treat this
  tunnel as plan B.

## Code status

All three clients honor their host env vars (`config.js` + each client). `verse-workflow-client.js`
self-defaults to `VERSE_WORKFLOW_HOST` as of 2026-07-24 (belt-and-suspenders — it worked before via
`index.js` passing `CONFIG.verseWorkflow`, now it's robust even if constructed bare). No further
code change is needed to run remotely — set the env / tunnel and go.
