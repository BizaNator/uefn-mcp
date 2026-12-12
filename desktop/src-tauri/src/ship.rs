//! The Portal Dock in a small, topmost desktop window.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tauri::webview::{NewWindowResponse, PageLoadEvent};
use tauri::{
    AppHandle, Manager, PhysicalPosition, PhysicalSize, Url, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use tauri_plugin_opener::OpenerExt;

const HOME: &str = "https://uefnmcp.com/portal/ship";
const MARGIN: f64 = 12.0;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Layout {
    Closed,
    Pop,
    Open,
    SignIn,
}

impl Layout {
    fn from_title(title: &str) -> Option<Self> {
        match title {
            "UEFNMCP ship|closed" => Some(Self::Closed),
            "UEFNMCP ship|pop" => Some(Self::Pop),
            "UEFNMCP ship|open" => Some(Self::Open),
            _ => None,
        }
    }

    fn size(self) -> (f64, f64) {
        match self {
            Self::Closed => (84.0, 84.0),
            Self::Pop => (420.0, 420.0),
            Self::Open | Self::SignIn => (420.0, 700.0),
        }
    }
}

#[derive(Debug, PartialEq)]
enum Route {
    Ship,
    BeginSignIn,
    SignIn,
    Portal,
    Browser,
    Refuse,
}

fn https_host(url: &Url) -> Option<&str> {
    if url.scheme() == "https" && url.port().is_none() && url.username().is_empty() && url.password().is_none() {
        url.host_str()
    } else {
        None
    }
}

fn ship_document(url: &Url) -> bool {
    https_host(url) == Some("uefnmcp.com")
        && url.path() == "/portal/ship"
        && url.query().is_none()
}

/// Top-level destinations only. Subresources and session cookies stay owned by the WebView.
fn route(url: &Url, signing_in: bool) -> Route {
    match https_host(url) {
        Some("uefnmcp.com") if ship_document(url) => Route::Ship,
        Some("uefnmcp.com") if url.path() == "/auth/login" => Route::BeginSignIn,
        Some("uefnmcp.com") if signing_in && url.path() == "/auth/openauth/callback" => Route::SignIn,
        Some("uefnmcp.com") if url.path() == "/portal" || url.path().starts_with("/portal/") => Route::Portal,
        // Current Portal OpenAuth issuer and configured Discord, Google and GitHub providers.
        Some("auth.uefnmcp.com" | "discord.com" | "accounts.google.com" | "github.com")
            if signing_in => Route::SignIn,
        Some(_) if signing_in => Route::Refuse,
        Some(_) => Route::Browser,
        None => Route::Refuse,
    }
}

fn trusted_layout(url: &Url, title: &str) -> Option<Layout> {
    if ship_document(url) {
        Layout::from_title(title)
    } else {
        None
    }
}

fn geometry(
    layout: Layout,
    scale: f64,
    origin: PhysicalPosition<i32>,
    available: PhysicalSize<u32>,
) -> (PhysicalPosition<i32>, PhysicalSize<u32>) {
    let (width, height) = layout.size();
    let margin = (MARGIN * scale).round() as u32;
    let fit = |want: f64, space: u32| {
        let edge = margin.min(space.saturating_sub(1) / 2);
        let size = ((want * scale).round() as u32).min(space.saturating_sub(2 * edge)).max(1);
        (space.saturating_sub(edge + size) as i32, size)
    };
    let (x, width) = fit(width, available.width);
    let (y, height) = fit(height, available.height);
    (PhysicalPosition::new(origin.x.saturating_add(x), origin.y.saturating_add(y)), PhysicalSize::new(width, height))
}

fn place(window: &WebviewWindow, layout: Layout) {
    let Ok(Some(monitor)) = window.primary_monitor() else { return };
    let area = monitor.work_area();
    let (position, size) = geometry(layout, monitor.scale_factor(), area.position, area.size);
    // Move first so Windows chooses the target monitor's DPI before the physical resize.
    let _ = window.set_position(position);
    let _ = window.set_size(size);
    #[cfg(windows)]
    rounded_closed_region(window, layout, size, monitor.scale_factor());
}

#[cfg(windows)]
fn rounded_closed_region(window: &WebviewWindow, layout: Layout, size: PhysicalSize<u32>, scale: f64) {
    use windows_sys::Win32::Graphics::Gdi::{CreateEllipticRgn, DeleteObject, SetWindowRgn};

    let Ok(hwnd) = window.hwnd() else { return };
    let hwnd = hwnd.0 as _;
    unsafe {
        if layout != Layout::Closed {
            SetWindowRgn(hwnd, std::ptr::null_mut(), 1);
            return;
        }
        // The hosted FAB is 60 CSS px with an 8 px corner inset. Leave room for its focus ring.
        let inset = (4.0 * scale).round() as i32;
        let diameter = (70.0 * scale).round() as i32;
        let right = size.width as i32 - inset;
        let bottom = size.height as i32 - inset;
        let region = CreateEllipticRgn((right - diameter).max(0), (bottom - diameter).max(0), right, bottom);
        if !region.is_null() && SetWindowRgn(hwnd, region, 1) == 0 {
            DeleteObject(region);
        }
    }
}

fn open_elsewhere(app: &AppHandle, destination: Route, url: Url) {
    if destination == Route::Portal {
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || crate::show_portal(&handle, Some(url)));
    } else if destination == Route::Browser {
        let _ = app.opener().open_url(url.as_str(), None::<&str>);
    }
}

pub fn show(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("ship") {
        let _ = window.show();
        return;
    }
    let signing_in = Arc::new(AtomicBool::new(false));
    let navigating = signing_in.clone();
    let popups = signing_in.clone();
    let navigation_app = app.clone();
    let popup_app = app.clone();

    let _ = WebviewWindowBuilder::new(app, "ship", WebviewUrl::External(HOME.parse().expect("fixed address")))
        .title("UEFNMCP ship")
        .inner_size(84.0, 84.0)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .focused(false)
        .visible(false)
        .on_navigation(move |url| match route(url, navigating.load(Ordering::Relaxed)) {
            Route::Ship => {
                navigating.store(false, Ordering::Relaxed);
                true
            }
            Route::BeginSignIn => {
                navigating.store(true, Ordering::Relaxed);
                true
            }
            Route::SignIn => true,
            destination => {
                open_elsewhere(&navigation_app, destination, url.clone());
                false
            }
        })
        .on_new_window(move |url, _| {
            open_elsewhere(&popup_app, route(&url, popups.load(Ordering::Relaxed)), url);
            NewWindowResponse::Deny
        })
        .on_page_load(move |window, page| {
            if page.event() == PageLoadEvent::Started && signing_in.load(Ordering::Relaxed) {
                match route(page.url(), true) {
                    Route::BeginSignIn | Route::SignIn => place(&window, Layout::SignIn),
                    _ => {}
                }
            }
        })
        .on_document_title_changed(move |window, title| {
            if let Ok(url) = window.url() {
                if let Some(layout) = trusted_layout(&url, &title) {
                    place(&window, layout);
                    if !window.is_visible().unwrap_or(true) {
                        let _ = window.show();
                    }
                }
            }
        })
        .build();
}

pub fn hide(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("ship") {
        let _ = window.destroy();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn to(address: &str, signing_in: bool) -> Route {
        route(&address.parse().unwrap(), signing_in)
    }

    #[test]
    fn titles_only_layout_the_exact_ship_document() {
        let home = HOME.parse().unwrap();
        assert_eq!(trusted_layout(&home, "UEFNMCP ship|closed"), Some(Layout::Closed));
        assert_eq!(trusted_layout(&home, "UEFNMCP ship|pop"), Some(Layout::Pop));
        assert_eq!(trusted_layout(&home, "UEFNMCP ship|open"), Some(Layout::Open));
        assert_eq!(trusted_layout(&home, "UEFNMCP ship|closed later"), None);
        assert_eq!(trusted_layout(&"https://uefnmcp.com/portal/ship?another=1".parse().unwrap(), "UEFNMCP ship|open"), None);
        assert_eq!(trusted_layout(&"https://auth.uefnmcp.com/portal/ship".parse().unwrap(), "UEFNMCP ship|closed"), None);
    }

    #[test]
    fn top_level_navigation_stays_scoped() {
        assert_eq!(to(HOME, false), Route::Ship);
        assert_eq!(to("https://uefnmcp.com/portal/messages?with=a", false), Route::Portal);
        assert_eq!(to("https://uefnmcp.com/portal", false), Route::Portal);
        assert_eq!(to("https://uefnmcp.com/portalx", false), Route::Browser);
        assert_eq!(to("https://uefnmcp.com.example.com/portal/ship", false), Route::Browser);
        assert_eq!(to("https://uefnmcp.com:8443/portal/ship", true), Route::Refuse);
        assert_eq!(to("https://account@uefnmcp.com/portal/ship", false), Route::Refuse);
        assert_eq!(to("http://uefnmcp.com/portal/ship", false), Route::Refuse);
        assert_eq!(to("file:///C:/Windows/win.ini", true), Route::Refuse);
        assert_eq!(to("about:blank", true), Route::Refuse);
    }

    #[test]
    fn sign_in_allows_the_current_issuer_and_providers_only_during_sign_in() {
        assert_eq!(to("https://uefnmcp.com/auth/login?next=/portal/ship", false), Route::BeginSignIn);
        for host in ["auth.uefnmcp.com", "discord.com", "accounts.google.com", "github.com"] {
            let url = format!("https://{host}/authorize");
            assert_eq!(to(&url, false), Route::Browser);
            assert_eq!(to(&url, true), Route::SignIn);
        }
        assert_eq!(to("https://example.com/authorize", true), Route::Refuse);
        assert_eq!(to("https://uefnmcp.com/auth/openauth/callback?code=test", true), Route::SignIn);
        assert_eq!(to("https://uefnmcp.com/portal/machines", true), Route::Portal);
        assert_eq!(to(HOME, true), Route::Ship);
    }

    #[test]
    fn placement_fits_scaled_and_short_work_areas() {
        let at = PhysicalPosition::new(-1920, 20);
        let work = PhysicalSize::new(1920, 660);
        let (position, size) = geometry(Layout::Open, 1.5, at, work);
        assert_eq!(size, PhysicalSize::new(630, 624));
        assert_eq!(position, PhysicalPosition::new(-648, 38));
        let (position, size) = geometry(Layout::Closed, 2.0, at, work);
        assert_eq!(size, PhysicalSize::new(168, 168));
        assert_eq!(position, PhysicalPosition::new(-192, 488));
    }
}
