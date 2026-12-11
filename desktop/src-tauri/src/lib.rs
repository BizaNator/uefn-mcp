//! UEFNMCP for Windows.
//!
//! The app is a shell around the same Node client the PowerShell install runs:
//!   - it starts `scripts/presence.mjs` from the bundled client with the bundled Node runtime and
//!     keeps it running (the presence process holds the per-user lock, checks this PC in, keeps
//!     the editor connector up and shows Studio notices);
//!   - it draws the tray icon and the settings window from the state file presence publishes, and
//!     hands the owner's switches back through the request file, exactly as `scripts/tray.ps1` did
//!     (`UEFN_MACHINE_TRAY=app` tells presence not to start that script);
//!   - it opens Messages from the Portal in its own window;
//!   - it updates itself from a signed feed.
//!
//! The app itself never calls the hosted service and holds no credential: sign-in stays with the client.

mod client;
mod tray;

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const PORTAL: &str = "https://uefnmcp.com/portal";
const UPDATE_EVERY: Duration = Duration::from_secs(6 * 60 * 60);
const UPDATE_RETRY: Duration = Duration::from_secs(15 * 60);

/// What the owner chose in the app itself (not synced; the privacy switches live with the client).
#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AppSettings {
    pub auto_update: bool,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self { auto_update: true }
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
        Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or(AppSettings { auto_update: false }),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => AppSettings::default(),
        Err(_) => AppSettings { auto_update: false },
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
    })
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
        shared.pending = Some(pending);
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
        let settings = AppSettings { auto_update: on };
        save_settings(&settings)?;
        shared.settings = settings;
    }
    Ok(snapshot(&app))
}

#[tauri::command]
fn restart_client(app: AppHandle, window: WebviewWindow) -> Result<Value, String> {
    settings_window(&window)?;
    app.state::<State>().lock().unwrap().client.restart();
    refresh(&app);
    Ok(snapshot(&app))
}

#[tauri::command]
fn open_portal(app: AppHandle, window: WebviewWindow, place: String) -> Result<(), String> {
    settings_window(&window)?;
    open_place(&app, &place)
}

#[tauri::command]
fn open_chat(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    settings_window(&window)?;
    show_chat(&app);
    Ok(())
}

#[tauri::command]
async fn check_update(app: AppHandle, window: WebviewWindow) -> Result<Value, String> {
    settings_window(&window)?;
    run_update(&app, true, true).await;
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
    if let Some(window) = app.get_webview_window("chat") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        return;
    }
    let url = format!("{PORTAL}/messages").parse().expect("fixed address");
    let _ = WebviewWindowBuilder::new(app, "chat", WebviewUrl::External(url))
        .title("UEFNMCP chat")
        .inner_size(460.0, 720.0)
        .min_inner_size(360.0, 480.0)
        .build();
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

/// Check the signed feed. `install` is false when the owner turned automatic updates off and this
/// is the timed check: the update is then only announced.
async fn run_update(app: &AppHandle, install: bool, manual: bool) {
    use tauri_plugin_updater::UpdaterExt;
    let Some(key) = option_env!("UEFNMCP_UPDATER_PUBKEY").filter(|key| !key.is_empty()) else {
        set_update(app, "off", None);
        return;
    };
    set_update(app, "checking", None);
    let updater = match app.updater_builder().pubkey(key).build() {
        Ok(updater) => updater,
        Err(_) => return set_update(app, "failed", None),
    };
    match updater.check().await {
        Ok(Some(update)) => {
            let version = Some(update.version.clone());
            // An update restarts the client, and a client restarted in the middle of an editor call
            // can leave that call stuck. Until presence reports idle itself, an automatic install
            // waits for UEFN to be closed; "Install now" is the owner's own choice.
            if !install || (!manual && client::uefn_running()) {
                return set_update(app, "ready", version);
            }
            set_update(app, "installing", version.clone());
            // The installer replaces the app; the client must not hold files open under it.
            app.state::<State>().lock().unwrap().client.stop();
            match update.download_and_install(|_, _| {}, || {}).await {
                Ok(()) => app.restart(),
                Err(_) => {
                    app.state::<State>().lock().unwrap().client.restart();
                    set_update(app, "failed", version);
                }
            }
        }
        Ok(None) => set_update(app, "current", None),
        Err(_) => set_update(app, "failed", None),
    }
}

/// The tray's "Check for updates" and "Install update": always installs what it finds.
pub async fn run_update_now(app: &AppHandle) {
    run_update(app, true, true).await;
}

pub fn quit(app: &AppHandle) {
    {
        let state = app.state::<State>();
        let mut shared = state.lock().unwrap();
        shared.quitting = true;
        shared.client.stop();
    }
    app.exit(0);
}

pub fn run() {
    let hidden = std::env::args().any(|arg| arg == "--hidden");
    let state: State = Arc::new(Mutex::new(Shared { settings: load_settings(), ..Default::default() }));

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_settings(app)))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            get_state, set_privacy, set_auto_update, restart_client, open_portal, open_chat, check_update
        ])
        .on_window_event(|window, event| {
            // Closing a window leaves the app in the tray; Quit is in the tray menu.
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == "settings" {
                    api.prevent_close();
                    let _ = window.hide();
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
                    let install = updater.state::<State>().lock().unwrap().settings.auto_update;
                    run_update(&updater, install, false).await;
                    // An update that is waiting for UEFN to close is tried again sooner.
                    let waiting = updater.state::<State>().lock().unwrap().update.state == "ready" && install;
                    tokio_sleep(if waiting { UPDATE_RETRY } else { UPDATE_EVERY }).await;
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
