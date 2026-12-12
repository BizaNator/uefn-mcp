//! The tray icon and its menu.

use serde_json::Value;
use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, Wry};

use crate::{open_place, quit, refresh, show_chat, show_settings, State};

const ICON_OK: &[u8] = include_bytes!("../icons/tray-ok.png");
const ICON_LIMITED: &[u8] = include_bytes!("../icons/tray-limited.png");
const ICON_TROUBLE: &[u8] = include_bytes!("../icons/tray-trouble.png");
const ICON_OFF: &[u8] = include_bytes!("../icons/tray-off.png");

/// The menu items whose text or tick follows the client.
pub struct Items {
    status: MenuItem<Wry>,
    autostart: CheckMenuItem<Wry>,
    remote: CheckMenuItem<Wry>,
    stills: CheckMenuItem<Wry>,
    ship: CheckMenuItem<Wry>,
    pause: Submenu<Wry>,
    resume: MenuItem<Wry>,
    update: MenuItem<Wry>,
}

pub fn build(app: &AppHandle) -> tauri::Result<()> {
    let item = |id: &str, text: &str| MenuItem::with_id(app, id, text, true, None::<&str>);
    let check = |id: &str, text: &str| CheckMenuItem::with_id(app, id, text, false, false, None::<&str>);
    let status = MenuItem::with_id(app, "status", "UEFNMCP: Starting", false, None::<&str>)?;
    let autostart = check("autostart", "Start at sign-in")?;
    let remote = check("remote_commands", "Allow remote open, close and sync")?;
    let stills = check("stills", "Take timed pictures")?;
    let ship = CheckMenuItem::with_id(app, "ship", "Show the ship on the desktop", true, true, None::<&str>)?;
    let pause = Submenu::with_id_and_items(
        app,
        "pause",
        "Pause commands and timed pictures",
        false,
        &[&item("pause:60", "For 1 hour")?, &item("pause:480", "For 8 hours")?, &item("pause:1440", "For 1 day")?],
    )?;
    let resume = MenuItem::with_id(app, "resume", "Resume now", false, None::<&str>)?;
    let update = item("update", "Check for updates")?;
    let menu = Menu::with_items(
        app,
        &[
            &status,
            &item("settings", "Open UEFNMCP")?,
            &item("chat", "Open chat")?,
            &ship,
            &item("machines", "Open Machines")?,
            &PredefinedMenuItem::separator(app)?,
            &autostart,
            &remote,
            &stills,
            &PredefinedMenuItem::separator(app)?,
            &pause,
            &resume,
            &PredefinedMenuItem::separator(app)?,
            &item("restart_client", "Restart the UEFNMCP client")?,
            &update,
            &PredefinedMenuItem::separator(app)?,
            &item("quit", "Quit")?,
        ],
    )?;
    app.manage(Items { status, autostart, remote, stills, ship, pause, resume, update });

    TrayIconBuilder::with_id("main")
        .icon(Image::from_bytes(ICON_OFF)?)
        .tooltip("UEFNMCP")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_settings(tray.app_handle());
            }
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            match id {
                "settings" => show_settings(app),
                "chat" => show_chat(app),
                "machines" => {
                    let _ = open_place(app, "machines");
                }
                "restart_client" => {
                    crate::restart_client_when_idle(app);
                    refresh(app);
                }
                "update" => {
                    let app = app.clone();
                    tauri::async_runtime::spawn(async move {
                        crate::run_update_now(&app).await;
                    });
                }
                "ship" => {
                    let now = crate::snapshot(app)["settings"]["ship"].as_bool().unwrap_or(true);
                    let _ = crate::set_ship_shown(app, !now);
                }
                "quit" => quit(app),
                "resume" => request(app, "paused_until", Value::Null),
                "autostart" | "remote_commands" | "stills" => {
                    let now = crate::snapshot(app)["view"][id].as_bool().unwrap_or(false);
                    request(app, id, Value::Bool(!now));
                }
                other => {
                    if let Some(minutes) = other.strip_prefix("pause:").and_then(|m| m.parse::<i64>().ok()) {
                        request(app, "paused_until", Value::from(minutes));
                    }
                }
            }
        })
        .build(app)?;
    Ok(())
}

fn request(app: &AppHandle, field: &str, value: Value) {
    {
        let state = app.state::<State>();
        let mut shared = state.lock().unwrap();
        let published = shared.client.read_state();
        if let Ok(pending) = shared.client.request_privacy(&published, field, value) {
            if crate::live_host::revokes_live(&pending) {
                shared.live.revision = shared.live.revision.wrapping_add(1);
            }
            shared.pending = Some(pending);
        }
    }
    refresh(app);
}

pub fn update(app: &AppHandle, snapshot: &Value) {
    let Some(items) = app.try_state::<Items>() else { return };
    let view = &snapshot["view"];
    let flag = |name: &str| view[name].as_bool().unwrap_or(false);
    let signed_in = flag("signed_in");
    let paused = view["paused_until"].is_i64();
    let words = format!("UEFNMCP: {}", view["words"].as_str().unwrap_or(""));
    let _ = items.status.set_text(&words);
    for (item, name) in [(&items.autostart, "autostart"), (&items.remote, "remote_commands"), (&items.stills, "stills")] {
        // Windows flips the tick on click; put it back to what the client reports.
        let _ = item.set_checked(flag(name));
        let _ = item.set_enabled(signed_in);
    }
    let _ = items.ship.set_checked(snapshot["settings"]["ship"].as_bool().unwrap_or(true));
    let _ = items.pause.set_enabled(signed_in && !paused);
    let _ = items.resume.set_enabled(signed_in && paused);
    let update = &snapshot["update"];
    let _ = items.update.set_text(match update["state"].as_str().unwrap_or("") {
        "checking" => "Checking for updates".to_owned(),
        "ready" => format!("Install update {}", update["version"].as_str().unwrap_or("")),
        "installing" => "Installing the update".to_owned(),
        "current" => "Up to date. Check again".to_owned(),
        "failed" => "Update check failed. Try again".to_owned(),
        _ => "Check for updates".to_owned(),
    });
    let _ = items.update.set_enabled(!matches!(update["state"].as_str(), Some("checking" | "installing" | "off")));
    if let Some(tray) = app.tray_by_id("main") {
        let icon = match view["state"].as_str().unwrap_or("") {
            "ok" => ICON_OK,
            "limited" | "paused" => ICON_LIMITED,
            "trouble" | "other_client" => ICON_TROUBLE,
            _ => ICON_OFF,
        };
        if let Ok(image) = Image::from_bytes(icon) {
            let _ = tray.set_icon(Some(image));
        }
        let _ = tray.set_tooltip(Some(words.chars().take(63).collect::<String>()));
    }
}
