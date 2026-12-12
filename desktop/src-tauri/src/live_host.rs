//! Live view inside the app: picks up the offer the client leaves, shows the bar at the top of the
//! screen, runs the session (`live_session.rs`) and puts the owner's switches in charge of it.
//!
//! Rules kept here: no session without the bar on screen; the "Allow live view" switch, a Stop at
//! the PC and the PC's privacy pause each end a session at once; the viewer's mouse and keyboard
//! follow the PC's "Allow remote open, close and sync" switch.

#![cfg_attr(not(windows), allow(dead_code, unused_imports))]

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
    local_window(&window, &["live"])?;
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
        shared.live.stopped_until = Some(client::now_ms() + STOP_FOR_MS);
    }
    hide_bar(app);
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
    if let Some(window) = app.get_webview_window("live") {
        return window.show().is_ok();
    }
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
    if let Ok(Some(monitor)) = window.primary_monitor() {
        let scale = monitor.scale_factor();
        let left = monitor.position().x as f64 + (monitor.size().width as f64 - BAR.0 * scale) / 2.0;
        let _ = window.set_position(tauri::PhysicalPosition::new(left.max(0.0) as i32, monitor.position().y));
    }
    window.show().is_ok()
}

fn hide_bar(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("live") {
        let _ = window.hide();
    }
}

#[cfg(windows)]
fn set_words(app: &AppHandle, words: String) {
    app.state::<State>().lock().unwrap().live.words = words;
    let _ = app.emit_to("live", "live", bar_view(app));
}

/// What the owner allows at this moment.
#[cfg(windows)]
fn policy(app: &AppHandle) -> crate::live_session::Policy {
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
    let end = if shared.quitting || shared.live.stop {
        Some("stopped_at_pc")
    } else if !shared.settings.live_view {
        Some("off_at_pc")
    } else if shared.live.stopped_until.is_some() || paused || privacy.is_none() {
        Some("paused_at_pc")
    } else {
        None
    };
    let input = privacy.and_then(|p| p.get("remote_commands")).and_then(Value::as_bool).unwrap_or(false);
    Policy { end, input }
}

#[cfg(windows)]
fn connect(address: &str, ticket: &str) -> Result<tungstenite::WebSocket<tungstenite::stream::MaybeTlsStream<std::net::TcpStream>>, &'static str> {
    use std::time::Duration;
    use tungstenite::stream::MaybeTlsStream;
    // Already installed by another part of the app is fine.
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let request = tungstenite::client::ClientRequestBuilder::new(address.parse().map_err(|_| "bad_offer")?)
        .with_sub_protocol(crate::live_session::PROTOCOL)
        .with_sub_protocol(ticket);
    let (socket, _) = tungstenite::connect(request).map_err(|_| "connection_failed")?;
    let MaybeTlsStream::Rustls(stream) = socket.get_ref() else { return Err("connection_failed") };
    stream.sock.set_read_timeout(Some(Duration::from_millis(15))).map_err(|_| "connection_failed")?;
    stream.sock.set_write_timeout(Some(Duration::from_secs(15))).map_err(|_| "connection_failed")?;
    Ok(socket)
}

/// One offer, start to end.
#[cfg(windows)]
fn serve(app: &AppHandle, offer: crate::live_session::Offer) -> &'static str {
    let address = match offer.address(client::now_ms()) {
        Ok(address) => address,
        Err(reason) => return reason,
    };
    app.state::<State>().lock().unwrap().live.stop = false;
    let refused = policy(app).end.is_some();
    // The viewer is told at once when the owner said no; nothing is captured for that.
    if !refused && !show_bar(app) {
        return "bar_unavailable";
    }
    let mut socket = match connect(&address, &offer.ticket) {
        Ok(socket) => socket,
        Err(reason) => {
            hide_bar(app);
            return reason;
        }
    };
    if !refused {
        {
            let state = app.state::<State>();
            let mut shared = state.lock().unwrap();
            shared.live.active = true;
            shared.live.words = crate::live_session::Watching::default().words();
        }
        let _ = app.emit_to("live", "live", bar_view(app));
        refresh(app);
    }
    let mut screen = crate::live_win::WinScreen::default();
    let reason = crate::live_session::run(
        &mut socket,
        &mut screen,
        &mut || policy(app),
        &mut |people| set_words(app, people.words()),
    );
    {
        let state = app.state::<State>();
        let mut shared = state.lock().unwrap();
        shared.live.active = false;
        shared.live.stop = false;
        shared.live.words.clear();
    }
    hide_bar(app);
    refresh(app);
    reason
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
