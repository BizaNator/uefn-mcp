//! The ship: the Portal's floating saucer, on the desktop.
//!
//! A small window that stays on top in the bottom-right corner and shows `/portal/ship`, the page
//! that carries the same dock as every Portal page (assistant, chats, alerts, pop-ups). The page
//! says how much room it needs through its title, `UEFNMCP ship|closed`, `|pop` or `|open`, and the
//! window grows and shrinks to match. It gets none of the app's commands, like the chat window.
//!
//! The ship never leaves its page: a Portal link opens in the app's Portal window and any other
//! address opens in the browser. Sign-in is the one exception, and it runs inside the ship.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tauri::{AppHandle, LogicalSize, Manager, PhysicalPosition, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

const HOME: &str = "https://uefnmcp.com/portal/ship";
const TITLE: &str = "UEFNMCP ship|";
const MARGIN: f64 = 12.0;

/// Room for the saucer alone, for pop-ups above it, and for the open panel (logical pixels).
pub fn size_for(title: &str) -> (f64, f64) {
    match title.strip_prefix(TITLE) {
        Some("closed") => (84.0, 84.0),
        Some("pop") => (420.0, 420.0),
        // The open panel, and any page that is not the ship itself (sign-in).
        _ => (420.0, 700.0),
    }
}

#[derive(Debug, PartialEq)]
pub enum Route {
    /// Load it in the ship.
    Stay,
    /// A sign-in step: load it in the ship and treat what follows as sign-in.
    SignIn,
    /// A Portal page: open it in the app's Portal window.
    Portal,
    /// Anything else: hand it to the browser.
    Browser,
    Refuse,
}

/// Where a navigation of the ship window goes. `at_home` is true while the ship page is showing.
pub fn route(url: &Url, at_home: bool) -> Route {
    if url.scheme() == "about" {
        return Route::Stay;
    }
    if url.scheme() != "https" {
        return Route::Refuse;
    }
    if url.host_str() == Some("uefnmcp.com") && url.port().is_none() {
        let path = url.path();
        return if path == "/portal/ship" {
            Route::Stay
        } else if path.starts_with("/auth/") {
            Route::SignIn
        } else if path == "/portal" || path.starts_with("/portal/") {
            Route::Portal
        } else if at_home {
            Route::Browser
        } else {
            Route::Stay
        };
    }
    // Away from home the ship is in the middle of a sign-in, which passes through other hosts.
    if at_home { Route::Browser } else { Route::Stay }
}

fn place(window: &WebviewWindow, title: &str) {
    let (width, height) = size_for(title);
    let _ = window.set_size(LogicalSize::new(width, height));
    let Ok(Some(monitor)) = window.primary_monitor() else { return };
    let scale = monitor.scale_factor();
    let area = monitor.work_area();
    let x = area.position.x as f64 + area.size.width as f64 - (width + MARGIN) * scale;
    let y = area.position.y as f64 + area.size.height as f64 - (height + MARGIN) * scale;
    let _ = window.set_position(PhysicalPosition::new(x.round() as i32, y.round() as i32));
}

/// Show the ship, building its window the first time.
pub fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("ship") {
        let _ = window.show();
        return;
    }
    let at_home = Arc::new(AtomicBool::new(false));
    let navigating = at_home.clone();
    let titled = at_home.clone();
    let handle = app.clone();
    let built = WebviewWindowBuilder::new(app, "ship", WebviewUrl::External(HOME.parse().expect("fixed address")))
        .title("UEFNMCP ship")
        .inner_size(84.0, 84.0)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .on_navigation(move |url| match route(url, navigating.load(Ordering::SeqCst)) {
            Route::Stay => true,
            Route::SignIn => {
                navigating.store(false, Ordering::SeqCst);
                true
            }
            Route::Portal => {
                crate::show_portal(&handle, Some(url.clone()));
                false
            }
            Route::Browser => {
                use tauri_plugin_opener::OpenerExt;
                let _ = handle.opener().open_url(url.as_str(), None::<&str>);
                false
            }
            Route::Refuse => false,
        })
        .on_document_title_changed(move |window, title| {
            titled.store(title.starts_with(TITLE), Ordering::SeqCst);
            place(&window, &title);
        })
        .build();
    if let Ok(window) = built {
        place(&window, "UEFNMCP ship|closed");
    }
}

pub fn hide(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("ship") {
        let _ = window.hide();
    }
}

#[cfg(test)]
mod tests {
    use super::{route, size_for, Route};

    fn to(address: &str, at_home: bool) -> Route {
        route(&address.parse().unwrap(), at_home)
    }

    #[test]
    fn the_window_is_as_big_as_the_page_says() {
        assert_eq!(size_for("UEFNMCP ship|closed"), (84.0, 84.0));
        assert_eq!(size_for("UEFNMCP ship|pop"), (420.0, 420.0));
        assert_eq!(size_for("UEFNMCP ship|open"), (420.0, 700.0));
        assert_eq!(size_for("Sign in"), (420.0, 700.0));
        assert_eq!(size_for("UEFNMCP ship|closed and more"), (420.0, 700.0));
    }

    #[test]
    fn the_ship_stays_on_its_page() {
        assert_eq!(to("https://uefnmcp.com/portal/ship", true), Route::Stay);
        assert_eq!(to("https://uefnmcp.com/portal/messages?with=a", true), Route::Portal);
        assert_eq!(to("https://uefnmcp.com/portal", true), Route::Portal);
        assert_eq!(to("https://uefnmcp.com/portal/shipping", true), Route::Portal);
        assert_eq!(to("https://uefnmcp.com/", true), Route::Browser);
        assert_eq!(to("https://example.com/portal/ship", true), Route::Browser);
        assert_eq!(to("https://uefnmcp.com.example.com/portal/ship", true), Route::Browser);
        assert_eq!(to("https://uefnmcp.com:8443/portal/ship", true), Route::Browser);
        assert_eq!(to("http://uefnmcp.com/portal/ship", true), Route::Refuse);
        assert_eq!(to("file:///C:/Windows/win.ini", false), Route::Refuse);
    }

    #[test]
    fn sign_in_runs_inside_the_ship() {
        assert_eq!(to("https://uefnmcp.com/auth/login?next=/portal/ship", true), Route::SignIn);
        assert_eq!(to("https://discord.com/oauth2/authorize", false), Route::Stay);
        assert_eq!(to("https://auth.uefnmcp.com/authorize", false), Route::Stay);
        // A Portal page reached after sign-in still goes to the Portal window.
        assert_eq!(to("https://uefnmcp.com/portal/machines", false), Route::Portal);
    }
}
