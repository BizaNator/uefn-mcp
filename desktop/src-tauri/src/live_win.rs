//! Live view, step 1: what only Windows can do. Capture of one monitor (the main one unless a viewer picks another), the mouse pointer drawn
//! into it, the viewer's input played back, and the two facts a session has to know about the PC:
//! whether a person is using it right now and whether Windows is showing a screen no app may see.
//!
//! The app runs as the signed-in user, so the lock screen and administrator prompts are out of reach
//! by design (docs/DESKTOP-LIVE-VIEW.md). `screen_state` says so instead of sending a black picture.

use std::ffi::c_void;
use std::mem::{size_of, zeroed};
use std::ptr::null_mut;

use windows_sys::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, EnumDisplayMonitors, GdiFlush, GetDC,
    GetMonitorInfoW, ReleaseDC, SelectObject, BITMAPINFO, BITMAPINFOHEADER, CAPTUREBLT, DIB_RGB_COLORS, HDC,
    HMONITOR, MONITORINFO, SRCCOPY,
};
use windows_sys::core::BOOL;
use windows_sys::Win32::Foundation::{HANDLE, LPARAM, RECT};
use windows_sys::Win32::System::StationsAndDesktops::{
    CloseDesktop, GetProcessWindowStation, GetThreadDesktop, GetUserObjectInformationW, OpenInputDesktop,
    DESKTOP_READOBJECTS, UOI_NAME,
};
use windows_sys::Win32::System::Threading::GetCurrentThreadId;
use windows_sys::Win32::System::SystemInformation::GetTickCount;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetLastInputInfo, SendInput, INPUT, INPUT_KEYBOARD, INPUT_MOUSE, KEYEVENTF_KEYUP, KEYEVENTF_UNICODE,
    LASTINPUTINFO, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP,
    MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN,
    MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK, MOUSEEVENTF_WHEEL,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    DrawIconEx, GetCursorInfo, GetIconInfo, GetSystemMetrics, CURSORINFO, CURSOR_SHOWING, DI_NORMAL, ICONINFO,
    SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
};

use crate::live::{Frame, FromViewer};

/// A person touched the mouse or keyboard this recently: the viewer's input waits.
const LOCAL_USER_QUIET_MS: u32 = 3_000;
/// The access right a normal app loses while Windows shows the lock screen or an administrator prompt.
const DESKTOP_SWITCHDESKTOP: u32 = 0x0100;
const MONITORINFOF_PRIMARY: u32 = 1;

/// Left, top, width and height of every monitor together, in desktop pixels.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Desktop {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
}

pub fn desktop() -> Desktop {
    unsafe {
        Desktop {
            x: GetSystemMetrics(SM_XVIRTUALSCREEN),
            y: GetSystemMetrics(SM_YVIRTUALSCREEN),
            w: GetSystemMetrics(SM_CXVIRTUALSCREEN),
            h: GetSystemMetrics(SM_CYVIRTUALSCREEN),
        }
    }
}

/// The most pixels one picture may hold. A copy is four bytes a pixel, several times a second.
const MAX_PICTURE_PIXELS: i64 = 16_777_216;
/// The most monitors a viewer's picker lists.
const MAX_DISPLAYS: usize = 8;

/// Whether an area is small enough to copy as one picture.
pub fn fits(area: Desktop) -> bool {
    area.w > 0 && area.h > 0 && i64::from(area.w) * i64::from(area.h) <= MAX_PICTURE_PIXELS
}

/// One monitor: where it sits on the desktop and whether it is the main one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Display {
    pub area: Desktop,
    pub main: bool,
}

unsafe extern "system" fn collect(monitor: HMONITOR, _: HDC, _: *mut RECT, list: LPARAM) -> BOOL {
    let list = &mut *(list as *mut Vec<Display>);
    let mut info: MONITORINFO = zeroed();
    info.cbSize = size_of::<MONITORINFO>() as u32;
    if GetMonitorInfoW(monitor, &mut info) != 0 {
        let edge = info.rcMonitor;
        list.push(Display {
            area: Desktop { x: edge.left, y: edge.top, w: edge.right - edge.left, h: edge.bottom - edge.top },
            main: info.dwFlags & MONITORINFOF_PRIMARY != 0,
        });
    }
    1
}

/// Every monitor that fits in one picture, left to right then top to bottom, at most `MAX_DISPLAYS`.
/// A viewer names one by its place in this list, counted from 1.
pub fn displays() -> Vec<Display> {
    let mut list: Vec<Display> = Vec::new();
    unsafe {
        EnumDisplayMonitors(null_mut(), std::ptr::null(), Some(collect), &mut list as *mut Vec<Display> as LPARAM);
    }
    list.retain(|display| fits(display.area));
    list.sort_by_key(|display| (display.area.x, display.area.y));
    list.truncate(MAX_DISPLAYS);
    list
}

/// The place in `list`, from 1, of the monitor a session shows: the chosen one while it exists,
/// otherwise the main monitor, otherwise the first.
pub fn shown(list: &[Display], chosen: Option<u32>) -> Option<u32> {
    if list.is_empty() { return None; }
    if let Some(id) = chosen.filter(|id| *id >= 1 && (*id as usize) <= list.len()) { return Some(id); }
    Some(list.iter().position(|display| display.main).unwrap_or(0) as u32 + 1)
}

fn named_object(handle: HANDLE, name: &str) -> bool {
    let mut buffer = [0u16; 64];
    let mut needed = 0;
    if handle.is_null() || unsafe {
        GetUserObjectInformationW(handle, UOI_NAME, buffer.as_mut_ptr().cast(), size_of::<[u16; 64]>() as u32, &mut needed)
    } == 0 { return false; }
    let length = buffer.iter().position(|unit| *unit == 0).unwrap_or(buffer.len());
    String::from_utf16(&buffer[..length]).is_ok_and(|value| value.eq_ignore_ascii_case(name))
}

/// Only the ordinary input desktop of the application's interactive station is eligible.
pub fn screen_state() -> &'static str {
    unsafe {
        if !named_object(GetProcessWindowStation(), "WinSta0")
            || !named_object(GetThreadDesktop(GetCurrentThreadId()), "Default") {
            return "secure_screen";
        }
        let input = OpenInputDesktop(0, 0, DESKTOP_SWITCHDESKTOP | DESKTOP_READOBJECTS);
        if input.is_null() { return "secure_screen"; }
        let ordinary = named_object(input, "Default");
        CloseDesktop(input);
        if ordinary { "ok" } else { "secure_screen" }
    }
}

/// One picture of one area of the desktop with the mouse pointer drawn in.
pub fn capture(area: Desktop) -> Result<Frame, &'static str> {
    if screen_state() != "ok" { return Err("secure_screen"); }
    if !fits(area) {
        return Err("unsupported_screen_size");
    }
    unsafe {
        let screen = GetDC(null_mut());
        if screen.is_null() {
            return Err("no_screen");
        }
        let memory = CreateCompatibleDC(screen);
        let mut info: BITMAPINFO = zeroed();
        info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
        info.bmiHeader.biWidth = area.w;
        info.bmiHeader.biHeight = -area.h; // top row first
        info.bmiHeader.biPlanes = 1;
        info.bmiHeader.biBitCount = 32;
        let mut bits: *mut c_void = null_mut();
        let bitmap = CreateDIBSection(screen, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
        let mut result = Err("capture_failed");
        if !memory.is_null() && !bitmap.is_null() && !bits.is_null() {
            let before = SelectObject(memory, bitmap);
            if BitBlt(memory, 0, 0, area.w, area.h, screen, area.x, area.y, SRCCOPY | CAPTUREBLT) != 0 {
                draw_pointer(memory, area);
                GdiFlush();
                let length = area.w as usize * area.h as usize * 4;
                let bgrx = std::slice::from_raw_parts(bits as *const u8, length).to_vec();
                result = Ok(Frame { width: area.w as u32, height: area.h as u32, bgrx });
            }
            SelectObject(memory, before);
        }
        if !bitmap.is_null() {
            DeleteObject(bitmap);
        }
        if !memory.is_null() {
            DeleteDC(memory);
        }
        ReleaseDC(null_mut(), screen);
        result
    }
}

/// A screen copy leaves the pointer out, so a viewer could not see where a click will land.
unsafe fn draw_pointer(target: *mut c_void, area: Desktop) {
    let mut cursor: CURSORINFO = zeroed();
    cursor.cbSize = size_of::<CURSORINFO>() as u32;
    if GetCursorInfo(&mut cursor) == 0 || cursor.flags & CURSOR_SHOWING == 0 || cursor.hCursor.is_null() {
        return;
    }
    let mut icon: ICONINFO = zeroed();
    let (mut hot_x, mut hot_y) = (0, 0);
    if GetIconInfo(cursor.hCursor, &mut icon) != 0 {
        hot_x = icon.xHotspot as i32;
        hot_y = icon.yHotspot as i32;
        if !icon.hbmMask.is_null() {
            DeleteObject(icon.hbmMask);
        }
        if !icon.hbmColor.is_null() {
            DeleteObject(icon.hbmColor);
        }
    }
    DrawIconEx(
        target,
        cursor.ptScreenPos.x - area.x - hot_x,
        cursor.ptScreenPos.y - area.y - hot_y,
        cursor.hCursor,
        0,
        0,
        0,
        null_mut(),
        DI_NORMAL,
    );
}

/// Plays a viewer's input on this PC and tells it apart from the person sitting there.
#[derive(Default)]
pub struct Injector {
    buttons: u8,
    keys: Vec<u16>,
    /// Windows' tick count just after our last input, so that input does not count as the person's.
    last_sent_tick: Option<u32>,
}

impl Injector {
    /// True while the person at the PC has used the mouse or keyboard in the last few seconds.
    pub fn local_user_active(&self) -> bool {
        let mut last: LASTINPUTINFO = unsafe { zeroed() };
        last.cbSize = size_of::<LASTINPUTINFO>() as u32;
        if unsafe { GetLastInputInfo(&mut last) } == 0 {
            return true;
        }
        let now = unsafe { GetTickCount() };
        if now.wrapping_sub(last.dwTime) > LOCAL_USER_QUIET_MS {
            return false;
        }
        match self.last_sent_tick {
            // Input no later than our own last one is ours.
            Some(sent) => last.dwTime.wrapping_sub(sent) < u32::MAX / 2 && last.dwTime != sent,
            None => true,
        }
    }

    /// Plays one message that `live::admit` already let through. Coordinates are frame pixels.
    pub fn play(&mut self, message: &FromViewer, area: Desktop) {
        match message {
            FromViewer::Ack { .. } | FromViewer::Screen { .. } => {}
            FromViewer::Pointer { x, y, buttons, .. } => {
                let mut flags = MOUSEEVENTF_MOVE;
                for (bit, down, up) in [
                    (1u8, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP),
                    (2, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP),
                    (4, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP),
                ] {
                    match (self.buttons & bit != 0, buttons & bit != 0) {
                        (false, true) => flags |= down,
                        (true, false) => flags |= up,
                        _ => {}
                    }
                }
                self.buttons = *buttons;
                self.mouse(area, *x, *y, flags, 0);
            }
            FromViewer::Wheel { x, y, dx, dy, .. } => {
                self.mouse(area, *x, *y, MOUSEEVENTF_MOVE, 0);
                if *dy != 0 {
                    self.mouse(area, *x, *y, MOUSEEVENTF_WHEEL, *dy);
                }
                if *dx != 0 {
                    self.mouse(area, *x, *y, MOUSEEVENTF_HWHEEL, *dx);
                }
            }
            FromViewer::Key { code, down, .. } => {
                if *down {
                    if !self.keys.contains(code) {
                        self.keys.push(*code);
                    }
                } else {
                    self.keys.retain(|held| held != code);
                }
                self.key(*code, 0, if *down { 0 } else { KEYEVENTF_KEYUP });
            }
            FromViewer::Text { value, .. } => {
                for unit in value.encode_utf16() {
                    self.key(0, unit, KEYEVENTF_UNICODE);
                    self.key(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP);
                }
            }
        }
    }

    /// Lets go of every button and key the viewer still holds. Called when a session ends, the seat
    /// changes hands or the person at the PC takes over, so nothing stays pressed.
    pub fn release_all(&mut self) {
        let mut flags = 0;
        if self.buttons & 1 != 0 {
            flags |= MOUSEEVENTF_LEFTUP;
        }
        if self.buttons & 2 != 0 {
            flags |= MOUSEEVENTF_RIGHTUP;
        }
        if self.buttons & 4 != 0 {
            flags |= MOUSEEVENTF_MIDDLEUP;
        }
        self.buttons = 0;
        if flags != 0 {
            self.send(mouse_input(0, 0, flags, 0));
        }
        for code in std::mem::take(&mut self.keys) {
            self.key(code, 0, KEYEVENTF_KEYUP);
        }
    }

    fn mouse(&mut self, area: Desktop, x: i32, y: i32, flags: u32, wheel: i32) {
        // Absolute mouse input runs 0..65535 across all monitors together; the picture may be one of them.
        let whole = desktop();
        let across = |value: i32, size: i32| ((value as i64 * 65_535) / (size.max(2) as i64 - 1)).clamp(0, 65_535) as i32;
        let input = mouse_input(
            across(area.x - whole.x + x.clamp(0, area.w.max(1) - 1), whole.w),
            across(area.y - whole.y + y.clamp(0, area.h.max(1) - 1), whole.h),
            flags | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK,
            wheel,
        );
        self.send(input);
    }

    fn key(&mut self, code: u16, scan: u16, flags: u32) {
        let mut input: INPUT = unsafe { zeroed() };
        input.r#type = INPUT_KEYBOARD;
        input.Anonymous.ki.wVk = code;
        input.Anonymous.ki.wScan = scan;
        input.Anonymous.ki.dwFlags = flags;
        self.send(input);
    }

    fn send(&mut self, input: INPUT) {
        if screen_state() != "ok" { return; }
        unsafe {
            if SendInput(1, &input, size_of::<INPUT>() as i32) == 1 {
                self.last_sent_tick = Some(GetTickCount());
            }
        }
    }
}

fn mouse_input(dx: i32, dy: i32, flags: u32, wheel: i32) -> INPUT {
    let mut input: INPUT = unsafe { zeroed() };
    input.r#type = INPUT_MOUSE;
    input.Anonymous.mi.dx = dx;
    input.Anonymous.mi.dy = dy;
    input.Anonymous.mi.dwFlags = flags;
    input.Anonymous.mi.mouseData = wheel as _;
    input
}

/// This PC's screen, mouse and keyboard as one session uses them.
#[derive(Default)]
pub struct WinScreen {
    injector: Injector,
    /// The monitor a viewer picked, by its place in `displays()`. None is the main monitor.
    chosen: Option<u32>,
    /// What the last picture showed: the monitors then, which one, and its area.
    last: Option<(Vec<Display>, u32, Desktop)>,
}

impl crate::live_session::Screen for WinScreen {
    fn state(&self) -> &'static str {
        screen_state()
    }
    fn capture(&mut self) -> Result<Frame, &'static str> {
        let list = displays();
        // No monitor small enough for one picture: the session ends with a reason.
        let Some(id) = shown(&list, self.chosen) else { return Err("unsupported_screen_size") };
        let area = list[id as usize - 1].area;
        let frame = capture(area)?;
        self.last = Some((list, id, area));
        Ok(frame)
    }
    fn screens(&self) -> (u32, Vec<crate::live::Monitor>) {
        let Some((list, id, _)) = &self.last else { return (0, Vec::new()) };
        let monitors = list.iter().enumerate().map(|(at, display)| crate::live::Monitor {
            id: at as u32 + 1,
            w: display.area.w as u32,
            h: display.area.h as u32,
            main: display.main,
        }).collect();
        (*id, monitors)
    }
    fn choose(&mut self, id: u32) {
        if id >= 1 && id as usize <= displays().len() { self.chosen = Some(id); }
    }
    fn local_user_active(&self) -> bool {
        self.injector.local_user_active()
    }
    fn play(&mut self, message: &FromViewer) {
        // Input is aimed at the picture the viewer saw, so it lands on the monitor that picture showed.
        let Some((_, _, area)) = self.last else { return };
        if screen_state() == "ok" && !self.injector.local_user_active() {
            self.injector.play(message, area);
        }
    }
    fn release_all(&mut self) {
        self.injector.release_all();
    }
}
