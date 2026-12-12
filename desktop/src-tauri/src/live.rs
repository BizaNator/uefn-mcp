//! Live view, step 1: the parts that do not depend on Windows.
//!
//! A frame of the desktop is cut into tiles; only tiles that changed since the last frame are sent,
//! as JPEGs, with a full frame every few seconds. The viewer acknowledges frames, and the time an
//! acknowledgement takes drives picture quality, scale and rate down on a slow link and back up.
//! Input from the viewer is aimed at a frame number, so a click on a stale picture is dropped.
//! Design: docs/DESKTOP-LIVE-VIEW.md. Capture and input themselves are in `live_win.rs`.

use serde::{Deserialize, Serialize};

pub const TILE: u32 = 128;
/// A click aimed at a picture older than this many frames is not delivered.
pub const MAX_INPUT_LAG_FRAMES: u64 = 15;
const FULL_FRAME_EVERY_MS: u64 = 5_000;

/// One captured picture, 4 bytes a pixel in B, G, R, X order (what Windows hands back).
#[derive(Clone)]
pub struct Frame {
    pub width: u32,
    pub height: u32,
    pub bgrx: Vec<u8>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rect {
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
}

/// The tiles that differ between two frames, with neighbours in a row joined into one strip.
/// With no previous frame, or one of another size, the whole picture is one rect.
pub fn changed(previous: Option<&Frame>, current: &Frame) -> Vec<Rect> {
    let whole = vec![Rect { x: 0, y: 0, w: current.width, h: current.height }];
    let Some(previous) = previous else { return whole };
    if previous.width != current.width || previous.height != current.height {
        return whole;
    }
    let stride = current.width as usize * 4;
    let mut rects: Vec<Rect> = Vec::new();
    let mut ty = 0;
    while ty < current.height {
        let th = TILE.min(current.height - ty);
        let mut run: Option<Rect> = None;
        let mut tx = 0;
        while tx < current.width {
            let tw = TILE.min(current.width - tx);
            let differs = (ty..ty + th).any(|row| {
                let start = row as usize * stride + tx as usize * 4;
                current.bgrx[start..start + tw as usize * 4] != previous.bgrx[start..start + tw as usize * 4]
            });
            match (&mut run, differs) {
                (Some(rect), true) => rect.w += tw,
                (None, true) => run = Some(Rect { x: tx, y: ty, w: tw, h: th }),
                (Some(rect), false) => {
                    rects.push(*rect);
                    run = None;
                }
                (None, false) => {}
            }
            tx += tw;
        }
        if let Some(rect) = run {
            rects.push(rect);
        }
        ty += th;
    }
    rects
}

/// One rect of a frame as a JPEG, shrunk by `scale` (1, 2 or 4: every nth pixel).
pub fn encode(frame: &Frame, rect: Rect, quality: u8, scale: u32) -> Result<Vec<u8>, String> {
    let scale = scale.max(1);
    let (w, h) = (rect.w.div_ceil(scale), rect.h.div_ceil(scale));
    if w == 0 || h == 0 || w > u32::from(u16::MAX) || h > u32::from(u16::MAX) {
        return Err("rect_out_of_range".into());
    }
    let mut rgb = Vec::with_capacity((w * h * 3) as usize);
    for row in 0..h {
        let y = (rect.y + row * scale).min(frame.height - 1);
        for column in 0..w {
            let x = (rect.x + column * scale).min(frame.width - 1);
            let at = (y as usize * frame.width as usize + x as usize) * 4;
            rgb.extend_from_slice(&[frame.bgrx[at + 2], frame.bgrx[at + 1], frame.bgrx[at]]);
        }
    }
    let mut out = Vec::new();
    jpeg_encoder::Encoder::new(&mut out, quality)
        .encode(&rgb, w as u16, h as u16, jpeg_encoder::ColorType::Rgb)
        .map_err(|error| error.to_string())?;
    Ok(out)
}

/// Picture settings for a link, best first. A slow link walks down, a recovered one walks up.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Level {
    pub quality: u8,
    pub scale: u32,
    pub interval_ms: u64,
}

pub const LEVELS: [Level; 6] = [
    Level { quality: 80, scale: 1, interval_ms: 200 },
    Level { quality: 65, scale: 1, interval_ms: 250 },
    Level { quality: 50, scale: 1, interval_ms: 350 },
    Level { quality: 45, scale: 2, interval_ms: 500 },
    Level { quality: 35, scale: 2, interval_ms: 750 },
    Level { quality: 30, scale: 4, interval_ms: 1_000 },
];

/// Follows how long the viewer takes to acknowledge frames.
pub struct Pace {
    level: usize,
    good: u32,
}

impl Default for Pace {
    fn default() -> Self {
        // Start in the middle: a phone on a weak signal gets a picture at once, a fast link climbs.
        Self { level: 2, good: 0 }
    }
}

impl Pace {
    pub fn level(&self) -> Level {
        LEVELS[self.level]
    }

    /// One step lighter, for a picture that came out too big. False at the lightest level.
    pub fn lighter(&mut self) -> bool {
        let moved = self.level + 1 < LEVELS.len();
        if moved {
            self.level += 1;
            self.good = 0;
        }
        moved
    }

    /// `ack_ms`: the time from sending a frame to the viewer's acknowledgement of it.
    /// Returns true when the level changed (the next frame must then be a full one).
    pub fn acknowledged(&mut self, ack_ms: u64) -> bool {
        if ack_ms > 800 && self.level + 1 < LEVELS.len() {
            self.level += 1;
            self.good = 0;
            return true;
        }
        if ack_ms < 250 {
            self.good += 1;
            if self.good >= 10 && self.level > 0 {
                self.level -= 1;
                self.good = 0;
                return true;
            }
        } else {
            self.good = 0;
        }
        false
    }
}

/// What the PC sends. Picture bytes travel as a binary message right after their `Frame` header.
#[derive(Debug, Serialize, PartialEq)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum ToViewer {
    /// `screen` is the monitor in the picture and `screens` every monitor a viewer may pick, left to right.
    Hello { w: u32, h: u32, privacy_mode: bool, screen: u32, screens: Vec<Monitor> },
    Frame { seq: u64, scale: u32, full: bool, rects: Vec<Rect>, bytes: Vec<u32> },
    /// ok | locked | elevation: what the PC can show right now.
    State { screen: &'static str, holder: Option<String> },
    Bye { reason: &'static str },
}

/// One monitor of the PC as a viewer's picker shows it. `id` counts from 1, left to right.
#[derive(Clone, Copy, Debug, Serialize, PartialEq, Eq)]
pub struct Monitor {
    pub id: u32,
    pub w: u32,
    pub h: u32,
    pub main: bool,
}

/// What a viewer may send. Everything but `Ack` and `Screen` is honoured only while that viewer holds the seat.
#[derive(Debug, Deserialize, PartialEq)]
#[serde(tag = "t", rename_all = "snake_case")]
pub enum FromViewer {
    Ack { seq: u64 },
    /// x and y in desktop pixels of the frame `seq`; `buttons` is a bit set: 1 left, 2 right, 4 middle.
    Pointer { seq: u64, x: i32, y: i32, buttons: u8 },
    Wheel { seq: u64, x: i32, y: i32, dx: i32, dy: i32 },
    /// A Windows virtual-key code.
    Key { seq: u64, code: u16, down: bool },
    /// Typed or pasted text, as from a phone's text box. At most 512 characters a message.
    Text { seq: u64, value: String },
    /// Show this monitor. Anyone watching may ask: it changes the picture, never the PC.
    Screen { id: u32 },
}

impl FromViewer {
    fn seq(&self) -> u64 {
        match self {
            Self::Ack { seq }
            | Self::Pointer { seq, .. }
            | Self::Wheel { seq, .. }
            | Self::Key { seq, .. }
            | Self::Text { seq, .. } => *seq,
            Self::Screen { .. } => 0,
        }
    }
}

/// The input a session lets through, or the reason it is dropped. Pure, so the rules are tested here.
pub fn admit(message: &FromViewer, latest_seq: u64, holds_seat: bool, local_user_active: bool, size: (u32, u32)) -> Result<(), &'static str> {
    if matches!(message, FromViewer::Ack { .. } | FromViewer::Screen { .. }) {
        return Ok(());
    }
    if !holds_seat {
        return Err("not_holder");
    }
    if local_user_active {
        return Err("local_user_active");
    }
    let seq = message.seq();
    if seq > latest_seq || latest_seq - seq > MAX_INPUT_LAG_FRAMES {
        return Err("stale_picture");
    }
    match message {
        FromViewer::Pointer { x, y, buttons, .. } => {
            let inside = *x >= 0 && *y >= 0 && (*x as u32) < size.0 && (*y as u32) < size.1;
            if !inside || *buttons > 7 {
                return Err("out_of_range");
            }
        }
        FromViewer::Wheel { x, y, dx, dy, .. } => {
            let inside = *x >= 0 && *y >= 0 && (*x as u32) < size.0 && (*y as u32) < size.1;
            if !inside || dx.abs() > 4_800 || dy.abs() > 4_800 {
                return Err("out_of_range");
            }
        }
        FromViewer::Key { code, .. } => {
            // Left and right Windows keys: a remote viewer never opens the Start menu's shortcuts
            // (Win+L would lock the PC it is trying to help).
            if *code == 0 || *code > 0xFE || *code == 0x5B || *code == 0x5C {
                return Err("out_of_range");
            }
        }
        FromViewer::Text { value, .. } => {
            if value.is_empty() || value.chars().count() > 512 {
                return Err("out_of_range");
            }
        }
        FromViewer::Ack { .. } | FromViewer::Screen { .. } => {}
    }
    Ok(())
}

/// Builds the frames of one session.
#[derive(Default)]
pub struct Stream {
    previous: Option<Frame>,
    seq: u64,
    last_full_ms: u64,
    pub pace: Pace,
    force_full: bool,
}

pub struct Packet {
    pub header: ToViewer,
    pub pictures: Vec<Vec<u8>>,
}

impl Stream {
    pub fn seq(&self) -> u64 {
        self.seq
    }

    /// The next packet is a whole picture: a viewer joined, or the screen changed size.
    pub fn refresh(&mut self) {
        self.force_full = true;
    }

    pub fn acknowledged(&mut self, ack_ms: u64) {
        if self.pace.acknowledged(ack_ms) {
            self.force_full = true;
        }
    }

    /// The next packet for a captured frame, or None when nothing changed.
    pub fn next(&mut self, frame: Frame, now_ms: u64) -> Result<Option<Packet>, String> {
        let full = self.force_full || self.previous.is_none() || now_ms.saturating_sub(self.last_full_ms) >= FULL_FRAME_EVERY_MS;
        let rects = changed(if full { None } else { self.previous.as_ref() }, &frame);
        if rects.is_empty() {
            return Ok(None);
        }
        let level = self.pace.level();
        let pictures = rects
            .iter()
            .map(|rect| encode(&frame, *rect, level.quality, level.scale))
            .collect::<Result<Vec<_>, _>>()?;
        self.seq += 1;
        if full {
            self.last_full_ms = now_ms;
            self.force_full = false;
        }
        self.previous = Some(frame);
        Ok(Some(Packet {
            header: ToViewer::Frame {
                seq: self.seq,
                scale: level.scale,
                full,
                rects,
                bytes: pictures.iter().map(|picture| picture.len() as u32).collect(),
            },
            pictures,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(width: u32, height: u32, fill: u8) -> Frame {
        Frame { width, height, bgrx: vec![fill; (width * height * 4) as usize] }
    }

    fn paint(frame: &mut Frame, x: u32, y: u32) {
        let at = ((y * frame.width + x) * 4) as usize;
        frame.bgrx[at] = 255;
    }

    #[test]
    fn only_changed_tiles_are_sent_and_neighbours_join() {
        let before = frame(400, 300, 10);
        assert!(changed(Some(&before), &before.clone()).is_empty());
        let mut after = before.clone();
        paint(&mut after, 5, 5);
        paint(&mut after, 130, 5);
        paint(&mut after, 399, 299);
        assert_eq!(
            changed(Some(&before), &after),
            vec![Rect { x: 0, y: 0, w: 256, h: 128 }, Rect { x: 384, y: 256, w: 16, h: 44 }]
        );
        assert_eq!(changed(None, &after), vec![Rect { x: 0, y: 0, w: 400, h: 300 }]);
        assert_eq!(changed(Some(&frame(200, 300, 10)), &after).len(), 1);
    }

    #[test]
    fn a_rect_encodes_to_a_jpeg_at_each_scale() {
        let picture = frame(300, 200, 90);
        for scale in [1, 2, 4] {
            let bytes = encode(&picture, Rect { x: 0, y: 0, w: 300, h: 200 }, 50, scale).unwrap();
            assert_eq!(&bytes[..2], &[0xFF, 0xD8]);
        }
        let edge = encode(&picture, Rect { x: 256, y: 128, w: 44, h: 72 }, 50, 4).unwrap();
        assert_eq!(&edge[..2], &[0xFF, 0xD8]);
    }

    #[test]
    fn a_slow_link_steps_down_and_a_recovered_one_steps_up() {
        let mut pace = Pace::default();
        let start = pace.level();
        assert!(pace.acknowledged(1_200));
        assert!(pace.level().interval_ms > start.interval_ms);
        for _ in 0..10 {
            pace.acknowledged(2_000);
        }
        assert_eq!(pace.level(), LEVELS[LEVELS.len() - 1]);
        for _ in 0..9 {
            assert!(!pace.acknowledged(100));
        }
        assert!(pace.acknowledged(100));
        assert_eq!(pace.level(), LEVELS[LEVELS.len() - 2]);
        pace.acknowledged(400); // neither slow nor fast: the count starts again
        for _ in 0..9 {
            assert!(!pace.acknowledged(100));
        }
    }

    #[test]
    fn input_needs_the_seat_a_fresh_picture_and_a_quiet_local_user() {
        let size = (1920, 1080);
        let click = FromViewer::Pointer { seq: 40, x: 10, y: 10, buttons: 1 };
        assert_eq!(admit(&click, 40, true, false, size), Ok(()));
        assert_eq!(admit(&click, 40, false, false, size), Err("not_holder"));
        assert_eq!(admit(&click, 40, true, true, size), Err("local_user_active"));
        assert_eq!(admit(&click, 56, true, false, size), Err("stale_picture"));
        assert_eq!(admit(&click, 39, true, false, size), Err("stale_picture"));
        assert_eq!(admit(&FromViewer::Pointer { seq: 40, x: 1920, y: 0, buttons: 1 }, 40, true, false, size), Err("out_of_range"));
        assert_eq!(admit(&FromViewer::Key { seq: 40, code: 0x5B, down: true }, 40, true, false, size), Err("out_of_range"));
        assert_eq!(admit(&FromViewer::Key { seq: 40, code: 0x41, down: true }, 40, true, false, size), Ok(()));
        assert_eq!(admit(&FromViewer::Text { seq: 40, value: "482 913".into() }, 40, true, false, size), Ok(()));
        assert_eq!(admit(&FromViewer::Text { seq: 40, value: "x".repeat(513) }, 40, true, false, size), Err("out_of_range"));
        // Watching needs no seat.
        assert_eq!(admit(&FromViewer::Ack { seq: 1 }, 40, false, true, size), Ok(()));
    }

    #[test]
    fn messages_have_the_documented_shape() {
        let parsed: FromViewer = serde_json::from_str(r#"{"t":"pointer","seq":3,"x":5,"y":6,"buttons":1}"#).unwrap();
        assert_eq!(parsed, FromViewer::Pointer { seq: 3, x: 5, y: 6, buttons: 1 });
        assert!(serde_json::from_str::<FromViewer>(r#"{"t":"run","cmd":"x"}"#).is_err());
        assert_eq!(serde_json::from_str::<FromViewer>(r#"{"t":"screen","id":2}"#).unwrap(), FromViewer::Screen { id: 2 });
        let hello = serde_json::to_string(&ToViewer::Hello { w: 2, h: 1, privacy_mode: false, screen: 1, screens: vec![Monitor { id: 1, w: 2, h: 1, main: true }] }).unwrap();
        assert_eq!(hello, r#"{"t":"hello","w":2,"h":1,"privacy_mode":false,"screen":1,"screens":[{"id":1,"w":2,"h":1,"main":true}]}"#);
    }

    #[test]
    fn a_stream_sends_a_full_frame_first_then_changes_then_a_full_frame_again() {
        let mut stream = Stream::default();
        let first = stream.next(frame(300, 200, 1), 0).unwrap().unwrap();
        assert!(matches!(first.header, ToViewer::Frame { seq: 1, full: true, .. }));
        assert!(stream.next(frame(300, 200, 1), 100).unwrap().is_none());
        let mut moved = frame(300, 200, 1);
        paint(&mut moved, 290, 190);
        let second = stream.next(moved.clone(), 200).unwrap().unwrap();
        match second.header {
            ToViewer::Frame { seq, full, rects, bytes, .. } => {
                assert_eq!((seq, full), (2, false));
                assert_eq!(rects, vec![Rect { x: 256, y: 128, w: 44, h: 72 }]);
                assert_eq!(bytes.len(), second.pictures.len());
            }
            other => panic!("{other:?}"),
        }
        let third = stream.next(moved.clone(), 5_300).unwrap().unwrap();
        assert!(matches!(third.header, ToViewer::Frame { seq: 3, full: true, .. }));
        // A change of level forces a full frame, because the scale may have changed.
        stream.acknowledged(5_000);
        let fourth = stream.next(moved, 5_400).unwrap().unwrap();
        assert!(matches!(fourth.header, ToViewer::Frame { full: true, .. }));
    }
}
