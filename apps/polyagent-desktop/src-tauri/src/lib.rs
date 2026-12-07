use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{mpsc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, RunEvent, WindowEvent};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

struct StdioSession {
    stdin: ChildStdin,
    reader: BufReader<std::process::ChildStdout>,
    child: Child,
}

struct ComputerHost {
    stdin: ChildStdin,
    reader: BufReader<std::process::ChildStdout>,
    child: Child,
}

struct AppState {
    stdio: Mutex<HashMap<String, StdioSession>>,
    computer: Mutex<Option<ComputerHost>>,
}

#[derive(Clone, serde::Serialize)]
struct OauthCallback {
    code: String,
    state: String,
    ticket: String,
    error: String,
}

struct OauthWait {
    rx: Mutex<Option<mpsc::Receiver<Result<OauthCallback, String>>>>,
}

#[tauri::command]
fn keychain_set(account: String, secret: String) -> Result<(), String> {
    if secret.trim().is_empty() {
        return Err("Nothing to save.".into());
    }
    entry(&account)?.set_password(secret.trim()).map_err(|err| err.to_string())
}

#[tauri::command]
fn keychain_get(account: String) -> Result<Option<String>, String> {
    match entry(&account)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(err) => Err(err.to_string()),
    }
}

#[tauri::command]
fn keychain_has(account: String) -> Result<bool, String> {
    Ok(keychain_get(account)?.is_some())
}

#[tauri::command]
fn keychain_delete(account: String) -> Result<(), String> {
    match entry(&account)?.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(err) => Err(err.to_string()),
    }
}

#[tauri::command]
fn app_file_read(app: tauri::AppHandle, name: String) -> Result<Option<Vec<u8>>, String> {
    let path = app_file(&app, &name)?;
    if !path.exists() {
        return Ok(None);
    }
    std::fs::read(path).map(Some).map_err(|err| err.to_string())
}

#[tauri::command]
fn app_file_write(app: tauri::AppHandle, name: String, bytes: Vec<u8>) -> Result<(), String> {
    let path = app_file(&app, &name)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|err| err.to_string())?;
    }
    std::fs::write(path, bytes).map_err(|err| err.to_string())
}

#[tauri::command]
fn mcp_stdio_start(
    state: tauri::State<AppState>,
    id: String,
    command: String,
    args: Vec<String>,
    env: HashMap<String, String>,
) -> Result<(), String> {
    if command.trim().is_empty() || command.contains('\0') {
        return Err("Missing command.".into());
    }
    let mut sessions = state.stdio.lock().map_err(|_| "stdio lock".to_string())?;
    if let Some(mut existing) = sessions.remove(&id) {
        let _ = existing.child.kill();
    }
    let mut cmd = Command::new(&command);
    cmd.args(&args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
    for (key, value) in env {
        if key.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == '_') && key.len() <= 64 {
            cmd.env(key, value);
        }
    }
    let mut child = cmd.spawn().map_err(|err| format!("Could not start {command}: {err}"))?;
    let stdin = child.stdin.take().ok_or("stdio stdin missing")?;
    let stdout = child.stdout.take().ok_or("stdio stdout missing")?;
    sessions.insert(
        id,
        StdioSession {
            stdin,
            reader: BufReader::new(stdout),
            child,
        },
    );
    Ok(())
}

#[tauri::command]
fn mcp_stdio_request(state: tauri::State<AppState>, id: String, message: serde_json::Value) -> Result<serde_json::Value, String> {
    let mut sessions = state.stdio.lock().map_err(|_| "stdio lock".to_string())?;
    let session = sessions.get_mut(&id).ok_or("That stdio server is not running.")?;
    let body = serde_json::to_vec(&message).map_err(|err| err.to_string())?;
    let header = format!("Content-Length: {}\r\n\r\n", body.len());
    session.stdin.write_all(header.as_bytes()).map_err(|err| err.to_string())?;
    session.stdin.write_all(&body).map_err(|err| err.to_string())?;
    session.stdin.flush().map_err(|err| err.to_string())?;
    let raw = read_framed(&mut session.reader)?;
    serde_json::from_str(&raw).map_err(|err| err.to_string())
}

#[tauri::command]
fn mcp_stdio_stop(state: tauri::State<AppState>, id: String) -> Result<(), String> {
    let mut sessions = state.stdio.lock().map_err(|_| "stdio lock".to_string())?;
    if let Some(mut session) = sessions.remove(&id) {
        let _ = session.child.kill();
    }
    Ok(())
}

#[tauri::command]
fn computer_call(
    app: tauri::AppHandle,
    state: tauri::State<AppState>,
    method: String,
    params: serde_json::Value,
) -> Result<serde_json::Value, String> {
    if method == "status" && keychain_get("e2b".into())?.is_none() {
        return Ok(serde_json::json!({
            "status": "needs_key",
            "message": "Add an E2B API key in Settings. Polyagent starts a desktop sandbox only after you press Start."
        }));
    }
    let mut guard = state.computer.lock().map_err(|_| "computer lock".to_string())?;
    let line = serde_json::json!({ "id": 1, "method": method, "params": params });
    for attempt in 0..2 {
        if guard.is_none() {
            *guard = Some(spawn_computer_host(&app)?);
        }
        let failed = {
            let host = guard.as_mut().ok_or("computer host missing")?;
            writeln!(host.stdin, "{line}").is_err() || host.stdin.flush().is_err()
        };
        if failed {
            if let Some(mut host) = guard.take() {
                let _ = host.child.kill();
            }
            if attempt == 1 {
                return Err("The computer host closed.".into());
            }
            continue;
        }
        let host = guard.as_mut().ok_or("computer host missing")?;
        let mut response = String::new();
        host.reader.read_line(&mut response).map_err(|err| format!("computer host: {err}"))?;
        if response.trim().is_empty() {
            return Err("The computer host closed.".into());
        }
        let parsed: serde_json::Value = serde_json::from_str(&response).map_err(|err| err.to_string())?;
        if let Some(error) = parsed.get("error").and_then(|value| value.as_str()) {
            return Err(error.to_string());
        }
        return Ok(parsed.get("result").cloned().unwrap_or(serde_json::json!({})));
    }
    Err("The computer host closed.".into())
}

fn spawn_computer_host(app: &tauri::AppHandle) -> Result<ComputerHost, String> {
    let script = host_script(app)?;
    let key = keychain_get("e2b".into())?;
    let mut cmd = Command::new(node_binary());
    cmd.arg(&script)
        .current_dir(script.parent().unwrap_or(std::path::Path::new(".")))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env_remove("E2B_API_KEY");
    if let Some(secret) = key {
        cmd.env("E2B_API_KEY", secret);
    }
    let mut child = cmd.spawn().map_err(|err| {
        format!("Could not start the computer host (Node.js is required on PATH): {err}")
    })?;
    let stdin = child.stdin.take().ok_or("computer stdin missing")?;
    let stdout = child.stdout.take().ok_or("computer stdout missing")?;
    Ok(ComputerHost {
        stdin,
        reader: BufReader::new(stdout),
        child,
    })
}

fn host_script(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Ok(dir) = app.path().resource_dir() {
        let bundled = dir.join("computer-host").join("host.mjs");
        if bundled.exists() {
            return Ok(bundled);
        }
    }
    let dev = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../computer-host/host.mjs");
    if dev.exists() {
        return Ok(dev);
    }
    Err("The computer host script is not installed.".into())
}

fn node_binary() -> String {
    std::env::var("POLYAGENT_NODE").unwrap_or_else(|_| "node".into())
}

fn read_framed(reader: &mut impl BufRead) -> Result<String, String> {
    let mut header = String::new();
    loop {
        let mut line = String::new();
        let count = reader.read_line(&mut line).map_err(|err| err.to_string())?;
        if count == 0 {
            return Err("MCP server closed the pipe.".into());
        }
        if line == "\r\n" || line == "\n" {
            break;
        }
        header.push_str(&line);
        if header.len() > 8192 {
            return Err("MCP header is too large.".into());
        }
    }
    let length = header
        .lines()
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            if name.eq_ignore_ascii_case("content-length") {
                Some(value.trim().parse::<usize>().ok()?)
            } else {
                None
            }
        })
        .ok_or("MCP response is missing Content-Length.")?;
    if length > 8_000_000 {
        return Err("MCP response is too large.".into());
    }
    let mut body = vec![0u8; length];
    reader.read_exact(&mut body).map_err(|err| err.to_string())?;
    String::from_utf8(body).map_err(|err| err.to_string())
}

fn app_file(app: &tauri::AppHandle, name: &str) -> Result<PathBuf, String> {
    if name != "polyagent.sqlite" {
        return Err("Unknown file.".into());
    }
    let dir = app.path().app_data_dir().map_err(|err| err.to_string())?;
    Ok(dir.join(name))
}

fn entry(account: &str) -> Result<keyring::Entry, String> {
    if account.is_empty()
        || account.len() > 64
        || !account.chars().all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, ':' | '_' | '-' | '.'))
    {
        return Err("Invalid keychain account.".into());
    }
    keyring::Entry::new("polyagent", account).map_err(|err| err.to_string())
}

fn percent_decode(input: &str) -> String {
    let raw = input.as_bytes();
    let mut bytes = Vec::with_capacity(raw.len());
    let mut index = 0;
    while index < raw.len() {
        if raw[index] == b'+' {
            bytes.push(b' ');
            index += 1;
        } else if raw[index] == b'%' && index + 2 < raw.len() {
            let hex = std::str::from_utf8(&raw[index + 1..index + 3]).unwrap_or("");
            if let Ok(value) = u8::from_str_radix(hex, 16) {
                bytes.push(value);
                index += 3;
                continue;
            }
            bytes.push(raw[index]);
            index += 1;
        } else {
            bytes.push(raw[index]);
            index += 1;
        }
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

fn query_param(query: &str, key: &str) -> String {
    for pair in query.split('&') {
        let mut parts = pair.splitn(2, '=');
        let name = percent_decode(parts.next().unwrap_or(""));
        if name == key {
            return percent_decode(parts.next().unwrap_or(""));
        }
    }
    String::new()
}

fn read_oauth_callback(mut stream: TcpStream) -> Result<OauthCallback, String> {
    stream.set_read_timeout(Some(Duration::from_secs(10))).ok();
    let mut buffer = [0_u8; 8192];
    let read = stream.read(&mut buffer).map_err(|err| err.to_string())?;
    let text = String::from_utf8_lossy(&buffer[..read]);
    let request = text.lines().next().unwrap_or("");
    let path = request.split_whitespace().nth(1).unwrap_or("/");
    let query = path.split_once('?').map(|(_, value)| value).unwrap_or("");
    let callback = OauthCallback {
        code: query_param(query, "code"),
        state: query_param(query, "state"),
        ticket: query_param(query, "ticket"),
        error: query_param(query, "error"),
    };
    let page = if callback.error.is_empty() {
        "<!doctype html><meta charset=\"utf-8\"><title>Polyagent</title><body style=\"background:#0a0a0a;color:#fff;font-family:sans-serif\"><p>Polyagent is connected. You can close this window.</p>"
    } else {
        "<!doctype html><meta charset=\"utf-8\"><title>Polyagent</title><body style=\"background:#0a0a0a;color:#fff;font-family:sans-serif\"><p>Polyagent did not connect. You can close this window.</p>"
    };
    let response = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        page.len(),
        page
    );
    let _ = stream.write_all(response.as_bytes());
    if callback.code.is_empty() && callback.error.is_empty() {
        return Err("The browser did not return an authorization code.".into());
    }
    Ok(callback)
}

#[tauri::command]
fn oauth_loopback_start(state: tauri::State<OauthWait>) -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|err| err.to_string())?;
    let port = listener.local_addr().map_err(|err| err.to_string())?.port();
    let (tx, rx) = mpsc::channel();
    *state.rx.lock().map_err(|err| err.to_string())? = Some(rx);
    thread::spawn(move || {
        let result = (|| {
            let (stream, address) = listener.accept().map_err(|err| err.to_string())?;
            if !address.ip().is_loopback() {
                return Err("Rejected a non-local OAuth callback.".into());
            }
            read_oauth_callback(stream)
        })();
        let _ = tx.send(result);
    });
    Ok(port)
}

#[tauri::command]
fn oauth_loopback_wait(state: tauri::State<OauthWait>, timeout_ms: u64) -> Result<OauthCallback, String> {
    let rx = state
        .rx
        .lock()
        .map_err(|err| err.to_string())?
        .take()
        .ok_or("No OAuth listener is waiting.")?;
    let timeout = Duration::from_millis(timeout_ms.clamp(1_000, 300_000));
    match rx.recv_timeout(timeout) {
        Ok(result) => result,
        Err(mpsc::RecvTimeoutError::Timeout) => Err("Timed out waiting for the browser.".into()),
        Err(mpsc::RecvTimeoutError::Disconnected) => Err("The OAuth listener stopped.".into()),
    }
}

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    if !url.starts_with("https://") || url.len() > 4096 {
        return Err("Refusing to open that URL.".into());
    }
    let result = if cfg!(target_os = "windows") {
        Command::new("cmd").args(["/C", "start", "", &url]).spawn()
    } else if cfg!(target_os = "macos") {
        Command::new("open").arg(&url).spawn()
    } else {
        Command::new("xdg-open").arg(&url).spawn()
    };
    result.map(|_| ()).map_err(|err| err.to_string())
}

const APP_IDENTIFIER: &str = "family.polypad.polyagent";
const LOG_NAME: &str = "polyagent.log";
const LOG_LIMIT_BYTES: u64 = 512 * 1024;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    install_panic_hook();
    startup_log(&format!("starting {}", env!("CARGO_PKG_VERSION")));

    let mut builder = tauri::Builder::default();
    // Registered first so a second process exits before setup registers the
    // shortcut. Closing the window only hides it, and a second launch used to
    // abort with "HotKey already registered".
    #[cfg(any(target_os = "macos", windows, target_os = "linux"))]
    {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            startup_log("second launch; showing the existing window");
            show_main(app);
        }));
    }

    let built = builder
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(AppState {
            stdio: Mutex::new(HashMap::new()),
            computer: Mutex::new(None),
        })
        .manage(OauthWait { rx: Mutex::new(None) })
        .invoke_handler(tauri::generate_handler![
            keychain_set,
            keychain_get,
            keychain_has,
            keychain_delete,
            app_file_read,
            app_file_write,
            mcp_stdio_start,
            mcp_stdio_request,
            mcp_stdio_stop,
            computer_call,
            oauth_loopback_start,
            oauth_loopback_wait,
            open_external
        ])
        .setup(|app| {
            if let Err(err) = setup_tray(app) {
                startup_log(&format!("tray setup failed: {err}"));
            }
            match register_toggle_shortcut(app) {
                Ok(()) => startup_log(&format!(
                    "global shortcut registered ({})",
                    toggle_shortcut_label(std::env::consts::OS)
                )),
                Err(err) => startup_log(&format!("global shortcut registration failed: {err}")),
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!());

    match built {
        Ok(app) => {
            app.run(|_app, event| match event {
                RunEvent::Ready => startup_log("ready"),
                RunEvent::ExitRequested { .. } => {
                    // Quit from the tray is the way out. Closing the window hides it.
                }
                _ => {}
            });
        }
        Err(err) => {
            startup_log(&format!("failed to start: {err}"));
            panic!("error while running Polyagent: {err}");
        }
    }
}

fn setup_tray(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let show = MenuItem::with_id(app, "show", "Show Polyagent", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;
    let mut tray = TrayIconBuilder::with_id("polyagent")
        .menu(&menu)
        .tooltip("Polyagent")
        .on_menu_event(|app, event| match event.id.as_ref() {
            "show" => show_main(app),
            "quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

fn register_toggle_shortcut(app: &tauri::App) -> Result<(), String> {
    let shortcut = Shortcut::new(Some(toggle_modifiers(std::env::consts::OS)), Code::KeyP);
    app.global_shortcut()
        .on_shortcut(shortcut, |app, _shortcut, event| {
            if event.state != ShortcutState::Pressed {
                return;
            }
            toggle_main(app);
        })
        .map_err(|err| err.to_string())
}

/// Ctrl+Shift+P on Windows and Linux. Command+Shift+P stays on macOS.
/// Win+Shift+P is a poor global shortcut on Windows, and a registration
/// failure used to abort the process.
fn toggle_modifiers(os: &str) -> Modifiers {
    if os == "macos" {
        Modifiers::META | Modifiers::SHIFT
    } else {
        Modifiers::CONTROL | Modifiers::SHIFT
    }
}

fn toggle_shortcut_label(os: &str) -> &'static str {
    if os == "macos" {
        "Command+Shift+P"
    } else {
        "Ctrl+Shift+P"
    }
}

fn install_panic_hook() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let payload = info.payload();
        let message = if let Some(text) = payload.downcast_ref::<&str>() {
            (*text).to_string()
        } else if let Some(text) = payload.downcast_ref::<String>() {
            text.clone()
        } else {
            "unknown panic".to_string()
        };
        let located = match info.location() {
            Some(location) => format!("{message} at {location}"),
            None => message,
        };
        // try_lock so a panic while the log mutex is held still writes a line.
        if log_lock().try_lock().is_ok() {
            startup_log(&format!("panic: {located}"));
        } else if let Some(path) = log_file_path() {
            let _ = append_log_line(&path, &format!("panic: {located}"));
        }
        previous(info);
    }));
}

fn startup_log(message: &str) {
    let guard = log_lock().lock().unwrap_or_else(|err| err.into_inner());
    if let Some(path) = log_file_path() {
        if let Err(err) = append_log_line(&path, message) {
            eprintln!("polyagent log: {err}");
        }
    }
    drop(guard);
    eprintln!("polyagent: {message}");
}

fn log_lock() -> &'static Mutex<()> {
    static LOCK: Mutex<()> = Mutex::new(());
    &LOCK
}

fn log_file_path() -> Option<PathBuf> {
    Some(app_data_dir()?.join(LOG_NAME))
}

/// Same directory Tauri uses for `app_data_dir`: `dirs::data_dir()` plus the bundle identifier.
fn app_data_dir() -> Option<PathBuf> {
    dirs::data_dir().map(|dir| dir.join(APP_IDENTIFIER))
}

fn append_log_line(path: &Path, message: &str) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    trim_log(path)?;
    let mut file = OpenOptions::new().create(true).append(true).open(path)?;
    let flat: String = message.replace(['\n', '\r'], " ").chars().take(2_000).collect();
    writeln!(file, "{} {flat}", format_unix_utc(unix_now()))?;
    file.flush()
}

fn trim_log(path: &Path) -> std::io::Result<()> {
    let Ok(meta) = std::fs::metadata(path) else {
        return Ok(());
    };
    if meta.len() <= LOG_LIMIT_BYTES {
        return Ok(());
    }
    let bytes = std::fs::read(path)?;
    let tail = LOG_LIMIT_BYTES as usize / 2;
    let start = bytes.len().saturating_sub(tail);
    let start = bytes[start..]
        .iter()
        .position(|byte| *byte == b'\n')
        .map(|index| start + index + 1)
        .unwrap_or(start);
    let mut kept = b"--- log truncated ---\n".to_vec();
    kept.extend_from_slice(&bytes[start..]);
    std::fs::write(path, kept)
}

fn unix_now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|duration| duration.as_secs()).unwrap_or(0)
}

fn format_unix_utc(secs: u64) -> String {
    let days = (secs / 86_400) as i64;
    let tod = secs % 86_400;
    let (year, month, day) = civil_from_days(days);
    let hour = tod / 3_600;
    let minute = (tod % 3_600) / 60;
    let second = tod % 60;
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

fn civil_from_days(days_since_epoch: i64) -> (i32, u32, u32) {
    let z = days_since_epoch + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let mut year = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    if month <= 2 {
        year += 1;
    }
    (year as i32, month as u32, day)
}

fn show_main(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn toggle_main(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        if window.is_visible().unwrap_or(false) {
            let _ = window.hide();
        } else {
            show_main(app);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shortcut_is_ctrl_shift_p_on_windows_and_linux() {
        assert_eq!(toggle_modifiers("windows"), Modifiers::CONTROL | Modifiers::SHIFT);
        assert_eq!(toggle_modifiers("linux"), Modifiers::CONTROL | Modifiers::SHIFT);
        assert!(!toggle_modifiers("windows").contains(Modifiers::META));
        assert_eq!(toggle_shortcut_label("windows"), "Ctrl+Shift+P");
        assert_eq!(toggle_shortcut_label("linux"), "Ctrl+Shift+P");
    }

    #[test]
    fn shortcut_stays_command_shift_p_on_macos() {
        assert_eq!(toggle_modifiers("macos"), Modifiers::META | Modifiers::SHIFT);
        assert!(!toggle_modifiers("macos").contains(Modifiers::CONTROL));
        assert_eq!(toggle_shortcut_label("macos"), "Command+Shift+P");
    }

    #[test]
    fn log_path_is_polyagent_log_in_the_tauri_data_dir() {
        let data = dirs::data_dir().expect("data dir");
        assert_eq!(log_file_path().unwrap(), data.join(APP_IDENTIFIER).join(LOG_NAME));
    }

    #[test]
    fn utc_format_matches_known_timestamps() {
        assert_eq!(format_unix_utc(0), "1970-01-01T00:00:00Z");
        assert_eq!(format_unix_utc(86_400), "1970-01-02T00:00:00Z");
        assert_eq!(format_unix_utc(1_609_459_200), "2021-01-01T00:00:00Z");
    }

    #[test]
    fn append_log_line_flattens_newlines_and_truncates() {
        let dir = std::env::temp_dir().join(format!("polyagent-log-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let path = dir.join(LOG_NAME);
        append_log_line(&path, "startup\nsecond").unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert_eq!(text.lines().count(), 1);
        assert!(text.contains("startup second"));
        assert!(text.contains('T') && text.ends_with('\n'));

        std::fs::write(&path, "x".repeat(LOG_LIMIT_BYTES as usize + 64)).unwrap();
        append_log_line(&path, "after-trim").unwrap();
        let trimmed = std::fs::read_to_string(&path).unwrap();
        assert!(trimmed.starts_with("--- log truncated ---"));
        assert!(trimmed.contains("after-trim"));
        assert!(trimmed.len() < LOG_LIMIT_BYTES as usize);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
