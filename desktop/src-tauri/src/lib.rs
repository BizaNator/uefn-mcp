//! UEFNMCP for Windows.
//!
//! The app is a shell around the same Node client the PowerShell install runs:
//!   - it starts `scripts/presence.mjs` from the bundled client with the bundled Node runtime and
//!     keeps it running (the presence process holds the per-user lock, checks this PC in, keeps
//!     the editor connector up and shows Studio notices);
//!   - it draws the tray icon and the settings window from the state file presence publishes, and
//!     hands the owner's switches back through the request file, exactly as `scripts/tray.ps1` did
//!     (`UEFN_MACHINE_TRAY=app` tells presence not to start that script);
//!   - it opens Messages from the Portal in its own window, and keeps the Portal's floating ship
//!     (assistant, chats, alerts) on the desktop;
//!   - it updates itself from a signed feed.
//!
//! The app itself never calls the hosted service and holds no credential: sign-in stays with the client.

mod client;
#[cfg_attr(not(windows), allow(dead_code))]
mod live;
#[cfg_attr(not(windows), allow(dead_code))]
mod live_session;
mod live_host;
#[cfg(windows)]
mod live_win;
mod ship;
mod tray;

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri_plugin_updater::UpdaterExt;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const PORTAL: &str = "https://uefnmcp.com/portal";
const UPDATE_EVERY: Duration = Duration::from_secs(6 * 60 * 60);
/// Alpha and beta ship several times a day.
const UPDATE_EVERY_EARLY: Duration = Duration::from_secs(30 * 60);
const UPDATE_RETRY: Duration = Duration::from_secs(15 * 60);
/// Update day is hands off: UEFN and its agent get this much notice, then UEFN saves and closes.
const UPDATE_NOTICE_SECS: i64 = 60;
/// The person at the PC can put the update off by 15 minutes, this many times in a row.
const UPDATE_DELAYS: u8 = 4;
const CLOSE_WAIT: Duration = Duration::from_secs(8 * 60);

/// What the owner chose in the app itself (not synced; the privacy switches live with the client).
#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    pub auto_update: bool,
    /// release | beta | alpha: which update feed this PC follows.
    pub channel: String,
    /// The floating ship in the corner of the desktop.
    pub ship: bool,
    /// People in this PC's Studios may watch its screen, and control it, from the Portal.
    pub live_view: bool,
}

/// The feed of a channel. Release keeps the plain address; the others have their own folder.
fn channel_path(channel: &str) -> &'static str {
    match channel {
        "alpha" => "/download/desktop/alpha/",
        "beta" => "/download/desktop/beta/",
        _ => "/download/desktop/",
    }
}

pub fn feed_url(channel: &str) -> String {
    format!("https://uefnmcp.com{}latest.json", channel_path(channel))
}

fn channel_installer_path(path: &str, channel: &str) -> bool {
    path.strip_prefix(channel_path(channel)).is_some_and(|name| {
        name.ends_with("-setup.exe") && name.bytes().all(|byte| {
            byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_')
        })
    })
}

impl Default for AppSettings {
    fn default() -> Self {
        let version = env!("CARGO_PKG_VERSION");
        let channel = match version.split_once('-').map(|(_, suffix)| suffix) {
            Some(suffix) if suffix.starts_with("alpha.") => "alpha",
            Some(suffix) if suffix.starts_with("beta.") => "beta",
            _ => "release",
        };
        Self { auto_update: true, channel: channel.into(), ship: true, live_view: true }
    }
}

#[derive(Default)]
pub struct Shared {
    pub client: client::Supervisor,
    pub settings: AppSettings,
    /// A change the owner made here that presence has not confirmed yet.
    pub pending: Option<client::Pending>,
    pub update: UpdateState,
    pub quitting: bool,
    pub update_busy: bool,
    pub update_cancelled: bool,
    pub client_notice: Option<String>,
    pub countdown: Option<Countdown>,
    /// Delays already taken for the update that is waiting.
    pub delays_used: u8,
    pub delay_asked: bool,
    pub live: live_host::LiveState,
}

/// The notice before UEFN is saved and closed for an update.
#[derive(Clone, Serialize)]
pub struct Countdown {
    pub deadline_ms: i64,
    pub delays_left: u8,
}

#[derive(Clone, Default, Serialize)]
pub struct UpdateState {
    /// none | checking | current | ready | installing | failed | off
    pub state: String,
    pub version: Option<String>,
}

pub type State = Arc<Mutex<Shared>>;

fn settings_path() -> std::path::PathBuf {
    client::data_dir().join("desktop-app.json")
}

fn load_settings() -> AppSettings {
    match std::fs::read(settings_path()) {
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or(AppSettings { auto_update: false, ..AppSettings::default() }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => AppSettings::default(),
        Err(_) => AppSettings { auto_update: false, ..AppSettings::default() },
    }
}

fn save_settings(settings: &AppSettings) -> Result<(), String> {
    let path = settings_path();
    let bytes = serde_json::to_vec(settings).map_err(|_| "settings_unavailable")?;
    std::fs::create_dir_all(client::data_dir()).map_err(|_| "settings_unavailable")?;
    client::atomic_write(&path, &bytes).map_err(|_| "settings_unavailable".into())
}

/// Custom app commands also require the bundled settings origin at the Rust boundary.
fn settings_window(window: &WebviewWindow) -> Result<(), String> {
    let url = window.url().map_err(|_| "settings_only")?;
    let local = matches!((url.scheme(), url.host_str()),
        ("tauri", Some("localhost")) | ("http", Some("tauri.localhost")) | ("https", Some("tauri.localhost")));
    if window.label() == "settings" && local { Ok(()) } else { Err("settings_only".into()) }
}

/// One view of everything the tray and the settings window show.
pub fn snapshot(app: &AppHandle) -> Value {
    let state = app.state::<State>();
    let mut shared = state.lock().unwrap();
    let published = shared.client.read_state();
    let status = shared.client.status();
    let view = client::view(&published, &mut shared.pending, status);
    json!({
        "app_version": app.package_info().version.to_string(),
        "client_version": shared.client.client_version(),
        "view": view,
        "settings": shared.settings,
        "update": shared.update,
        "client_notice": shared.client_notice,
        "countdown": shared.countdown,
        "live": shared.live,
    })
}

/// Put the update that is counting down off by 15 minutes.
#[tauri::command]
fn delay_update(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    settings_window(&window)?;
    app.state::<State>().lock().unwrap().delay_asked = true;
    Ok(())
}

#[tauri::command]
fn get_state(app: AppHandle, window: WebviewWindow) -> Result<Value, String> {
    settings_window(&window)?;
    Ok(snapshot(&app))
}

/// field: autostart | remote_commands | stills (bool) or paused_until (minutes from now, or null to resume).
#[tauri::command]
fn set_privacy(app: AppHandle, window: WebviewWindow, field: String, value: Value) -> Result<Value, String> {
    settings_window(&window)?;
    {
        let state = app.state::<State>();
        let mut shared = state.lock().unwrap();
        let published = shared.client.read_state();
        let pending = shared.client.request_privacy(&published, &field, value)?;
        if live_host::revokes_live(&pending) {
            shared.live.revision = shared.live.revision.wrapping_add(1);
        }
        shared.pending = Some(pending);
    }
    refresh(&app);
    Ok(snapshot(&app))
}

/// "Allow live view": off ends a session that is open and refuses new ones.
#[tauri::command]
fn set_live_view(app: AppHandle, window: WebviewWindow, on: bool) -> Result<Value, String> {
    settings_window(&window)?;
    {
        let state = app.state::<State>();
        let mut shared = state.lock().unwrap();
        let settings = AppSettings { live_view: on, ..shared.settings.clone() };
        save_settings(&settings)?;
        shared.settings = settings;
        if !on { shared.live.revision = shared.live.revision.wrapping_add(1); }
    }
    refresh(&app);
    Ok(snapshot(&app))
}

#[tauri::command]
fn set_auto_update(app: AppHandle, window: WebviewWindow, on: bool) -> Result<Value, String> {
    settings_window(&window)?;
    {
        let state = app.state::<State>();
        let mut shared = state.lock().unwrap();
        let settings = AppSettings { auto_update: on, ..shared.settings.clone() };
        save_settings(&settings)?;
        if !on {
            shared.update_cancelled = true;
            revoke_editor_recovery(&mut shared.client);
        }
        shared.settings = settings;
    }
    Ok(snapshot(&app))
}

fn revoke_editor_recovery(client: &mut client::Supervisor) {
    let _ = std::fs::remove_file(client::data_dir().join("desktop-update-admission.json"));
    client.update_step("invalidate read");
}

#[tauri::command]
fn set_channel(app: AppHandle, window: WebviewWindow, channel: String) -> Result<Value, String> {
    settings_window(&window)?;
    if !["release", "beta", "alpha"].contains(&channel.as_str()) { return Err("unknown_channel".into()); }
    {
        let state = app.state::<State>();
        let mut shared = state.lock().unwrap();
        let settings = AppSettings { channel, ..shared.settings.clone() };
        save_settings(&settings)?;
        if settings.channel != shared.settings.channel {
            shared.update_cancelled = true;
            revoke_editor_recovery(&mut shared.client);
        }
        shared.settings = settings;
    }
    Ok(snapshot(&app))
}

#[tauri::command]
fn restart_client(app: AppHandle, window: WebviewWindow) -> Result<Value, String> {
    settings_window(&window)?;
    restart_client_when_idle(&app);
    Ok(snapshot(&app))
}

#[tauri::command]
fn open_portal(app: AppHandle, window: WebviewWindow, place: String) -> Result<(), String> {
    settings_window(&window)?;
    open_place(&app, &place)
}

// Async on purpose: on Windows a window built inside a synchronous command deadlocks the webview
// and stays white (seen on the first real install, 11 Dec 2026).
#[tauri::command]
async fn open_chat(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    settings_window(&window)?;
    show_chat(&app);
    Ok(())
}

// Async for the same reason as open_chat: it can build a window.
#[tauri::command]
async fn set_ship(app: AppHandle, window: WebviewWindow, on: bool) -> Result<Value, String> {
    settings_window(&window)?;
    set_ship_shown(&app, on)?;
    Ok(snapshot(&app))
}

#[tauri::command]
async fn check_update(app: AppHandle, window: WebviewWindow) -> Result<Value, String> {
    settings_window(&window)?;
    {
        let state = app.state::<State>();
        let shared = state.lock().unwrap();
        if shared.countdown.is_some() {
            drop(shared);
            return Ok(snapshot(&app));
        }
    }
    run_update(&app, true).await;
    Ok(snapshot(&app))
}

/// Only fixed Portal places open from the app: a page can never hand it an address.
pub fn open_place(app: &AppHandle, place: &str) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let path = match place {
        "machines" => "/machines",
        "messages" => "/messages",
        "home" => "",
        _ => return Err("unknown_place".into()),
    };
    app.opener()
        .open_url(format!("{PORTAL}{path}"), None::<&str>)
        .map_err(|error| error.to_string())
}

pub fn show_settings(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("settings") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Messages from the Portal in the app's own window. It keeps its own sign-in, like a browser tab,
/// and gets none of the app's commands (see capabilities/default.json).
pub fn show_chat(app: &AppHandle) {
    show_portal(app, None);
}

/// The app's Portal window: Messages by default, or the Portal page the ship was asked for.
pub fn show_portal(app: &AppHandle, page: Option<tauri::Url>) {
    let page = page.filter(|url| {
        url.scheme() == "https" && url.host_str() == Some("uefnmcp.com") && url.port().is_none()
            && (url.path() == "/portal" || url.path().starts_with("/portal/"))
    });
    let url = page.unwrap_or_else(|| format!("{PORTAL}/messages").parse().expect("fixed address"));
    if let Some(window) = app.get_webview_window("chat") {
        if window.url().ok().as_ref() != Some(&url) {
            let _ = window.navigate(url);
        }
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        return;
    }
    let _ = WebviewWindowBuilder::new(app, "chat", WebviewUrl::External(url))
        .title("UEFNMCP chat")
        .inner_size(460.0, 720.0)
        .min_inner_size(360.0, 480.0)
        .build();
}

/// Show or hide the ship and remember the choice.
pub fn set_ship_shown(app: &AppHandle, on: bool) -> Result<(), String> {
    {
        let state = app.state::<State>();
        let mut shared = state.lock().unwrap();
        let settings = AppSettings { ship: on, ..shared.settings.clone() };
        save_settings(&settings)?;
        shared.settings = settings;
    }
    if on { ship::show(app) } else { ship::hide(app) }
    refresh(app);
    Ok(())
}

/// Bring the tray and any open settings window up to date.
pub fn refresh(app: &AppHandle) {
    let view = snapshot(app);
    tray::update(app, &view);
    let _ = app.emit_to("settings", "state", view);
}

fn set_update(app: &AppHandle, state: &str, version: Option<String>) {
    {
        let shared = app.state::<State>();
        let mut shared = shared.lock().unwrap();
        shared.update = UpdateState { state: state.into(), version };
    }
    refresh(app);
}

struct UpdateGuard(State);
impl Drop for UpdateGuard {
    fn drop(&mut self) {
        self.0.lock().unwrap().update_busy = false;
    }
}

/// Download and verify the release before asking the owned child to park and stop.
async fn run_update(app: &AppHandle, manual: bool) {
    let Some(key) = option_env!("UEFNMCP_UPDATER_PUBKEY").filter(|key| !key.is_empty()) else {
        set_update(app, "off", None);
        return;
    };
    let state = app.state::<State>().inner().clone();
    {
        let mut shared = state.lock().unwrap();
        if shared.update_busy || shared.quitting || (!manual && !shared.settings.auto_update) { return; }
        shared.update_busy = true;
        shared.update_cancelled = false;
    }
    let _guard = UpdateGuard(state.clone());
    set_update(app, "checking", None);
    let channel = state.lock().unwrap().settings.channel.clone();
    let update = match find_channel_update(app, key, &channel).await {
        Ok(Some(update)) => update,
        Ok(None) => return set_update(app, "current", None),
        Err(()) => return set_update(app, "failed", None),
    };
    let version = Some(update.version.clone());
    let bytes = match update.download(|_, _| {}, || {}).await {
        Ok(bytes) => bytes,
        Err(_) => return set_update(app, "failed", version),
    };
    let still_selected = {
        let shared = state.lock().unwrap();
        !shared.update_cancelled && shared.settings.channel == channel && (manual || shared.settings.auto_update)
    };
    if !still_selected {
        return set_update(app, "ready", version);
    }
    let idle = state.lock().unwrap().client.stop_when_idle();
    if !idle && !close_uefn_with_notice(app, &state, &version, manual, &channel).await {
        return;
    }
    let install_allowed = {
        let mut shared = state.lock().unwrap();
        let allowed = !shared.quitting && !shared.update_cancelled && shared.settings.channel == channel && (manual || shared.settings.auto_update);
        if !allowed && !shared.quitting { shared.client.start(); }
        allowed
    };
    if !install_allowed { return set_update(app, "ready", version); }
    set_update(app, "installing", version.clone());
    match update.install(bytes) {
        Ok(()) => app.restart(),
        Err(_) => {
            state.lock().unwrap().client.start();
            reopen_soon(app);
            set_update(app, "failed", version);
        }
    }
}

// Preview subscribers can advance to a newer less experimental build. Fetch each
// canonical feed separately so publishers never overwrite another channel.
async fn find_channel_update(
    app: &AppHandle, key: &str, selected: &str,
) -> Result<Option<tauri_plugin_updater::Update>, ()> {
    let allowed: &[&str] = match selected {
        "alpha" => &["alpha", "beta", "release"],
        "beta" => &["beta", "release"],
        _ => &["release"],
    };
    let mut resolved = false;
    let mut newest = None::<(semver::Version, tauri_plugin_updater::Update)>;
    for &channel in allowed {
        let feed = feed_url(channel).parse().expect("fixed address");
        let Ok(updater) = app.updater_builder().pubkey(key)
            .configure_client(|client| client.redirect(reqwest::redirect::Policy::none()))
            .timeout(Duration::from_secs(30))
            .endpoints(vec![feed]).and_then(|builder| builder.build()) else { continue };
        let update = match updater.check().await {
            Ok(Some(update)) => update,
            Ok(None) => { resolved = true; continue; }
            Err(_) => continue,
        };
        let Ok(version) = semver::Version::parse(&update.version) else { continue };
        let valid_version = if channel == "release" { version.pre.is_empty() }
            else { version.pre.as_str().strip_prefix(channel).and_then(|rest| rest.strip_prefix('.'))
                .is_some_and(|serial| !serial.is_empty() && serial.bytes().all(|byte| byte.is_ascii_digit())) };
        let url = &update.download_url;
        let expected_path = format!("{}UEFNMCP_{}_x64-setup.exe", channel_path(channel), version);
        if !valid_version || url.scheme() != "https" || url.host_str() != Some("uefnmcp.com") ||
            url.port().is_some() || !url.username().is_empty() || url.password().is_some() ||
            !channel_installer_path(url.path(), channel) || url.path() != expected_path ||
            url.query().is_some() || url.fragment().is_some() { continue; }
        resolved = true;
        if newest.as_ref().map_or(true, |(prior, _)| version > *prior) {
            newest = Some((version, update));
        }
    }
    if resolved { Ok(newest.map(|(_, update)| update)) } else { Err(()) }
}

/// UEFN is open or the client is busy. Tell the person and the agent, wait a minute (the person can
/// put it off), have the client save and close UEFN, then stop the client. True when it stopped.
async fn close_uefn_with_notice(app: &AppHandle, state: &State, version: &Option<String>, manual: bool, channel: &str) -> bool {
    let Some(target) = version.as_deref() else { return false };
    // Tie the notice, close, report and reopen intent to one attempt.
    let attempt = uuid::Uuid::new_v4().to_string();
    let give_up = |words: Option<&str>| {
        {
            let mut shared = state.lock().unwrap();
            shared.countdown = None;
            shared.client.update_step(&format!("clear {attempt}"));
            if let Some(words) = words { shared.client_notice = Some(words.into()); }
        }
        set_update(app, "ready", version.clone());
        false
    };
    {
        let mut shared = state.lock().unwrap();
        shared.delay_asked = false;
        shared.client_notice = None;
        shared.countdown = Some(Countdown {
            deadline_ms: client::now_ms() + UPDATE_NOTICE_SECS * 1000,
            delays_left: UPDATE_DELAYS.saturating_sub(shared.delays_used),
        });
        if !shared.client.update_step(&format!("notice {attempt} {UPDATE_NOTICE_SECS}")) {
            drop(shared);
            return give_up(Some("The update notice could not be delivered."));
        }
    }
    let Some(window) = app.get_webview_window("settings") else {
        return give_up(Some("The update notice could not be displayed."));
    };
    if window.show().and_then(|_| window.unminimize()).is_err() {
        return give_up(Some("The update notice could not be displayed."));
    }
    let _ = window.request_user_attention(Some(tauri::UserAttentionType::Informational));
    let announced = Instant::now();
    set_update(app, "closing", version.clone());
    loop {
        tokio_sleep(Duration::from_millis(500)).await;
        let mut shared = state.lock().unwrap();
        if shared.quitting || shared.update_cancelled || shared.settings.channel != channel || (!manual && !shared.settings.auto_update) {
            drop(shared);
            return give_up(None);
        }
        let Some(countdown) = shared.countdown.clone() else { return false };
        if shared.delay_asked && countdown.delays_left > 0 {
            shared.delays_used += 1;
            drop(shared);
            return give_up(None);
        }
        if announced.elapsed().as_secs() >= UPDATE_NOTICE_SECS as u64 { break; }
    }
    let _ = std::fs::remove_file(client::data_dir().join("desktop-update-close.json"));
    let close_admitted = {
        let mut shared = state.lock().unwrap();
        !shared.quitting && !shared.update_cancelled && shared.settings.channel == channel &&
            (manual || shared.settings.auto_update) &&
            (!shared.delay_asked || shared.delays_used >= UPDATE_DELAYS) &&
            shared.client.update_step(&format!("close {attempt} {target}"))
    };
    if !close_admitted {
        return give_up(Some("The client could not confirm admission for a verified close. The update tries again in 15 minutes."));
    }
    let started = Instant::now();
    loop {
        tokio_sleep(Duration::from_secs(1)).await;
        match client::close_report(&attempt) {
            Some((state, _)) if state == "closed" => break,
            Some((state, note)) if state == "failed" => {
                return give_up(Some(&format!("{note} The update tries again in 15 minutes.")));
            }
            _ if started.elapsed() > CLOSE_WAIT => {
                return give_up(Some("UEFN took too long to close. The update tries again in 15 minutes."));
            }
            _ => {}
        }
    }
    if !state.lock().unwrap().client.update_step(&format!("commit {attempt} {target}")) {
        return give_up(Some("The update could not record which project to reopen."));
    }
    // The child already closed admissions and rechecks a fresh editor census.
    {
        if state.lock().unwrap().client.stop_after_verified_close() {
            let mut shared = state.lock().unwrap();
            shared.countdown = None;
            shared.delays_used = 0;
            return true;
        }
    }
    give_up(Some("The client was still busy after UEFN closed. The update tries again in 15 minutes."))
}

/// Open the project an update closed, once the client is up again.
fn reopen_soon(app: &AppHandle) {
    if !client::reopen_wanted() { return; }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(10));
        app.state::<State>().lock().unwrap().client.update_step(&format!("reopen read {}", app.package_info().version));
    });
}

pub async fn run_update_now(app: &AppHandle) {
    run_update(app, true).await;
}

pub fn restart_client_when_idle(app: &AppHandle) {
    {
        let state = app.state::<State>();
        let mut shared = state.lock().unwrap();
        if !shared.update_busy && !shared.quitting {
            let restarted = shared.client.restart();
            shared.client_notice = if restarted { None }
                else { Some("Close UEFN and let the client finish its work before restarting.".into()) };
        }
    }
    refresh(app);
}

pub fn quit(app: &AppHandle) {
    {
        let state = app.state::<State>();
        let mut shared = state.lock().unwrap();
        if shared.update_busy {
            shared.update_cancelled = true;
            revoke_editor_recovery(&mut shared.client);
        }
        if shared.update_busy || (shared.client.has_child() && !shared.client.stop_when_idle()) {
            shared.client_notice = Some("Close UEFN and let the client finish its work before quitting.".into());
            drop(shared);
            show_settings(app);
            refresh(app);
            return;
        }
        shared.quitting = true;
    }
    app.exit(0);
}

mod windows_live_fixture;

pub fn run() { windows_live_fixture::run() }

#[allow(dead_code)]
fn standalone_entry_not_started() {
    let hidden = std::env::args().any(|arg| arg == "--hidden");
    let state: State = Arc::new(Mutex::new(Shared { settings: load_settings(), ..Default::default() }));

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_settings(app)))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            get_state, set_privacy, set_auto_update, restart_client, open_portal, open_chat, check_update, delay_update, set_channel, set_ship, set_live_view,
            live_host::get_live, live_host::stop_live_view, live_host::resume_live_view
        ])
        .on_window_event(|window, event| {
            // Closing a window leaves the app in the tray; Quit is in the tray menu.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "settings" {
                    api.prevent_close();
                    let _ = window.hide();
                } else if window.label() == "live" {
                    // Closing the bar is a Stop: a session never runs without it on screen.
                    api.prevent_close();
                    live_host::stop(window.app_handle());
                } else if window.label() == "ship" {
                    api.prevent_close();
                    let app = window.app_handle().clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = set_ship_shown(&app, false);
                    });
                }
            }
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            tray::build(&handle)?;
            {
                let state = handle.state::<State>();
                let mut shared = state.lock().unwrap();
                shared.client.configure(client::locate(&handle));
                shared.client.start();
            }
            reopen_soon(&handle);
            live_host::watch(handle.clone());
            if handle.state::<State>().lock().unwrap().settings.ship {
                ship::show(&handle);
            }
            if !hidden {
                show_settings(&handle);
            }

            // Follow the client: every 2 seconds read what it published, restart it if it ended.
            let follower = handle.clone();
            std::thread::spawn(move || loop {
                std::thread::sleep(Duration::from_secs(2));
                {
                    let state = follower.state::<State>();
                    let mut shared = state.lock().unwrap();
                    if shared.quitting {
                        return;
                    }
                    shared.client.supervise();
                }
                refresh(&follower);
            });

            // Updates: once shortly after start, then every 6 hours.
            let updater = handle.clone();
            tauri::async_runtime::spawn(async move {
                tokio_sleep(Duration::from_secs(45)).await;
                loop {
                    run_update(&updater, false).await;
                    // An update that is waiting for UEFN to close is tried again sooner.
                    let (waiting, early) = {
                        let state = updater.state::<State>();
                        let shared = state.lock().unwrap();
                        (shared.update.state == "ready" && shared.settings.auto_update, shared.settings.channel != "release")
                    };
                    tokio_sleep(if waiting { UPDATE_RETRY } else if early { UPDATE_EVERY_EARLY } else { UPDATE_EVERY }).await;
                }
            });
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("UEFNMCP could not start")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, code, .. } = event {
                // No window open is the normal state of a tray app.
                if code.is_none() && !app.state::<State>().lock().unwrap().quitting {
                    api.prevent_exit();
                }
            }
        });
}

/// A sleep that does not need a timer runtime feature: the wait runs on a blocking thread.
async fn tokio_sleep(duration: Duration) {
    let started = Instant::now();
    let _ = tauri::async_runtime::spawn_blocking(move || std::thread::sleep(duration)).await;
    debug_assert!(started.elapsed() >= duration);
}

#[cfg(test)]
mod update_channel_tests {
    use super::{channel_installer_path, feed_url};

    #[test]
    fn feeds_and_installers_are_separate_per_channel() {
        assert_eq!(feed_url("release"), "https://uefnmcp.com/download/desktop/latest.json");
        assert_eq!(feed_url("beta"), "https://uefnmcp.com/download/desktop/beta/latest.json");
        assert_eq!(feed_url("alpha"), "https://uefnmcp.com/download/desktop/alpha/latest.json");
        assert!(channel_installer_path("/download/desktop/beta/v-setup.exe", "beta"));
        assert!(!channel_installer_path("/download/desktop/beta/v-setup.exe", "release"));
        assert!(!channel_installer_path("/download/desktop/alpha/v-setup.exe", "beta"));
        assert!(!channel_installer_path("/download/desktop/beta/%2f-setup.exe", "beta"));
        assert!(!channel_installer_path("/download/desktop/beta/latest.json", "beta"));
    }
}
