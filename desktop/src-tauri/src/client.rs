//! The Node client the app runs, and the two small files it shares with it.
//!
//! presence (src/machine-privacy.js `startPrivacyTray`) writes `tray-<pid>.json`:
//!   { scope, privacy: { autostart, remote_commands, stills, paused_until }, trayRequest, trayOutcome, status, studios }
//! and reads `tray-<pid>.request.json`:
//!   { scope, request_id, patch }
//! A request is only honoured for the scope presence published, so nothing here can act for another account.

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Manager};

const PRIVACY_FIELDS: [&str; 3] = ["autostart", "remote_commands", "stills"];
const MAX_PAUSE_MINUTES: i64 = 7 * 24 * 60;
const CONFIRM_WITHIN: Duration = Duration::from_secs(90);

pub fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

/// `%LOCALAPPDATA%\uefn-mcp`, the folder the client already keeps its per-user state in.
pub fn data_dir() -> PathBuf {
    std::env::var_os("LOCALAPPDATA")
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
        .join("uefn-mcp")
}

/// What the child's save-and-close of UEFN reached: running | closed | failed, and a note.
pub fn close_report(attempt: &str) -> Option<(String, String)> {
    let value: Value = serde_json::from_slice(&std::fs::read(data_dir().join("desktop-update-close.json")).ok()?).ok()?;
    if value.get("id")?.as_str()? != attempt { return None; }
    Some((value.get("state")?.as_str()?.to_string(), value.get("note").and_then(Value::as_str).unwrap_or("").to_string()))
}

pub fn reopen_wanted() -> bool {
    data_dir().join("desktop-update-reopen.json").exists()
}

pub fn atomic_write(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, bytes)?;
    std::fs::rename(&tmp, path).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

/// Where the runtime and the client are: bundled beside the app, or a checkout while developing
/// (`UEFNMCP_CLIENT_DIR`, with `node` from PATH).
#[derive(Clone, Default)]
pub struct Paths {
    pub node: PathBuf,
    pub client: PathBuf,
    pub script: PathBuf,
}

/// Node's main-module resolver rejects the verbatim drive prefix. Strip it only
/// from a fully rooted drive path that has the same meaning without the prefix.
#[cfg(any(windows, test))]
fn ordinary_drive_start(units: &[u16]) -> Option<usize> {
    const PREFIX: [u16; 4] = [92, 92, 63, 92];
    let drive = *units.get(4)?;
    if !units.starts_with(&PREFIX) || drive > 127 || !(drive as u8).is_ascii_alphabetic()
        || units.get(5..7) != Some(&[58, 92])
    {
        return None;
    }
    if units[7..].split(|unit| *unit == 92).any(|part|
        part.contains(&47) || part.contains(&58) || part.last().is_some_and(|unit| matches!(*unit, 32 | 46))
    ) {
        return None;
    }
    Some(PREFIX.len())
}

fn node_path(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        use std::ffi::OsString;
        use std::os::windows::ffi::{OsStrExt, OsStringExt};
        let units: Vec<u16> = path.as_os_str().encode_wide().collect();
        if let Some(start) = ordinary_drive_start(&units) {
            return PathBuf::from(OsString::from_wide(&units[start..]));
        }
    }
    path.to_path_buf()
}

fn client_working_dir(path: &Path) -> PathBuf {
    let ordinary = node_path(path);
    #[cfg(windows)]
    {
        use std::os::windows::ffi::OsStrExt;
        if ordinary.as_os_str().encode_wide().count() >= 260 {
            return path.to_path_buf();
        }
    }
    ordinary
}

fn write_client_diagnostic(message: &'static [u8]) {
    // Store one fixed diagnostic, never child output, command lines, or paths.
    if std::env::var_os("LOCALAPPDATA").is_none() {
        return;
    }
    let dir = data_dir();
    if std::fs::create_dir_all(&dir).is_ok() {
        let _ = atomic_write(&dir.join("desktop-client.log"), message);
    }
}

pub fn locate(app: &AppHandle) -> Paths {
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("UEFNMCP_CLIENT_DIR") {
        return Paths { node: PathBuf::from("node"), client: PathBuf::from(dir),
            script: PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../scripts/presence-child.mjs") };
    }
    let resources = app.path().resource_dir().unwrap_or_default();
    let node = resources.join("node").join(if cfg!(windows) { "node.exe" } else { "node" });
    let client = resources.join("client");
    let script = client.join("scripts").join("desktop-presence.mjs");
    Paths { node, client, script }
}

#[derive(Clone)]
pub struct Pending {
    pub field: String,
    pub value: Value,
    pub id: String,
    pub since: Instant,
}

#[derive(Default)]
pub struct Supervisor {
    paths: Paths,
    child: Option<Child>,
    replies: Option<Receiver<String>>,
    sequence: u64,
    stopped: bool,
    /// When the client last ended, and how many times in a row.
    ended: Option<Instant>,
    failures: u32,
}

impl Supervisor {
    pub fn configure(&mut self, paths: Paths) {
        self.paths = paths;
    }

    fn tray_dir(&self) -> PathBuf {
        data_dir().join("machine-privacy-tray")
    }

    fn state_file(&self) -> Option<PathBuf> {
        self.child.as_ref().map(|child| self.tray_dir().join(format!("tray-{}.json", child.id())))
    }

    fn request_file(&self) -> Option<PathBuf> {
        self.child.as_ref().map(|child| self.tray_dir().join(format!("tray-{}.request.json", child.id())))
    }

    pub fn start(&mut self) {
        self.stopped = false;
        if self.child.is_some() {
            return;
        }
        let script = &self.paths.script;
        if !script.is_file() {
            write_client_diagnostic(b"Client entry point missing.\n");
            self.ended = Some(Instant::now());
            self.failures += 1;
            return;
        }
        let mut command = Command::new(&self.paths.node);
        command
            .arg(node_path(script))
            .current_dir(client_working_dir(&self.paths.client))
            .env("UEFN_MACHINE_TRAY", "app")
            // The bundled client is replaced by the app's own updater, never by a git pull.
            .env("UEFN_MCP_AUTO_UPDATE", "0")
            .env_remove("NODE_OPTIONS")
            .env_remove("NODE_PATH")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if let Ok(exe) = std::env::current_exe() {
            // "Start at sign-in" then starts the app (hidden), which starts the client.
            command.env("UEFN_DESKTOP_APP_EXE", node_path(&exe));
        }
        // Only this app can stream the screen, so only its client tells the hosted side it can.
        #[cfg(windows)]
        command.env("UEFN_DESKTOP_LIVE_VIEW", "1");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
        }
        match command.spawn() {
            Ok(mut child) => {
                write_client_diagnostic(b"Bundled client process started.\n");
                let (send, receive) = mpsc::sync_channel(4);
                if let Some(output) = child.stdout.take() {
                    std::thread::spawn(move || {
                        for line in BufReader::new(output).lines().map_while(Result::ok) {
                            if send.send(line).is_err() { break; }
                        }
                    });
                }
                self.replies = Some(receive);
                self.child = Some(child);
            }
            Err(_) => {
                write_client_diagnostic(b"Could not start the bundled client.\n");
                self.ended = Some(Instant::now());
                self.failures += 1;
            }
        }
    }

    fn control(&mut self, operation: &str) -> bool {
        self.sequence += 1;
        let expected = self.sequence.to_string();
        let Some(input) = self.child.as_mut().and_then(|child| child.stdin.as_mut()) else { return false; };
        if writeln!(input, "{expected} {operation}").and_then(|()| input.flush()).is_err() { return false; }
        let Some(replies) = &self.replies else { return false; };
        let deadline = Instant::now() + Duration::from_secs(8);
        while let Ok(reply) = replies.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
            if let Some((id, status)) = reply.split_once(' ') {
                if id == expected { return status == "ok"; }
            }
        }
        false
    }

    pub fn has_child(&self) -> bool { self.child.is_some() }

    /// Attempt-bound desktop update commands over the owned child pipe.
    pub fn update_step(&mut self, operation: &str) -> bool {
        self.has_child() && self.control(operation)
    }

    /// Check whether an install is possible now without holding admission during the download.
    pub fn idle_now(&mut self) -> bool {
        if !self.has_child() { return false; }
        let parked = self.control("park");
        self.control("resume") && parked
    }

    /// Only the owned child can confirm the paused admission gate and a fresh closed-editor census.
    pub fn stop_when_idle(&mut self) -> bool {
        self.stop_with_admission(false)
    }

    pub fn stop_after_verified_close(&mut self) -> bool {
        self.stop_with_admission(true)
    }

    fn stop_with_admission(&mut self, already_parked: bool) -> bool {
        if self.child.is_none() || (!already_parked && !self.control("park")) || !self.control("stop") {
            if self.child.is_some() { self.control("resume"); }
            return false;
        }
        let deadline = Instant::now() + Duration::from_secs(3);
        while let Some(child) = self.child.as_mut() {
            match child.try_wait() {
                Ok(Some(_)) => {
                    self.child = None;
                    self.replies = None;
                    self.stopped = true;
                    return true;
                }
                Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(25)),
                _ => return false,
            }
        }
        false
    }

    pub fn restart(&mut self) -> bool {
        if self.has_child() && !self.stop_when_idle() { return false; }
        self.failures = 0;
        self.ended = None;
        self.start();
        true
    }

    /// Called every 2 seconds: notice an ended client and start it again, waiting longer each time
    /// (5 s, 10 s, ... up to 60 s). A client that ends at once usually means another presence
    /// process of this user holds the lock, such as the PowerShell install's sign-in entry.
    pub fn supervise(&mut self) {
        if let Some(child) = self.child.as_mut() {
            match child.try_wait() {
                Ok(None) => {
                    if self.failures > 0 && self.ended.is_some_and(|at| at.elapsed() > Duration::from_secs(120)) {
                        self.failures = 0;
                    }
                    return;
                }
                result => {
                    if !matches!(result, Ok(Some(status)) if status.success()) {
                        write_client_diagnostic(b"Bundled client exited unexpectedly.\n");
                    }
                    self.child = None;
                    self.replies = None;
                    self.ended = Some(Instant::now());
                    self.failures += 1;
                }
            }
        }
        if self.stopped {
            return;
        }
        let wait = Duration::from_secs((5 * u64::from(self.failures.max(1))).min(60));
        if self.ended.is_none_or(|at| at.elapsed() >= wait) {
            self.start();
        }
    }

    /// running | restarting | stopped | missing
    pub fn status(&self) -> &'static str {
        if self.child.is_some() {
            "running"
        } else if self.stopped {
            "stopped"
        } else if !self.paths.script.is_file() {
            "missing"
        } else {
            "restarting"
        }
    }

    pub fn client_version(&self) -> Option<String> {
        let package: Value = serde_json::from_slice(&std::fs::read(self.paths.client.join("package.json")).ok()?).ok()?;
        package.get("version")?.as_str().map(str::to_owned)
    }

    pub fn read_state(&self) -> Option<Value> {
        let path = self.state_file()?;
        if std::fs::metadata(&path).ok()?.len() > 20 * 1024 {
            return None;
        }
        serde_json::from_slice(&std::fs::read(path).ok()?).ok()
    }

    /// Ask presence to change one switch. A change still waiting in the request file is kept, so two
    /// quick clicks both arrive.
    pub fn request_privacy(&self, published: &Option<Value>, field: &str, value: Value) -> Result<Pending, String> {
        let state = published.as_ref().ok_or("not_signed_in")?;
        let scope = state.get("scope").and_then(Value::as_str).ok_or("not_signed_in")?;
        let value = match field {
            name if PRIVACY_FIELDS.contains(&name) => Value::Bool(value.as_bool().ok_or("bad_value")?),
            "paused_until" => match value {
                Value::Null => Value::Null,
                minutes => {
                    let minutes = minutes.as_i64().filter(|m| (1..=MAX_PAUSE_MINUTES).contains(m)).ok_or("bad_value")?;
                    json!(now_ms() + minutes * 60_000)
                }
            },
            _ => return Err("unknown_field".into()),
        };
        let path = self.request_file().ok_or("client_not_running")?;
        let mut patch = Map::new();
        if let Some(previous) = std::fs::read(&path).ok().and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok()) {
            let same_scope = previous.get("scope").and_then(Value::as_str) == Some(scope);
            let unapplied = previous.get("request_id") != state.get("trayRequest");
            if same_scope && unapplied {
                if let Some(earlier) = previous.get("patch").and_then(Value::as_object) {
                    patch = earlier.clone();
                }
            }
        }
        patch.insert(field.to_owned(), value.clone());
        let id = uuid::Uuid::new_v4().to_string();
        let body = json!({ "scope": scope, "request_id": id, "patch": patch });
        atomic_write(&path, body.to_string().as_bytes()).map_err(|_| "could_not_save".to_string())?;
        Ok(Pending { field: field.to_owned(), value, id, since: Instant::now() })
    }
}

/// What the tray and the settings window show, in the same words `scripts/tray.ps1` used.
#[derive(Serialize)]
pub struct View {
    /// ok | limited | paused | trouble | signed_out | starting | other_client
    pub state: &'static str,
    pub words: String,
    pub signed_in: bool,
    pub autostart: bool,
    pub remote_commands: bool,
    pub stills: bool,
    pub paused_until: Option<i64>,
    pub studios: i64,
    pub client: &'static str,
}

fn pause_words(until: i64) -> String {
    let left = ((until - now_ms()) as f64 / 60_000.0).round().max(1.0) as i64;
    if left < 90 {
        return format!("{left} min");
    }
    let hours = (left as f64 / 60.0).round() as i64;
    if hours < 36 {
        format!("{hours} hours")
    } else {
        format!("{} days", (hours as f64 / 24.0).round() as i64)
    }
}

pub fn view(published: &Option<Value>, pending: &mut Option<Pending>, client: &'static str) -> View {
    let privacy = published.as_ref().and_then(|state| state.get("privacy"));
    let flag = |name: &str| privacy.and_then(|p| p.get(name)).and_then(Value::as_bool).unwrap_or(false);
    let paused_until = privacy
        .and_then(|p| p.get("paused_until"))
        .and_then(Value::as_i64)
        .filter(|until| *until > now_ms());
    let status = published.as_ref().and_then(|state| state.get("status")).and_then(Value::as_str).unwrap_or("");
    let studios = published.as_ref().and_then(|state| state.get("studios")).and_then(Value::as_i64).unwrap_or(0);
    let signed_in = privacy.is_some();
    let (remote_commands, stills) = (flag("remote_commands"), flag("stills"));

    let state = match (client, signed_in, status) {
        ("missing", _, _) => "trouble",
        ("restarting", _, _) => "other_client",
        (_, false, _) => if client == "running" && published.is_none() { "starting" } else { "signed_out" },
        (_, true, "ok") if paused_until.is_some() => "paused",
        (_, true, "ok") if !remote_commands || !stills => "limited",
        (_, true, "ok") => "ok",
        (_, true, "trouble") | (_, true, "error") => "trouble",
        _ => "signed_out",
    };
    let mut words = match state {
        "ok" if studios > 0 => format!("On Machines in {studios} studio{}", if studios == 1 { "" } else { "s" }),
        "ok" => "Checked in".into(),
        "paused" => format!("Paused for {} more", pause_words(paused_until.unwrap_or(0))),
        "limited" => "Checked in, some switches off".into(),
        "trouble" if client == "missing" => "The client is missing. Reinstall UEFNMCP".into(),
        "trouble" => "Cannot reach UEFNMCP just now".into(),
        "other_client" => "Waiting for presence. The PowerShell client can update and hand off when idle. If its automatic updates are off, update it to v1.0.22 or later.".into(),
        "starting" => "Starting".into(),
        _ => "Not signed in yet".into(),
    };

    // A switch the owner just changed: say so until presence confirms it on its next signed check-in.
    if let (Some(change), Some(state_value)) = (pending.clone(), published.as_ref()) {
        let completed = state_value.get("trayRequest").and_then(Value::as_str) == Some(change.id.as_str());
        let failed = state_value.get("trayOutcome").and_then(Value::as_str) == Some("failed");
        let shown = privacy.and_then(|p| p.get(&change.field)).cloned().unwrap_or(Value::Null);
        if completed && !failed && shown == change.value {
            *pending = None;
        } else if completed || change.since.elapsed() >= CONFIRM_WITHIN {
            *pending = None;
            words = "The change could not be confirmed".into();
        } else {
            words = "Applying on the next signed check-in".into();
        }
    }

    View {
        state,
        words,
        signed_in,
        autostart: flag("autostart"),
        remote_commands,
        stills,
        paused_until,
        studios,
        client,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn published(status: &str, remote: bool, paused: Option<i64>) -> Option<Value> {
        Some(json!({ "scope": "s", "status": status, "studios": 2, "trayRequest": "old",
            "privacy": { "autostart": true, "remote_commands": remote, "stills": true, "paused_until": paused } }))
    }

    #[test]
    fn node_gets_an_ordinary_drive_path_without_losing_utf16() {
        let plain = |text: &str| {
            let units: Vec<u16> = text.encode_utf16().collect();
            String::from_utf16_lossy(&units[ordinary_drive_start(&units).unwrap_or(0)..])
        };
        assert_eq!(plain(r"\\?\C:\Users\명\UEFNMCP"), r"C:\Users\명\UEFNMCP");
        let long = format!(r"C:\{}\scripts\desktop-presence.mjs", "long\\".repeat(75));
        assert_eq!(plain(&format!(r"\\?\{long}")), long);
        for path in [r"C:\Users\a", r"\\?\UNC\server\share", r"\\server\share",
            r"\\?\C:relative", r"\\?\1:\no", r"\\?\C:\name.\script", r"\\?\C:\..\script", "/opt/uefnmcp"] {
            assert_eq!(plain(path), path);
        }
    }

    #[test]
    fn words_follow_the_published_state() {
        let mut none = None;
        assert_eq!(view(&published("ok", true, None), &mut none, "running").words, "On Machines in 2 studios");
        assert_eq!(view(&published("ok", false, None), &mut none, "running").state, "limited");
        assert_eq!(view(&published("ok", true, Some(now_ms() + 3_600_000)), &mut none, "running").words, "Paused for 60 min more");
        assert_eq!(view(&published("ok", true, Some(now_ms() - 1)), &mut none, "running").state, "ok");
        assert_eq!(view(&published("trouble", true, None), &mut none, "running").state, "trouble");
        assert_eq!(view(&None, &mut none, "running").state, "starting");
        assert_eq!(view(&None, &mut none, "restarting").state, "other_client");
        assert_eq!(view(&Some(json!({ "status": "not_signed_in" })), &mut none, "running").state, "signed_out");
    }

    #[test]
    fn a_pending_change_is_shown_until_presence_confirms_it() {
        let change = Pending { field: "remote_commands".into(), value: json!(false), id: "new".into(), since: Instant::now() };
        let mut pending = Some(change.clone());
        assert_eq!(view(&published("ok", true, None), &mut pending, "running").words, "Applying on the next signed check-in");
        assert!(pending.is_some());
        let mut confirmed = published("ok", false, None);
        confirmed.as_mut().unwrap()["trayRequest"] = json!("new");
        assert_eq!(view(&confirmed, &mut pending, "running").state, "limited");
        assert!(pending.is_none());
        let mut refused = published("ok", true, None);
        refused.as_mut().unwrap()["trayRequest"] = json!("new");
        let mut pending = Some(change);
        assert_eq!(view(&refused, &mut pending, "running").words, "The change could not be confirmed");

        let mut failed = published("ok", true, None);
        failed.as_mut().unwrap()["trayRequest"] = json!("new");
        failed.as_mut().unwrap()["trayOutcome"] = json!("failed");
        let mut pending = Some(Pending {
            field: "autostart".into(), value: json!(true), id: "new".into(), since: Instant::now(),
        });
        assert_eq!(view(&failed, &mut pending, "running").words, "The change could not be confirmed");
        assert!(pending.is_none());
    }

    #[test]
    fn a_request_keeps_an_unapplied_earlier_change_and_checks_values() {
        let dir = std::env::temp_dir().join(format!("uefnmcp-desktop-test-{}", uuid::Uuid::new_v4()));
        std::env::set_var("LOCALAPPDATA", &dir);
        let mut supervisor = Supervisor::default();
        supervisor.child = Command::new(if cfg!(windows) { "cmd" } else { "true" }).spawn().ok();
        std::fs::create_dir_all(supervisor.tray_dir()).unwrap();
        let state = published("ok", true, None);
        supervisor.request_privacy(&state, "stills", json!(false)).unwrap();
        supervisor.request_privacy(&state, "paused_until", json!(60)).unwrap();
        let written: Value = serde_json::from_slice(&std::fs::read(supervisor.request_file().unwrap()).unwrap()).unwrap();
        assert_eq!(written["scope"], "s");
        assert_eq!(written["patch"]["stills"], false);
        assert!(written["patch"]["paused_until"].as_i64().unwrap() > now_ms());
        assert!(supervisor.request_privacy(&state, "paused_until", json!(MAX_PAUSE_MINUTES + 1)).is_err());
        assert!(supervisor.request_privacy(&state, "stills", json!("no")).is_err());
        assert!(supervisor.request_privacy(&state, "anything", json!(true)).is_err());
        assert!(supervisor.request_privacy(&None, "stills", json!(true)).is_err());
        if let Some(mut child) = supervisor.child.take() { let _ = child.kill(); let _ = child.wait(); }
        let _ = std::fs::remove_dir_all(dir);
    }
}
