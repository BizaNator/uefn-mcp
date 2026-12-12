//! Live view, step 1: what only Windows can do. Capture of the whole desktop, the mouse pointer drawn
//! into it, the viewer's input played back, and the two facts a session has to know about the PC:
//! whether a person is using it right now and whether Windows is showing a screen no app may see.
//!
//! The app runs as the signed-in user, so the lock screen and administrator prompts are out of reach
//! by design (docs/DESKTOP-LIVE-VIEW.md). `screen_state` says so instead of sending a black picture.

use std::ffi::c_void;
use std::mem::{size_of, zeroed};
use std::ptr::null_mut;

use windows_sys::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GdiFlush, GetDC, ReleaseDC,
    SelectObject, BITMAPINFO, BITMAPINFOHEADER, CAPTUREBLT, DIB_RGB_COLORS, SRCCOPY,
};
use windows_sys::Win32::System::StationsAndDesktops::{CloseDesktop, OpenInputDesktop};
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

/// "ok", or "secure_screen" while the lock screen or an administrator prompt is up.
pub fn screen_state() -> &'static str {
    unsafe {
        let input = OpenInputDesktop(0, 0, DESKTOP_SWITCHDESKTOP);
        if input.is_null() {
            return "secure_screen";
        }
        CloseDesktop(input);
        "ok"
    }
}

/// One picture of the whole desktop with the mouse pointer drawn in.
pub fn capture() -> Result<Frame, &'static str> {
    let area = desktop();
    if area.w <= 0 || area.h <= 0 {
        return Err("no_screen");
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
            return false;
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
    pub fn play(&mut self, message: &FromViewer) {
        let area = desktop();
        match message {
            FromViewer::Ack { .. } => {}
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
        // Absolute mouse input runs 0..65535 across all monitors together.
        let across = |value: i32, size: i32| ((value as i64 * 65_535) / (size.max(2) as i64 - 1)) as i32;
        let input = mouse_input(
            across(x, area.w),
            across(y, area.h),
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
        unsafe {
            SendInput(1, &input, size_of::<INPUT>() as i32);
            let mut last: LASTINPUTINFO = zeroed();
            last.cbSize = size_of::<LASTINPUTINFO>() as u32;
            self.last_sent_tick = Some(if GetLastInputInfo(&mut last) != 0 { last.dwTime } else { GetTickCount() });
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
}

impl crate::live_session::Screen for WinScreen {
    fn state(&self) -> &'static str {
        screen_state()
    }
    fn capture(&mut self) -> Result<Frame, &'static str> {
        capture()
    }
    fn local_user_active(&self) -> bool {
        self.injector.local_user_active()
    }
    fn play(&mut self, message: &FromViewer) {
        self.injector.play(message);
    }
    fn release_all(&mut self) {
        self.injector.release_all();
    }
}
