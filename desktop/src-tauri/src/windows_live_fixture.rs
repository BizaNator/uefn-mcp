use super::*;
use crate::live::{Frame, FromViewer};
use crate::live_session::Screen;
use serde_json::json;
use std::net::{TcpListener, TcpStream};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
use std::time::Instant;
use tungstenite::{Message, WebSocket};

#[derive(Default)]
struct Counts {
    frames: AtomicUsize,
    effects: AtomicUsize,
    releases: AtomicUsize,
    human: AtomicBool,
    locked: AtomicBool,
}

struct FixtureScreen(Arc<Counts>);
impl Screen for FixtureScreen {
    fn state(&self) -> &'static str {
        if self.0.locked.load(SeqCst) { "locked" } else { "ok" }
    }
    fn capture(&mut self) -> Result<Frame, &'static str> {
        assert_eq!(self.state(), "ok");
        let index = self.0.frames.fetch_add(1, SeqCst) as u8;
        Ok(Frame { width: 256, height: 128, bgrx: vec![index; 256 * 128 * 4] })
    }
    fn local_user_active(&self) -> bool { self.0.human.load(SeqCst) }
    fn play(&mut self, _input: &FromViewer) { self.0.effects.fetch_add(1, SeqCst); }
    fn release_all(&mut self) { self.0.releases.fetch_add(1, SeqCst); }
}

fn report(directory: &Path, name: &str, counts: &Counts, reason: &'static str) {
    let value = json!({
        "reason": reason, "capture_count": counts.frames.load(SeqCst),
        "input_count": counts.effects.load(SeqCst), "released_count": counts.releases.load(SeqCst),
    });
    client::atomic_write(&directory.join(name), value.to_string().as_bytes()).unwrap();
}

fn bounded(name: &str, predicate: impl Fn() -> bool) {
    let start = Instant::now();
    while !predicate() {
        assert!(start.elapsed() < Duration::from_secs(6), "timed out waiting for {name}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn packet(socket: &mut WebSocket<TcpStream>, message: serde_json::Value) {
    socket.send(Message::text(message.to_string())).unwrap();
}

fn receive(socket: &mut WebSocket<TcpStream>, kind: &str) -> serde_json::Value {
    let limit = Instant::now() + Duration::from_secs(6);
    while Instant::now() < limit {
        if let Message::Text(source) = socket.read().unwrap() {
            if let Ok(value) = serde_json::from_str::<serde_json::Value>(&source) {
                if value["t"] == kind { return value; }
            }
        }
    }
    panic!("missing packet kind {kind}")
}

fn relay(listener: TcpListener, counts: Arc<Counts>, path: std::path::PathBuf) {
    let (stream, _) = listener.accept().unwrap();
    stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let mut socket = tungstenite::accept(stream).unwrap();
    packet(&mut socket, json!({"t":"viewers","list":[{"name":"Fixture Viewer","control":true}],"holder":"Fixture Viewer","pc":true}));
    assert_eq!(receive(&mut socket, "state")["screen"], "locked");
    assert_eq!(counts.frames.load(SeqCst), 0);
    assert_eq!(counts.effects.load(SeqCst), 0);
    report(&path, "locked-result.json", &counts, "locked");
    counts.locked.store(false, SeqCst);
    assert_eq!(receive(&mut socket, "state")["screen"], "ok");
    let frame = receive(&mut socket, "frame");
    let sequence = frame["seq"].as_u64().unwrap();
    packet(&mut socket, json!({"t":"ack","seq":sequence}));
    packet(&mut socket, json!({"t":"key","seq":sequence,"code":65,"down":true}));
    bounded("one eligible inert input", || counts.effects.load(SeqCst) == 1);
    let releases = counts.releases.load(SeqCst);
    counts.human.store(true, SeqCst);
    bounded("held input released with no new incoming viewer packet", || counts.releases.load(SeqCst) > releases);
    report(&path, "human-priority.json", &counts, "released_without_new_input");
    let previously_released = counts.releases.load(SeqCst);
    packet(&mut socket, json!({"t":"key","seq":sequence,"code":66,"down":true}));
    bounded("input blocked during local ownership", || counts.releases.load(SeqCst) > previously_released);
    assert_eq!(counts.effects.load(SeqCst), 1);
    counts.human.store(false, SeqCst);
    report(&path, "stop-ready.json", &counts, "ready");
    let result = receive(&mut socket, "bye");
    assert_eq!(result["reason"], "stopped_at_pc");
    // A peer may already have another message queued at this boundary. A closed
    // socket is also acceptable, as long as the input sink never sees it.
    let _ = socket.send(Message::text(json!({"t":"key","seq":sequence,"code":66,"down":true}).to_string()));
}

pub fn run() {
    let receipts = std::path::PathBuf::from(std::env::var_os("UEFNMCP_TEST_LIVE_RECEIPTS").expect("fixture path"));
    let scratch = receipts.parent().unwrap();
    let presence = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../test/windows-live-fixture/fixture-presence.mjs");
    let mut shared = Shared::default();
    shared.settings.live_view = true;
    shared.client.configure(client::Paths { node: "node".into(), client: scratch.into(), script: presence });
    shared.client.start();
    let state: State = Arc::new(Mutex::new(shared));
    tauri::Builder::default()
        .manage(state)
        .invoke_handler(tauri::generate_handler![live_host::get_live, live_host::stop_live_view])
        .setup(move |app| {
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    bounded("inert local resident state", || handle.state::<State>().lock().unwrap().client.read_state().is_some());
                    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
                    let address = listener.local_addr().unwrap();
                    let counts = Arc::new(Counts::default());
                    counts.locked.store(true, SeqCst);
                    let (seen, path) = (counts.clone(), receipts.clone());
                    let peer = std::thread::spawn(move || relay(listener, seen, path));
                    let transport = TcpStream::connect(address).unwrap();
                    transport.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
                    let (mut socket, _) = tungstenite::client(format!("ws://{address}/fixture"), transport).unwrap();
                    socket.get_mut().set_read_timeout(Some(Duration::from_millis(15))).unwrap();
                    socket.get_mut().set_write_timeout(Some(Duration::from_millis(150))).unwrap();
                    let published = std::fs::read_dir(client::data_dir().join("machine-privacy-tray")).unwrap()
                        .map(|f| f.unwrap().path())
                        .find(|p| p.file_name().unwrap().to_string_lossy().starts_with("tray-"))
                        .expect("only fixture-owned policy file");
                    let original = std::fs::read(&published).unwrap();
                    let mut paused: serde_json::Value = serde_json::from_slice(&original).unwrap();
                    paused["privacy"]["paused_until"] = json!(client::now_ms() + 60000);
                    client::atomic_write(&published, paused.to_string().as_bytes()).unwrap();
                    let muted = live_host::serve_connected(&handle, 0, &mut socket, &mut FixtureScreen(counts.clone()));
                    assert_eq!(muted, "paused_at_pc");
                    assert_eq!(counts.frames.load(SeqCst), 0);
                    assert_eq!(counts.effects.load(SeqCst), 0);
                    report(&receipts, "paused-result.json", &counts, muted);
                    client::atomic_write(&published, &original).unwrap();
                    let result = live_host::serve_connected(&handle, 0, &mut socket, &mut FixtureScreen(counts.clone()));
                    eprintln!("fixture: serve_connected ended {result}");
                    report(&receipts, "native-end.json", &counts, result);
                    peer.join().unwrap();
                    assert_eq!(result, "stopped_at_pc");
                    assert_eq!(counts.effects.load(SeqCst), 1);
                    report(&receipts, "stop-result.json", &counts, result);
                    // Let UIA observe the destroyed bar before exiting.
                    std::thread::sleep(Duration::from_secs(2));
                }));
                handle.exit(if result.is_ok() { 0 } else { 1 });
            });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("fixture app");
}
