use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::Mutex;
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(AppState {
            stdio: Mutex::new(HashMap::new()),
            computer: Mutex::new(None),
        })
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
            computer_call
        ])
        .setup(|app| {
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

            let shortcut = Shortcut::new(Some(Modifiers::META | Modifiers::SHIFT), Code::KeyP);
            app.global_shortcut().on_shortcut(shortcut, |app, _shortcut, event| {
                if event.state != ShortcutState::Pressed {
                    return;
                }
                toggle_main(app);
            })?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .build(tauri::generate_context!())
        .expect("error while running Polyagent")
        .run(|_app, event| {
            if let RunEvent::ExitRequested { .. } = event {
                // Quit from the tray is the way out. Closing the window hides it.
            }
        });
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
