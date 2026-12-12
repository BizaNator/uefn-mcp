//! Live view, step 1: one session between this PC and the people watching it in the Portal.
//!
//! The client's check-in is told when a signed-in person opened this PC's live view. It leaves the
//! short-lived offer in `live-session.json`; the app picks it up, connects out to the hosted relay
//! and streams the desktop until the last viewer leaves, the person at the PC presses Stop, or the
//! owner's switches say no. The app never listens for a connection and holds no account credential:
//! the offer's ticket opens this one session only.
//!
//! Everything here is independent of Windows, so the rules are tested where the app is built.
//! Design: docs/DESKTOP-LIVE-VIEW.md. Wire format: `live.rs`.

use std::collections::VecDeque;
use std::io::{ErrorKind, Read, Write};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tungstenite::{Message, WebSocket};

use crate::live::{admit, Frame, FromViewer, Monitor, Stream, ToViewer};

/// The only relay a session is ever opened to.
const RELAY_HOST: &str = "uefnmcp.com";
const PC_SOCKET_PATH: &str = "/mcp-api/machines/live/pc";
pub const PROTOCOL: &str = "uefnmcp-live";
/// An offer older than this was for a viewer who has given up.
const OFFER_FRESH_MS: i64 = 3 * 60_000;
/// One picture message stays under this; a bigger one means the link gets a lighter picture next.
const MAX_PICTURE_BYTES: usize = 1_500_000;
/// Frames the viewer has not acknowledged yet. More than this and the PC waits instead of piling up.
const MAX_UNACKNOWLEDGED: usize = 2;
const ACK_GIVEN_UP_MS: u64 = 5_000;
const KEEP_ALIVE: Duration = Duration::from_secs(20);
/// With nobody watching, the relay closes the session; the PC does not hold it open longer either.
const NOBODY_WATCHING: Duration = Duration::from_secs(150);
const MAX_MESSAGES_PER_BATCH: usize = 16;
/// Screen copies that keep failing this long end the session with a reason.
const CAPTURE_GIVEN_UP: Duration = Duration::from_secs(10);

/// What the client's check-in was handed for this PC.
#[derive(Clone, Debug, Deserialize)]
pub struct Offer {
    pub hub: String,
    pub session_id: String,
    pub ticket: String,
    pub socket: String,
    pub protocol: String,
    pub origin: String,
    #[serde(default)]
    pub written_at: i64,
}

fn plain(value: &str, extra: &str, max: usize) -> bool {
    !value.is_empty() && value.len() <= max && value.chars().all(|c| c.is_ascii_alphanumeric() || extra.contains(c))
}

fn query_value(value: &str) -> String {
    value
        .bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

impl Offer {
    /// The address to connect to, or why this offer is not one the app follows. An offer can only
    /// lead to the fixed relay: nothing in the file chooses a host or a path.
    pub fn address(&self, now_ms: i64) -> Result<String, &'static str> {
        if self.origin != format!("https://{RELAY_HOST}") || self.socket != PC_SOCKET_PATH || self.protocol != PROTOCOL {
            return Err("unknown_relay");
        }
        if !plain(&self.ticket, "-_.~", 256) || !plain(&self.session_id, "-_", 128) {
            return Err("bad_offer");
        }
        if self.hub.is_empty() || self.hub.len() > 512 || self.hub.chars().any(char::is_control) {
            return Err("bad_offer");
        }
        if now_ms.saturating_sub(self.written_at) > OFFER_FRESH_MS || self.written_at.saturating_sub(now_ms) > 60_000 {
            return Err("stale_offer");
        }
        Ok(format!("wss://{RELAY_HOST}{PC_SOCKET_PATH}?h={}&s={}", query_value(&self.hub), query_value(&self.session_id)))
    }
}

/// The screen of this PC, as a session needs it. `live_win.rs` is the real one.
pub trait Screen {
    /// "ok", or what Windows is showing that no app may see.
    fn state(&self) -> &'static str;
    fn capture(&mut self) -> Result<Frame, &'static str>;
    /// The monitor in the last picture and every monitor a viewer may pick.
    fn screens(&self) -> (u32, Vec<Monitor>) { (0, Vec::new()) }
    /// Show this monitor from the next picture on. An unknown one changes nothing.
    fn choose(&mut self, _id: u32) {}
    fn local_user_active(&self) -> bool;
    fn play(&mut self, message: &FromViewer);
    fn release_all(&mut self);
}

/// What the owner of the PC allows right now. Asked again all through a session.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Policy {
    /// Why the session must end now, if it must.
    pub end: Option<&'static str>,
    /// Whether a viewer's mouse and keyboard reach this PC.
    pub input: bool,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Viewer {
    pub name: String,
    #[serde(default)]
    pub control: bool,
}

/// Who is watching, for the bar at the top of the screen.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Watching {
    pub viewers: Vec<Viewer>,
}

impl Watching {
    pub fn holder(&self) -> Option<&str> {
        self.viewers.iter().find(|viewer| viewer.control).map(|viewer| viewer.name.as_str())
    }

    /// The one line the person at the PC reads.
    pub fn words(&self) -> String {
        let names = |list: Vec<&str>| match list.len() {
            0 => String::new(),
            1 => list[0].to_string(),
            2 => format!("{} and {}", list[0], list[1]),
            n => format!("{} and {} others", list[0], n - 1),
        };
        match (self.holder(), self.viewers.len()) {
            (_, 0) => "Live view is open. Nobody is watching yet".into(),
            (Some(holder), 1) => format!("{holder} is controlling this PC"),
            (Some(holder), n) => format!("{holder} is controlling this PC. {} watching", n - 1),
            (None, n) => {
                let list = names(self.viewers.iter().map(|viewer| viewer.name.as_str()).collect());
                format!("{list} {} watching this PC", if n == 1 { "is" } else { "are" })
            }
        }
    }
}

fn viewers_of(message: &Value) -> Watching {
    let viewers = message
        .get("list")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .take(8)
                .filter_map(|entry| {
                    let name: String = entry.get("name")?.as_str()?.chars().filter(|c| !c.is_control()).take(60).collect();
                    Some(Viewer { name: if name.trim().is_empty() { "Someone".into() } else { name }, control: entry.get("control").and_then(Value::as_bool).unwrap_or(false) })
                })
                .collect()
        })
        .unwrap_or_default();
    Watching { viewers }
}

fn waiting(error: &tungstenite::Error) -> bool {
    matches!(error, tungstenite::Error::Io(io) if matches!(io.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut))
}

fn send<S: Read + Write>(socket: &mut WebSocket<S>, message: &ToViewer) -> Result<(), &'static str> {
    let text = serde_json::to_string(message).map_err(|_| "encode_failed")?;
    socket.send(Message::text(text)).map_err(|_| "connection_lost")
}

/// Runs one session on a connected socket whose reads time out after a few milliseconds.
/// Returns why it ended. Input is always let go of before returning.
pub fn run<S: Read + Write>(
    socket: &mut WebSocket<S>,
    screen: &mut dyn Screen,
    policy: &mut dyn FnMut() -> Policy,
    watching: &mut dyn FnMut(&Watching),
) -> &'static str {
    let reason = session(socket, screen, policy, watching);
    screen.release_all();
    if matches!(reason, "stopped_at_pc" | "off_at_pc" | "paused_at_pc" | "capture_failed") {
        let _ = send(socket, &ToViewer::Bye { reason });
    }
    let _ = socket.close(None);
    let _ = socket.flush();
    reason
}

fn session<S: Read + Write>(
    socket: &mut WebSocket<S>,
    screen: &mut dyn Screen,
    policy: &mut dyn FnMut() -> Policy,
    watching: &mut dyn FnMut(&Watching),
) -> &'static str {
    let started = Instant::now();
    let now_ms = || started.elapsed().as_millis() as u64;
    let mut allowed = policy();
    if let Some(reason) = allowed.end { return reason; }
    // Wait for an authenticated viewer before copying any pixels.
    let mut size = (0, 0);

    let mut stream = Stream::default();
    let mut people = Watching::default();
    let mut sent: VecDeque<(u64, u64)> = VecDeque::new();
    let mut shown_state = "";
    let mut next_frame_ms = 0u64;
    let mut last_keep_alive = Instant::now();
    let mut nobody_since = Some(Instant::now());
    let mut failing_since: Option<Instant> = None;
    let mut shown: (u32, Vec<Monitor>) = (0, Vec::new());
    let mut held: Option<String> = None;
    let mut local_first = false;

    loop {
        let next = policy();
        if let Some(reason) = next.end { return reason; }
        if allowed.input && !next.input { screen.release_all(); }
        allowed = next;
        // The person at the PC takes priority even while the remote side is quiet.
        let local = held.is_some() && screen.local_user_active();
        if local && !local_first { screen.release_all(); }
        local_first = local;

        // A busy relay cannot starve local Stop and policy.
        for _ in 0..MAX_MESSAGES_PER_BATCH {
            let message = match socket.read() {
                Ok(message) => message,
                Err(error) if waiting(&error) => break,
                Err(_) => return "connection_lost",
            };
            let text = match message {
                Message::Text(text) => text,
                Message::Close(_) => return "closed_by_relay",
                _ => continue,
            };
            if text.as_str() == "pong" {
                continue;
            }
            let Ok(value) = serde_json::from_str::<Value>(text.as_str()) else { continue };
            match value.get("t").and_then(Value::as_str) {
                Some("viewers") => {
                    let next = viewers_of(&value);
                    let holder = next.holder().map(str::to_string);
                    if holder != held || held.is_some() {
                        // The seat may have changed hands, also between two people with one display
                        // name: nothing the last holder pressed stays pressed.
                        screen.release_all();
                        held = holder;
                    }
                    nobody_since = if next.viewers.is_empty() { nobody_since.or(Some(Instant::now())) } else { None };
                    if next != people {
                        people = next;
                        watching(&people);
                    }
                }
                Some("refresh") => {
                    stream.refresh();
                    next_frame_ms = 0;
                }
                Some("bye") => return "closed_by_relay",
                _ => {
                    let Ok(input) = serde_json::from_value::<FromViewer>(value) else { continue };
                    if let FromViewer::Screen { id } = input {
                        // Nothing pressed on one monitor stays pressed while another is shown.
                        screen.release_all();
                        screen.choose(id);
                        stream.refresh();
                        next_frame_ms = 0;
                        continue;
                    }
                    if let FromViewer::Ack { seq } = input {
                        while let Some((oldest, at)) = sent.front().copied() {
                            if oldest > seq {
                                break;
                            }
                            sent.pop_front();
                            if oldest == seq {
                                stream.acknowledged(now_ms().saturating_sub(at));
                            }
                        }
                        continue;
                    }
                    // The relay passes input from the person in control only; the PC still checks its own rules.
                    let next = policy();
                    if let Some(reason) = next.end { return reason; }
                    if allowed.input && !next.input { screen.release_all(); }
                    allowed = next;
                    if !allowed.input || shown_state != "ok" || screen.state() != "ok" {
                        screen.release_all();
                        continue;
                    }
                    if screen.local_user_active() {
                        screen.release_all();
                        continue;
                    }
                    if admit(&input, stream.seq(), held.is_some(), false, size).is_ok() {
                        screen.play(&input);
                    }
                }
            }
        }

        if nobody_since.is_some_and(|since| since.elapsed() >= NOBODY_WATCHING) {
            return "no_viewer";
        }
        if last_keep_alive.elapsed() >= KEEP_ALIVE {
            last_keep_alive = Instant::now();
            if socket.send(Message::text("ping")).is_err() {
                return "connection_lost";
            }
        }
        if people.viewers.is_empty() || now_ms() < next_frame_ms {
            continue;
        }

        // A viewer that stopped answering is on a link that cannot keep up: lighter pictures.
        if sent.front().is_some_and(|(_, at)| now_ms().saturating_sub(*at) >= ACK_GIVEN_UP_MS) {
            sent.clear();
            stream.acknowledged(ACK_GIVEN_UP_MS);
        }
        if sent.len() >= MAX_UNACKNOWLEDGED {
            continue;
        }
        next_frame_ms = now_ms() + stream.pace.level().interval_ms;

        let state = match screen.state() {
            "ok" => "ok",
            _ => "locked",
        };
        if state != shown_state {
            shown_state = state;
            if state != "ok" {
                screen.release_all();
            }
            if send(socket, &ToViewer::State { screen: state, holder: held.clone() }).is_err() {
                return "connection_lost";
            }
            stream.refresh();
        }
        if state != "ok" {
            continue;
        }
        if let Some(reason) = policy().end { return reason; }
        let frame = match screen.capture() {
            Ok(frame) => { failing_since = None; frame }
            // A picture this PC can never make ends the session with a reason instead of a black page.
            Err("unsupported_screen_size") => return "capture_failed",
            // The screen changed under the copy (a display switched): the next tries decide, for a while.
            Err(_) => {
                if failing_since.get_or_insert_with(Instant::now).elapsed() >= CAPTURE_GIVEN_UP { return "capture_failed"; }
                continue;
            }
        };
        let (current, monitors) = screen.screens();
        if (frame.width, frame.height) != size || (current, &monitors) != (shown.0, &shown.1) {
            size = (frame.width, frame.height);
            shown = (current, monitors.clone());
            if send(socket, &ToViewer::Hello { w: size.0, h: size.1, privacy_mode: false, screen: current, screens: monitors }).is_err() {
                return "connection_lost";
            }
            stream.refresh();
        }
        let packet = match stream.next(frame, now_ms()) {
            Ok(Some(packet)) => packet,
            Ok(None) => continue,
            Err(_) => return "capture_failed",
        };
        let total: usize = packet.pictures.iter().map(Vec::len).sum();
        if total > MAX_PICTURE_BYTES && stream.pace.lighter() {
            stream.refresh();
            next_frame_ms = 0;
            continue;
        }
        if let Some(reason) = policy().end { return reason; }
        if screen.state() != "ok" { continue; }
        let ToViewer::Frame { seq, .. } = &packet.header else { continue };
        let seq = *seq;
        let mut bytes = Vec::with_capacity(total);
        for picture in &packet.pictures {
            bytes.extend_from_slice(picture);
        }
        if send(socket, &packet.header).is_err() || socket.send(Message::binary(bytes)).is_err() {
            return "connection_lost";
        }
        sent.push_back((seq, now_ms()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::{TcpListener, TcpStream};
    use std::sync::mpsc;

    fn offer() -> Offer {
        Offer {
            hub: "live:discord_1:Eros PC".into(),
            session_id: "abc-123".into(),
            ticket: "tick_et-1".into(),
            socket: PC_SOCKET_PATH.into(),
            protocol: PROTOCOL.into(),
            origin: "https://uefnmcp.com".into(),
            written_at: 1_000_000,
        }
    }

    #[test]
    fn an_offer_only_ever_leads_to_the_fixed_relay() {
        assert_eq!(
            offer().address(1_000_500).unwrap(),
            "wss://uefnmcp.com/mcp-api/machines/live/pc?h=live%3Adiscord_1%3AEros%20PC&s=abc-123"
        );
        for change in [
            |o: &mut Offer| o.origin = "https://uefnmcp.com.example.net".into(),
            |o: &mut Offer| o.origin = "http://uefnmcp.com".into(),
            |o: &mut Offer| o.socket = "/mcp-api/machines/live/viewer".into(),
            |o: &mut Offer| o.socket = "//example.net/x".into(),
            |o: &mut Offer| o.protocol = "other".into(),
        ] {
            let mut changed = offer();
            change(&mut changed);
            assert_eq!(changed.address(1_000_500), Err("unknown_relay"));
        }
        let mut bad = offer();
        bad.ticket = "a, b".into();
        assert_eq!(bad.address(1_000_500), Err("bad_offer"));
        let mut bad = offer();
        bad.session_id = "a&h=other".into();
        assert_eq!(bad.address(1_000_500), Err("bad_offer"));
        assert_eq!(offer().address(1_000_000 + OFFER_FRESH_MS + 1), Err("stale_offer"));
    }

    #[test]
    fn the_bar_says_who_is_watching_and_who_controls() {
        let people = |list: &[(&str, bool)]| Watching { viewers: list.iter().map(|(name, control)| Viewer { name: name.to_string(), control: *control }).collect() };
        assert_eq!(people(&[]).words(), "Live view is open. Nobody is watching yet");
        assert_eq!(people(&[("Brandon", false)]).words(), "Brandon is watching this PC");
        assert_eq!(people(&[("Brandon", false), ("Kris", false)]).words(), "Brandon and Kris are watching this PC");
        assert_eq!(people(&[("Brandon", true)]).words(), "Brandon is controlling this PC");
        assert_eq!(people(&[("Brandon", true), ("Kris", false), ("Sam", false)]).words(), "Brandon is controlling this PC. 2 watching");
    }

    #[derive(Default)]
    struct Fake {
        tick: u8,
        locked: bool,
        local_user: bool,
        too_large: bool,
        monitor: u32,
        played: Vec<String>,
        released: u32,
    }

    impl Screen for Fake {
        fn state(&self) -> &'static str {
            if self.locked { "secure_screen" } else { "ok" }
        }
        fn capture(&mut self) -> Result<Frame, &'static str> {
            if self.too_large { return Err("unsupported_screen_size"); }
            self.tick = self.tick.wrapping_add(40);
            let width = if self.monitor == 2 { 128 } else { 256 };
            Ok(Frame { width, height: 128, bgrx: vec![self.tick; width as usize * 128 * 4] })
        }
        fn screens(&self) -> (u32, Vec<Monitor>) {
            (self.monitor.max(1), vec![Monitor { id: 1, w: 256, h: 128, main: true }, Monitor { id: 2, w: 128, h: 128, main: false }])
        }
        fn choose(&mut self, id: u32) {
            if (1..=2).contains(&id) { self.monitor = id; }
        }
        fn local_user_active(&self) -> bool {
            self.local_user
        }
        fn play(&mut self, message: &FromViewer) {
            self.played.push(format!("{message:?}"));
        }
        fn release_all(&mut self) {
            self.released += 1;
        }
    }

    /// A stand-in relay: runs `script` against the server end of a real socket while the session runs.
    fn with_relay(script: impl FnOnce(&mut WebSocket<TcpStream>) + Send + 'static, screen: &mut Fake, policy: &mut dyn FnMut() -> Policy) -> (&'static str, Vec<Watching>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let relay = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
            let mut socket = tungstenite::accept(stream).unwrap();
            script(&mut socket);
        });
        let stream = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let (mut socket, _) = tungstenite::client(format!("ws://127.0.0.1:{port}/"), stream).unwrap();
        socket.get_ref().set_read_timeout(Some(Duration::from_millis(10))).unwrap();
        let mut seen = Vec::new();
        let reason = run(&mut socket, screen, policy, &mut |people| seen.push(people.clone()));
        relay.join().unwrap();
        (reason, seen)
    }

    fn text(socket: &mut WebSocket<TcpStream>) -> Value {
        loop {
            match socket.read().unwrap() {
                Message::Text(text) if text.as_str() != "ping" => return serde_json::from_str(text.as_str()).unwrap(),
                Message::Close(_) => return serde_json::json!({ "t": "closed" }),
                _ => {}
            }
        }
    }

    fn frame(socket: &mut WebSocket<TcpStream>) -> (Value, usize) {
        loop {
            let header = text(socket);
            if header["t"] == "frame" {
                let Message::Binary(bytes) = socket.read().unwrap() else { panic!("pictures follow their header") };
                return (header, bytes.len());
            }
            assert_ne!(header["t"], "closed", "the session ended before a picture");
        }
    }

    const OPEN: Policy = Policy { end: None, input: true };

    #[test]
    fn a_screen_that_cannot_be_copied_ends_the_session_with_a_reason() {
        let mut screen = Fake { too_large: true, ..Fake::default() };
        let (reason, _) = with_relay(
            |socket| {
                socket.send(Message::text(r#"{"t":"viewers","list":[{"name":"Brandon","control":false}],"holder":null,"pc":true}"#)).unwrap();
                assert_eq!(text(socket)["t"], "state");
                assert_eq!(text(socket), serde_json::json!({ "t": "bye", "reason": "capture_failed" }));
            },
            &mut screen,
            &mut || Policy { end: None, input: true },
        );
        assert_eq!(reason, "capture_failed");
    }

    #[test]
    fn a_viewer_who_only_watches_can_pick_another_monitor() {
        let mut screen = Fake::default();
        let mut asked = 0;
        let (reason, _) = with_relay(
            |socket| {
                socket.send(Message::text(r#"{"t":"viewers","list":[{"name":"Brandon","control":false}],"holder":null,"pc":true}"#)).unwrap();
                assert_eq!(text(socket)["t"], "state");
                let hello = text(socket);
                assert_eq!((hello["w"].as_u64(), hello["screen"].as_u64()), (Some(256), Some(1)));
                assert_eq!(hello["screens"], serde_json::json!([{ "id": 1, "w": 256, "h": 128, "main": true }, { "id": 2, "w": 128, "h": 128, "main": false }]));
                let (header, _) = frame(socket);
                socket.send(Message::text(format!(r#"{{"t":"ack","seq":{}}}"#, header["seq"]))).unwrap();
                socket.send(Message::text(r#"{"t":"screen","id":9}"#)).unwrap();
                socket.send(Message::text(r#"{"t":"screen","id":2}"#)).unwrap();
                loop {
                    let message = text(socket);
                    if message["t"] == "frame" { let _ = socket.read(); continue; }
                    assert_eq!(message, serde_json::json!({ "t": "hello", "w": 128, "h": 128, "privacy_mode": false, "screen": 2,
                        "screens": [{ "id": 1, "w": 256, "h": 128, "main": true }, { "id": 2, "w": 128, "h": 128, "main": false }] }));
                    break;
                }
                let (header, _) = frame(socket);
                assert_eq!(header["full"], true);
            },
            &mut screen,
            &mut || { asked += 1; Policy { end: (asked > 400).then_some("paused_at_pc"), input: true } },
        );
        assert!(matches!(reason, "paused_at_pc" | "connection_lost" | "closed_by_relay"), "{reason}");
        assert_eq!(screen.monitor, 2);
    }

    #[test]
    fn nothing_is_sent_until_someone_watches_and_input_needs_the_seat() {
        let (done, finished) = mpsc::channel::<()>();
        let mut screen = Fake::default();
        let mut stop = false;
        let (reason, seen) = with_relay(
            move |socket| {
                socket.send(Message::text(r#"{"t":"viewers","list":[{"name":"Brandon","control":false}],"holder":null,"pc":true}"#)).unwrap();
                let state = text(socket);
                assert_eq!(state["t"], "state");
                assert_eq!(state["screen"], "ok");
                let hello = text(socket);
                assert_eq!((&hello["t"], &hello["w"], &hello["h"], &hello["privacy_mode"]), (&serde_json::json!("hello"), &serde_json::json!(256), &serde_json::json!(128), &serde_json::json!(false)));
                let (header, length) = frame(socket);
                assert_eq!(header["full"], true);
                assert_eq!(header["bytes"].as_array().unwrap().iter().map(|n| n.as_u64().unwrap() as usize).sum::<usize>(), length);
                let seq = header["seq"].as_u64().unwrap();
                // A click from someone who only watches does nothing, even if the relay let it through.
                socket.send(Message::text(format!(r#"{{"t":"pointer","seq":{seq},"x":10,"y":10,"buttons":1}}"#))).unwrap();
                socket.send(Message::text(format!(r#"{{"t":"ack","seq":{seq}}}"#))).unwrap();
                socket.send(Message::text(r#"{"t":"viewers","list":[{"name":"Brandon","control":true}],"holder":"Brandon","pc":true}"#)).unwrap();
                let (header, _) = frame(socket);
                let seq = header["seq"].as_u64().unwrap();
                socket.send(Message::text(format!(r#"{{"t":"key","seq":{seq},"code":65,"down":true}}"#))).unwrap();
                socket.send(Message::text(format!(r#"{{"t":"key","seq":{seq},"code":91,"down":true}}"#))).unwrap();
                socket.send(Message::text(format!(r#"{{"t":"ack","seq":{seq}}}"#))).unwrap();
                let _ = frame(socket);
                done.send(()).unwrap();
                loop {
                    let message = text(socket);
                    if message["t"] == "bye" {
                        assert_eq!(message["reason"], "stopped_at_pc");
                        break;
                    }
                    assert_ne!(message["t"], "closed");
                    if message["t"] == "frame" {
                        let _ = socket.read();
                    }
                }
            },
            &mut screen,
            &mut || {
                if finished.try_recv().is_ok() {
                    stop = true;
                }
                Policy { end: stop.then_some("stopped_at_pc"), input: true }
            },
        );
        assert_eq!(reason, "stopped_at_pc");
        assert_eq!(screen.played, vec!["Key { seq: 2, code: 65, down: true }".to_string()]);
        assert_eq!(seen.iter().map(Watching::words).collect::<Vec<_>>(), vec!["Brandon is watching this PC", "Brandon is controlling this PC"]);
        assert!(screen.released >= 2, "keys are let go when the seat changes and when the session ends");
    }

    #[test]
    fn a_switch_turned_off_at_the_pc_stops_input_and_a_locked_screen_sends_no_picture() {
        let mut screen = Fake { locked: true, ..Fake::default() };
        let mut asked = 0;
        let (reason, _) = with_relay(
            |socket| {
                socket.send(Message::text(r#"{"t":"viewers","list":[{"name":"Brandon","control":true}],"holder":"Brandon","pc":true}"#)).unwrap();
                assert_eq!(text(socket), serde_json::json!({ "t": "state", "screen": "locked", "holder": "Brandon" }));
                socket.send(Message::text(r#"{"t":"key","seq":0,"code":65,"down":true}"#)).unwrap();
                assert_eq!(text(socket), serde_json::json!({ "t": "bye", "reason": "paused_at_pc" }));
            },
            &mut screen,
            &mut || {
                asked += 1;
                Policy { end: (asked > 20).then_some("paused_at_pc"), input: true }
            },
        );
        assert_eq!(reason, "paused_at_pc");
        assert!(screen.played.is_empty());
        assert_eq!(screen.tick, 0, "locked desktop was not captured");
    }

    #[test]
    fn an_owner_who_said_no_is_never_streamed() {
        let mut screen = Fake::default();
        let (reason, _) = with_relay(
            |socket| assert_eq!(text(socket), serde_json::json!({ "t": "bye", "reason": "off_at_pc" })),
            &mut screen,
            &mut || Policy { end: Some("off_at_pc"), input: false },
        );
        assert_eq!(reason, "off_at_pc");
        assert_eq!(screen.tick, 0, "no picture was taken");
    }
}
