//! Live view inside the app: picks up the offer the client leaves, shows the bar at the top of the
//! screen, runs the session (`live_session.rs`) and puts the owner's switches in charge of it.
//!
//! Rules kept here: no session without the bar on screen; the "Allow live view" switch, a Stop at
//! the PC and the PC's privacy pause each end a session at once; the viewer's mouse and keyboard
//! follow the PC's "Allow remote open, close and sync" switch.

#![cfg_attr(not(windows), allow(dead_code, unused_imports))]

use std::time::{Duration, Instant};

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::{client, refresh, State};

/// Stop at the PC keeps live view closed this long, then it is allowed again on its own.
pub const STOP_FOR_MS: i64 = 15 * 60_000;
const BAR: (f64, f64) = (460.0, 46.0);

/// What the app knows about live view right now.
#[derive(Clone, Default, Serialize)]
pub struct LiveState {
    /// A session is open.
    pub active: bool,
    /// Who is watching, in one line.
    pub words: String,
    /// Stop was pressed at the PC: live view stays closed until then.
    pub stopped_until: Option<i64>,
    #[serde(skip)]
    pub stop: bool,
    #[serde(skip)]
    bar_heartbeat: Option<Instant>,
    #[serde(skip)]
    pub revision: u64,
}

/// Only the app's own bundled pages may ask for this.
fn local_window(window: &WebviewWindow, labels: &[&str]) -> Result<(), String> {
    let url = window.url().map_err(|_| "app_only")?;
    let local = matches!((url.scheme(), url.host_str()),
        ("tauri", Some("localhost")) | ("http", Some("tauri.localhost")) | ("https", Some("tauri.localhost")));
    if local && labels.contains(&window.label()) { Ok(()) } else { Err("app_only".into()) }
}

fn bar_view(app: &AppHandle) -> Value {
    let state = app.state::<State>();
    let shared = state.lock().unwrap();
    json!({ "active": shared.live.active, "words": shared.live.words })
}

#[tauri::command]
pub fn get_live(app: AppHandle, window: WebviewWindow) -> Result<Value, String> {
    eprintln!("fixture: get_live invoked");
    local_window(&window, &["live"])?;
    if window.url().map_err(|_| "app_only")?.path() != "/live.html" {
        eprintln!("fixture: get_live rejected its local route");
        return Err("app_only".into());
    }
    app.state::<State>().lock().unwrap().live.bar_heartbeat = Some(Instant::now());
    Ok(bar_view(&app))
}

/// Stop, from the bar or the settings window: ends the session and keeps live view closed for a while.
#[tauri::command]
pub fn stop_live_view(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    local_window(&window, &["live", "settings"])?;
    stop(&app);
    Ok(())
}

pub fn stop(app: &AppHandle) {
    {
        let state = app.state::<State>();
        let mut shared = state.lock().unwrap();
        shared.live.stop = true;
        shared.live.revision = shared.live.revision.wrapping_add(1);
        shared.live.stopped_until = Some(client::now_ms() + STOP_FOR_MS);
    }
    if let Some(window) = app.get_webview_window("live") {
        let _ = window.hide();
    }
    refresh(app);
}

/// "Allow again now" in the settings window.
#[tauri::command]
pub fn resume_live_view(app: AppHandle, window: WebviewWindow) -> Result<Value, String> {
    local_window(&window, &["settings"])?;
    app.state::<State>().lock().unwrap().live.stopped_until = None;
    refresh(&app);
    Ok(crate::snapshot(&app))
}

/// The bar at the top of the screen: who is watching, and Stop. Always on top, never focused.
fn show_bar(app: &AppHandle) -> bool {
    if app.get_webview_window("live").is_some() { return false; }
    let built = WebviewWindowBuilder::new(app, "live", WebviewUrl::App("live.html".into()))
        .title("UEFNMCP live view")
        .inner_size(BAR.0, BAR.1)
        .decorations(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .build();
    let Ok(window) = built else { return false };
    let Ok(Some(monitor)) = window.primary_monitor() else { return false };
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    if (area.size.width as f64) < BAR.0 * scale || (area.size.height as f64) < BAR.1 * scale {
        return false;
    }
    let left = area.position.x as f64 + (area.size.width as f64 - BAR.0 * scale) / 2.0;
    window.set_position(tauri::PhysicalPosition::new(left.round() as i32, area.position.y)).is_ok()
        && window.show().is_ok()
}

fn hide_bar(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("live") {
        let _ = window.destroy();
    }
}

#[cfg(windows)]
fn set_words(app: &AppHandle, words: String) {
    app.state::<State>().lock().unwrap().live.words = words;
    let _ = app.emit_to("live", "live", bar_view(app));
}

pub(crate) fn revokes_live(pending: &client::Pending) -> bool {
    match pending.field.as_str() {
        "paused_until" => pending.value.is_i64(),
        "remote_commands" | "stills" => pending.value == Value::Bool(false),
        _ => false,
    }
}

/// What the owner allows at this moment.
#[cfg(windows)]
fn policy(app: &AppHandle, revision: u64, require_bar: bool) -> crate::live_session::Policy {
    use crate::live_session::Policy;
    let state = app.state::<State>();
    let mut shared = state.lock().unwrap();
    let now = client::now_ms();
    if shared.live.stopped_until.is_some_and(|until| until <= now) {
        shared.live.stopped_until = None;
    }
    let published = shared.client.read_state();
    let privacy = published.as_ref().and_then(|value| value.get("privacy"));
    let paused = privacy.and_then(|p| p.get("paused_until")).and_then(Value::as_i64).is_some_and(|until| until > now);
    let pending = shared.pending.as_ref().is_some_and(revokes_live);
    let stills = privacy.and_then(|p| p.get("stills")).and_then(Value::as_bool) == Some(true);
    let online = published.as_ref().and_then(|p| p.get("status")).and_then(Value::as_str) == Some("ok");
    let end = if shared.quitting || shared.live.stop || shared.live.revision != revision {
        Some("stopped_at_pc")
    } else if !shared.settings.live_view {
        Some("off_at_pc")
    } else if shared.live.stopped_until.is_some() || paused || pending || !stills || !online || shared.client.status() != "running" {
        Some("paused_at_pc")
    } else {
        None
    };
    let input = privacy.and_then(|p| p.get("remote_commands")).and_then(Value::as_bool).unwrap_or(false);
    let recent_bar = shared.live.bar_heartbeat.is_some_and(|time| time.elapsed() <= Duration::from_secs(1));
    drop(shared);
    let end = end.or_else(|| {
        if !require_bar { return None; }
        let visible = bar_visible(app);
        eprintln!("fixture: bar heartbeat={recent_bar} actual_visibility={visible}");
        (!recent_bar || !visible).then_some("bar_unavailable")
    });
    Policy { end, input: end.is_none() && input }
}

#[cfg(windows)]
fn bar_visible(app: &AppHandle) -> bool {
    use windows_sys::Win32::Foundation::{POINT, RECT};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetWindowRect, IsChild, WindowFromPoint};

    let Some(window) = app.get_webview_window("live") else { return false };
    if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(true) { return false; }
    let Ok(hwnd) = window.hwnd() else { return false };
    let hwnd = hwnd.0 as _;
    let mut rect = RECT { left: 0, top: 0, right: 0, bottom: 0 };
    if unsafe { GetWindowRect(hwnd, &mut rect) } == 0 || rect.right <= rect.left || rect.bottom <= rect.top {
        return false;
    }
    // The bundled bar puts Stop at the right. Do not keep a session if another window covers it.
    let hit = unsafe { WindowFromPoint(POINT {
        x: rect.right - ((rect.right - rect.left) / 12).max(1),
        y: rect.top + (rect.bottom - rect.top) / 2,
    }) };
    hit == hwnd || unsafe { IsChild(hwnd, hit) != 0 }
}

#[cfg(windows)]
struct RelayIo {
    stream: std::net::TcpStream,
    deadline: Option<Instant>,
}

#[cfg(windows)]
impl RelayIo {
    fn timeout(&self, regular: Duration) -> std::io::Result<Duration> {
        match self.deadline {
            Some(deadline) => deadline.checked_duration_since(Instant::now())
                .filter(|left| !left.is_zero())
                .ok_or_else(|| std::io::Error::from(std::io::ErrorKind::TimedOut)),
            None => Ok(regular),
        }
    }
}

#[cfg(windows)]
impl std::io::Read for RelayIo {
    fn read(&mut self, bytes: &mut [u8]) -> std::io::Result<usize> {
        self.stream.set_read_timeout(Some(self.timeout(Duration::from_millis(15))?))?;
        std::io::Read::read(&mut self.stream, bytes)
    }
}

#[cfg(windows)]
impl std::io::Write for RelayIo {
    fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
        self.stream.set_write_timeout(Some(self.timeout(Duration::from_millis(150))?))?;
        std::io::Write::write(&mut self.stream, bytes)
    }

    fn flush(&mut self) -> std::io::Result<()> { std::io::Write::flush(&mut self.stream) }
}

#[cfg(windows)]
fn connect(address: &str, ticket: &str) -> Result<tungstenite::WebSocket<tungstenite::stream::MaybeTlsStream<RelayIo>>, &'static str> {
    use std::net::{TcpStream, ToSocketAddrs};
    use tungstenite::stream::MaybeTlsStream;

    let url = tauri::Url::parse(address).map_err(|_| "bad_offer")?;
    if url.scheme() != "wss" || url.host_str() != Some("uefnmcp.com") || url.port().is_some()
        || !url.username().is_empty() || url.password().is_some() || url.path() != "/mcp-api/machines/live/pc" {
        return Err("bad_offer");
    }
    let deadline = Instant::now() + Duration::from_secs(5);
    let addresses = ("uefnmcp.com", 443).to_socket_addrs().map_err(|_| "connection_failed")?;
    let stream = addresses.take(4).find_map(|candidate| {
        let left = deadline.checked_duration_since(Instant::now())?;
        TcpStream::connect_timeout(&candidate, left).ok()
    }).ok_or("connection_failed")?;

    let _ = rustls::crypto::ring::default_provider().install_default();
    let request = tungstenite::client::ClientRequestBuilder::new(address.parse().map_err(|_| "bad_offer")?)
        .with_sub_protocol(crate::live_session::PROTOCOL)
        .with_sub_protocol(ticket);
    let config = tungstenite::protocol::WebSocketConfig::default()
        .max_message_size(Some(8 * 1024))
        .max_frame_size(Some(8 * 1024));
    // This upgrades the connected stream once. An HTTP redirect never receives the ticket.
    let (mut socket, response) = tungstenite::client_tls_with_config(request, RelayIo { stream, deadline: Some(deadline) }, Some(config), None)
        .map_err(|_| "connection_failed")?;
    if response.headers().get("sec-websocket-protocol").and_then(|v| v.to_str().ok()) != Some(crate::live_session::PROTOCOL) {
        return Err("protocol_unverified");
    }
    let MaybeTlsStream::Rustls(stream) = socket.get_mut() else { return Err("connection_failed") };
    stream.sock.deadline = None;
    Ok(socket)
}

/// One offer, start to end.
#[cfg(windows)]
fn serve(app: &AppHandle, offer: crate::live_session::Offer) -> &'static str {
    let address = match offer.address(client::now_ms()) {
        Ok(address) => address,
        Err(reason) => return reason,
    };
    let revision = {
        let state = app.state::<State>();
        let mut shared = state.lock().unwrap();
        shared.live.stop = false;
        shared.live.bar_heartbeat = None;
        shared.live.revision
    };
    if let Some(reason) = policy(app, revision, false).end {
        return reason;
    }
    let mut socket = match connect(&address, &offer.ticket) {
        Ok(socket) => socket,
        Err(reason) => return reason,
    };
    let reason = serve_connected(app, revision, &mut socket, &mut crate::live_win::WinScreen::default());
    {
        let state = app.state::<State>();
        let mut shared = state.lock().unwrap();
        shared.live.active = false;
        shared.live.bar_heartbeat = None;
        shared.live.words.clear();
    }
    hide_bar(app);
    refresh(app);
    reason
}

/// Run only after an authorized socket and the bundled Stop bar are both ready.
#[cfg(windows)]
pub(crate) fn serve_connected<S: std::io::Read + std::io::Write>(
    app: &AppHandle,
    revision: u64,
    socket: &mut tungstenite::WebSocket<S>,
    screen: &mut dyn crate::live_session::Screen,
) -> &'static str {
    if let Some(reason) = policy(app, revision, false).end { return reason; }
    {
        let state = app.state::<State>();
        let mut shared = state.lock().unwrap();
        shared.live.words = crate::live_session::Watching::default().words();
    }
    if !show_bar(app) { return "bar_unavailable"; }
    let start = Instant::now();
    while policy(app, revision, true).end == Some("bar_unavailable") {
        if start.elapsed() > Duration::from_secs(3) { return "bar_unavailable"; }
        std::thread::sleep(Duration::from_millis(25));
    }
    if let Some(reason) = policy(app, revision, true).end { return reason; }
    app.state::<State>().lock().unwrap().live.active = true;
    refresh(app);
    crate::live_session::run(socket, screen, &mut || policy(app, revision, true), &mut |people| set_words(app, people.words()))
}

/// Waits for offers for as long as the app runs. One session at a time.
#[cfg(windows)]
pub fn watch(app: AppHandle) {
    std::thread::spawn(move || {
        let path = client::data_dir().join("live-session.json");
        loop {
            std::thread::sleep(std::time::Duration::from_secs(1));
            if app.state::<State>().lock().unwrap().quitting {
                return;
            }
            let Ok(meta) = std::fs::metadata(&path) else { continue };
            let bytes = if meta.len() <= 8 * 1024 { std::fs::read(&path).ok() } else { None };
            // An offer is used once: it is gone before anything is done with it.
            if std::fs::remove_file(&path).is_err() {
                continue;
            }
            let Some(offer) = bytes.and_then(|bytes| serde_json::from_slice(&bytes).ok()) else { continue };
            let reason = serve(&app, offer);
            let _ = client::atomic_write(
                &client::data_dir().join("live-last.json"),
                json!({ "ended": reason, "at": client::now_ms() }).to_string().as_bytes(),
            );
        }
    });
}

#[cfg(not(windows))]
pub fn watch(_app: AppHandle) {}
