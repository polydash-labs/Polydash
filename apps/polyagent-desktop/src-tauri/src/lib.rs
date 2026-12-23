use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Manager, RunEvent, WindowEvent};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

struct StdioSession {
    stdin: ChildStdin,
    /// Framed responses from the reader thread, so a request can time out
    /// instead of blocking forever on a silent MCP server.
    rx: mpsc::Receiver<Result<String, String>>,
    child: Child,
}

struct ComputerHost {
    key_fingerprint: Option<u64>,
    stdin: ChildStdin,
    /// Response lines from the reader thread, so a call can time out
    /// instead of blocking forever on a hung computer host.
    rx: mpsc::Receiver<String>,
    child: Child,
}

struct AppState {
    stdio: Arc<Mutex<HashMap<String, StdioSession>>>,
    computer: Arc<Mutex<Option<ComputerHost>>>,
}

/// How long an MCP stdio request may wait for its response.
const STDIO_TIMEOUT: Duration = Duration::from_secs(120);
/// How long a computer-host call may wait (sandbox start is slow).
const COMPUTER_TIMEOUT: Duration = Duration::from_secs(180);

/// Run blocking work (keychain, disk, child pipes, loopback waits) on
/// Tauri's blocking pool. These used to run inline in `async` commands,
/// where a slow keychain or a silent child process could stall the async
/// runtime that also services the window — on Windows that surfaced as
/// the app opening and then "Not responding".
async fn blocking<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|err| err.to_string())?
}

#[derive(Clone, serde::Serialize)]
struct OauthCallback {
    code: String,
    state: String,
    ticket: String,
    error: String,
    email: String,
}

struct OauthWait {
    rx: Arc<Mutex<Option<mpsc::Receiver<Result<OauthCallback, String>>>>>,
}

fn keychain_set_sync(account: &str, secret: &str) -> Result<(), String> {
    if secret.trim().is_empty() {
        return Err("Nothing to save.".into());
    }
    entry(account)?.set_password(secret.trim()).map_err(|err| err.to_string())
}

fn keychain_get_sync(account: &str) -> Result<Option<String>, String> {
    match entry(account)?.get_password() {
        Ok(value) => Ok(Some(value)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(err) => Err(err.to_string()),
    }
}

#[tauri::command]
async fn keychain_set(account: String, secret: String) -> Result<(), String> {
    blocking(move || keychain_set_sync(&account, &secret)).await
}

#[tauri::command]
async fn keychain_get(account: String) -> Result<Option<String>, String> {
    blocking(move || keychain_get_sync(&account)).await
}

#[tauri::command]
async fn keychain_has(account: String) -> Result<bool, String> {
    blocking(move || Ok(matches!(entry(&account)?.get_password(), Ok(_)))).await
}

#[tauri::command]
async fn keychain_delete(account: String) -> Result<(), String> {
    blocking(move || match entry(&account)?.delete_credential() {
        Ok(()) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(err) => Err(err.to_string()),
    })
    .await
}

#[tauri::command]
async fn app_file_read(app: tauri::AppHandle, name: String) -> Result<Option<Vec<u8>>, String> {
    blocking(move || {
        let path = app_file(&app, &name)?;
        if !path.exists() {
            return Ok(None);
        }
        std::fs::read(path).map(Some).map_err(|err| err.to_string())
    })
    .await
}

static WRITE_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Unique temp name per write: concurrent persists used to share one
/// `.tmp` path and could rename each other's half-written bytes.
fn tmp_file_name(name: &str) -> String {
    let count = WRITE_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{name}.{}.{count}.tmp", std::process::id())
}

#[tauri::command]
async fn app_file_write(app: tauri::AppHandle, name: String, bytes: Vec<u8>) -> Result<(), String> {
    blocking(move || {
        let path = app_file(&app, &name)?;
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent).map_err(|err| err.to_string())?;
        }
        // Atomic replace: a crash mid-write must never truncate the only copy
        // of the local database (that made every later launch fail to open).
        let tmp = path.with_file_name(tmp_file_name(&name));
        let result = (|| {
            let mut file = std::fs::File::create(&tmp).map_err(|err| err.to_string())?;
            file.write_all(&bytes).map_err(|err| err.to_string())?;
            file.sync_all().map_err(|err| err.to_string())?;
            drop(file);
            std::fs::rename(&tmp, &path).map_err(|err| err.to_string())
        })();
        if result.is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
        result
    })
    .await
}

// --- Local files on this computer -------------------------------------------
// The TypeScript gate in src/lib/local-files.ts refuses paths outside the
// folders the user shared. These commands run the second gate in Rust:
// every path is canonicalised (resolving symlinks) and checked against the
// canonicalised grants before the disk is touched. A path must pass both.
// No new crates: std only. No plugin-fs / plugin-shell / plugin-dialog.
//
// NOTE: this module has not been compiled on the dev VM (no Rust toolchain
// there). Run `cargo check` / the desktop CI build before cutting a release.

const MAX_LOCAL_READ_BYTES: u64 = 1_048_576;
const MAX_LOCAL_SEARCH_HITS: usize = 50;

/// Strip the Windows `\\?\` extended-length prefix for display and storage.
fn display_path(path: &Path) -> String {
    let text = path.to_string_lossy().into_owned();
    text.strip_prefix(r"\\?\").map(|rest| rest.to_string()).unwrap_or(text)
}

/// Canonicalise the granted folders. A grant that no longer exists, or that
/// is the disk root / the home folder / a parent of home, is refused — the
/// user must re-share a narrower folder in Settings.
fn localfs_grants(grants: &[String]) -> Result<Vec<PathBuf>, String> {
    let home = dirs::home_dir().map(|path| std::fs::canonicalize(&path).unwrap_or(path));
    let mut out = Vec::new();
    for grant in grants {
        let canonical = std::fs::canonicalize(grant)
            .map_err(|_| format!("A folder you shared is missing: {grant}. Remove it in Settings and share it again."))?;
        if canonical.parent().is_none() {
            return Err("Sharing the whole disk is not allowed. Share one folder instead.".into());
        }
        if let Some(home) = &home {
            if &canonical == home || home.starts_with(&canonical) {
                return Err("Sharing your whole home folder is not allowed. Share one folder inside it instead.".into());
            }
        }
        out.push(canonical);
    }
    Ok(out)
}

fn localfs_contains(grants: &[PathBuf], path: &Path) -> bool {
    grants.iter().any(|grant| path.starts_with(grant))
}

fn localfs_resolve(grants: &[String], path: &str) -> Result<(Vec<PathBuf>, PathBuf), String> {
    let grants = localfs_grants(grants)?;
    let canonical = std::fs::canonicalize(path).map_err(|_| format!("Could not open that file or folder: {path}"))?;
    if !localfs_contains(&grants, &canonical) {
        return Err("That file is outside the folders you shared. Add its folder in Settings first.".into());
    }
    Ok((grants, canonical))
}

fn localfs_canonicalize_sync(path: String) -> Result<serde_json::Value, String> {
    let resolved = std::fs::canonicalize(&path).map_err(|_| format!("Could not open that folder: {path}"))?;
    if !resolved.is_dir() {
        return Err("That is a file, not a folder. Share the folder it lives in.".into());
    }
    let home = dirs::home_dir().as_deref().map(display_path).unwrap_or_default();
    Ok(serde_json::json!({ "path": display_path(&resolved), "home": home }))
}

fn localfs_list_sync(path: String, grants: Vec<String>) -> Result<Vec<serde_json::Value>, String> {
    let (grants, dir) = localfs_resolve(&grants, &path)?;
    if !dir.is_dir() {
        return Err("That is a file, not a folder.".into());
    }
    let mut entries: Vec<serde_json::Value> = Vec::new();
    let read = std::fs::read_dir(&dir).map_err(|err| err.to_string())?;
    for entry in read.flatten() {
        let child = entry.path();
        // A symlink that points outside the shared folders is skipped.
        if let Ok(canonical) = std::fs::canonicalize(&child) {
            if !localfs_contains(&grants, &canonical) {
                continue;
            }
        }
        let kind = entry.file_type().map_err(|err| err.to_string())?;
        let size = if kind.is_file() { entry.metadata().ok().map(|meta| meta.len()) } else { None };
        entries.push(serde_json::json!({
            "name": entry.file_name().to_string_lossy(),
            "path": display_path(&child),
            "kind": if kind.is_dir() { "folder" } else { "file" },
            "size": size,
        }));
        if entries.len() >= 200 {
            break;
        }
    }
    entries.sort_by(|a, b| {
        let a_dir = a.get("kind").and_then(|v| v.as_str()) == Some("folder");
        let b_dir = b.get("kind").and_then(|v| v.as_str()) == Some("folder");
        b_dir.cmp(&a_dir).then(
            a.get("name").and_then(|v| v.as_str()).unwrap_or("")
                .to_lowercase()
                .cmp(&b.get("name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase()),
        )
    });
    Ok(entries)
}

fn localfs_read_sync(path: String, grants: Vec<String>) -> Result<serde_json::Value, String> {
    let (_grants, file) = localfs_resolve(&grants, &path)?;
    let meta = std::fs::metadata(&file).map_err(|err| err.to_string())?;
    if !meta.is_file() {
        return Err("That is a folder, not a file.".into());
    }
    if meta.len() > MAX_LOCAL_READ_BYTES {
        return Err("That file is larger than 1 MB. Polyagent only reads files up to 1 MB.".into());
    }
    let bytes = std::fs::read(&file).map_err(|err| err.to_string())?;
    if bytes.iter().take(8192).any(|byte| *byte == 0) {
        return Err("That file is not plain text — it looks like a photo, archive, or app file. Polyagent can only read text files.".into());
    }
    let content = String::from_utf8_lossy(&bytes).into_owned();
    let truncated = content.chars().count() > 20_000;
    Ok(serde_json::json!({ "content": content, "bytes": bytes.len(), "truncated": truncated }))
}

fn localfs_write_sync(path: String, content: String, grants: Vec<String>) -> Result<(), String> {
    let grants = localfs_grants(&grants)?;
    let raw = Path::new(&path);
    let name = raw.file_name().and_then(|n| n.to_str()).unwrap_or("").to_string();
    if name.is_empty() || name == "." || name == ".." || name.contains('/') || name.contains('\\') {
        return Err("That file name is not allowed.".into());
    }
    let parent = raw.parent().ok_or("That file has no folder.")?;
    let dir = std::fs::canonicalize(parent).map_err(|_| "That folder does not exist yet. Create it first, then save the file.".to_string())?;
    if !localfs_contains(&grants, &dir) {
        return Err("That file is outside the folders you shared. Add its folder in Settings first.".into());
    }
    let target = dir.join(&name);
    if target.is_dir() {
        return Err("That is a folder, not a file.".into());
    }
    std::fs::write(&target, content).map_err(|err| err.to_string())
}

struct SearchBudget {
    visited: usize,
    hits: Vec<serde_json::Value>,
}

fn localfs_search_walk(dir: &Path, grants: &[PathBuf], query: &str, depth: u8, budget: &mut SearchBudget) {
    if budget.hits.len() >= MAX_LOCAL_SEARCH_HITS || budget.visited >= 500 || depth > 8 {
        return;
    }
    let read = match std::fs::read_dir(dir) {
        Ok(read) => read,
        Err(_) => return,
    };
    for entry in read.flatten() {
        if budget.hits.len() >= MAX_LOCAL_SEARCH_HITS || budget.visited >= 500 {
            return;
        }
        let child = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with('.') || name == "node_modules" || name == "target" {
            continue;
        }
        let kind = match entry.file_type() {
            Ok(kind) => kind,
            Err(_) => continue,
        };
        if kind.is_symlink() {
            // Follow only links that stay inside the shared folders.
            match std::fs::canonicalize(&child) {
                Ok(canonical) if localfs_contains(grants, &canonical) => {
                    if canonical.is_dir() {
                        localfs_search_walk(&canonical, grants, query, depth + 1, budget);
                    }
                }
                _ => continue,
            }
            continue;
        }
        if kind.is_dir() {
            localfs_search_walk(&child, grants, query, depth + 1, budget);
            continue;
        }
        if !kind.is_file() {
            continue;
        }
        budget.visited += 1;
        if name.to_lowercase().contains(query) {
            budget.hits.push(serde_json::json!({ "path": display_path(&child), "snippet": name }));
            continue;
        }
        let meta = match entry.metadata() {
            Ok(meta) => meta,
            Err(_) => continue,
        };
        if meta.len() > 262_144 {
            continue;
        }
        let bytes = match std::fs::read(&child) {
            Ok(bytes) => bytes,
            Err(_) => continue,
        };
        if bytes.iter().take(8192).any(|byte| *byte == 0) {
            continue;
        }
        let text = String::from_utf8_lossy(&bytes);
        for (index, line) in text.lines().enumerate() {
            if line.to_lowercase().contains(query) {
                budget.hits.push(serde_json::json!({
                    "path": display_path(&child),
                    "line": index + 1,
                    "snippet": line.trim().chars().take(200).collect::<String>(),
                }));
                break;
            }
        }
    }
}

fn localfs_search_sync(query: String, grants: Vec<String>) -> Result<Vec<serde_json::Value>, String> {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return Err("Tell me what to search for.".into());
    }
    let roots = localfs_grants(&grants)?;
    let mut budget = SearchBudget { visited: 0, hits: Vec::new() };
    for root in &roots {
        localfs_search_walk(root, &roots, &needle, 0, &mut budget);
        if budget.hits.len() >= MAX_LOCAL_SEARCH_HITS {
            break;
        }
    }
    Ok(budget.hits)
}


#[tauri::command]
async fn localfs_canonicalize(path: String) -> Result<serde_json::Value, String> {
    blocking(move || localfs_canonicalize_sync(path)).await
}

#[tauri::command]
async fn localfs_list(path: String, grants: Vec<String>) -> Result<Vec<serde_json::Value>, String> {
    blocking(move || localfs_list_sync(path, grants)).await
}

#[tauri::command]
async fn localfs_read(path: String, grants: Vec<String>) -> Result<serde_json::Value, String> {
    blocking(move || localfs_read_sync(path, grants)).await
}

#[tauri::command]
async fn localfs_write(path: String, content: String, grants: Vec<String>) -> Result<(), String> {
    blocking(move || localfs_write_sync(path, content, grants)).await
}

#[tauri::command]
async fn localfs_search(query: String, grants: Vec<String>) -> Result<Vec<serde_json::Value>, String> {
    blocking(move || localfs_search_sync(query, grants)).await
}

/// Find `name` on the parent process PATH so the child can be started by
/// absolute path even though its environment is cleared below.
fn find_on_path(name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return Some(candidate);
        }
        #[cfg(windows)]
        {
            let exe = dir.join(format!("{name}.exe"));
            if exe.is_file() {
                return Some(exe);
            }
        }
    }
    None
}

fn localfs_run_sync(
    runtime: String,
    id: String,
    script_name: String,
    code: String,
    cwd: String,
    timeout_ms: u64,
    grants: Vec<String>,
) -> Result<serde_json::Value, String> {
    if runtime != "node" && runtime != "python3" {
        return Err("Polyagent can run Python or JavaScript on this computer.".into());
    }
    if !id.chars().all(|ch| ch.is_ascii_hexdigit()) || id.len() != 16 {
        return Err("Bad code run id.".into());
    }
    if script_name != "main.py" && script_name != "main.mjs" {
        return Err("Bad script name.".into());
    }
    if code.chars().count() > 20_000 {
        return Err("That program is longer than 20,000 characters.".into());
    }
    let timeout = timeout_ms.clamp(1_000, 30_000);
    let (_grants, dir) = localfs_resolve(&grants, &cwd)?;
    if !dir.is_dir() {
        return Err("That folder does not exist.".into());
    }
    let run_dir = dir.join(".polyagent-run").join(&id);
    std::fs::create_dir_all(&run_dir).map_err(|err| err.to_string())?;
    let script = run_dir.join(&script_name);
    std::fs::write(&script, &code).map_err(|err| err.to_string())?;
    let binary = find_on_path(&runtime)
        .ok_or(format!("Could not find {runtime} on this computer. Install it, then try again."))?;
    // argv only: the interpreter plus the script path. No shell, no pipes,
    // no redirects — the program source is never part of a command line.
    // Clean environment: no proxy variables, no inherited secrets. The
    // program still runs as the user's own account, so this is not a
    // network firewall — which is why every run asks the user first.
    let mut cmd = Command::new(&binary);
    cmd.arg(&script).current_dir(&dir).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    cmd.env_clear();
    if let Some(path) = std::env::var_os("PATH") {
        cmd.env("PATH", path);
    }
    if let Some(home) = std::env::var_os("HOME") {
        cmd.env("HOME", home);
    }
    #[cfg(windows)]
    {
        if let Some(root) = std::env::var_os("SystemRoot") {
            cmd.env("SystemRoot", root);
        }
        if let Some(temp) = std::env::var_os("TEMP") {
            cmd.env("TEMP", temp);
        }
    }
    let mut child = cmd.spawn().map_err(|err| format!("Could not start {runtime}: {err}"))?;
    let stdout_pipe = child.stdout.take().ok_or("The program gave no output.")?;
    let stderr_pipe = child.stderr.take().ok_or("The program gave no error output.")?;
    let (tx, rx) = mpsc::channel::<(bool, String)>();
    // ChildStdout and ChildStderr are different types, so the pipes go
    // behind one trait object before the loop.
    let pipes: Vec<(bool, Box<dyn Read + Send>)> = vec![
        (true, Box::new(stdout_pipe)),
        (false, Box::new(stderr_pipe)),
    ];
    for (is_stdout, mut pipe) in pipes {
        let tx = tx.clone();
        thread::spawn(move || {
            let mut text = String::new();
            let _ = pipe.read_to_string(&mut text);
            let _ = tx.send((is_stdout, text));
        });
    }
    drop(tx);
    // Poll for exit; kill at the timeout. The reader threads finish once
    // the pipes close, so partial output survives a timeout.
    let deadline = std::time::Instant::now() + Duration::from_millis(timeout);
    let mut status = None;
    let mut timed_out = false;
    loop {
        match child.try_wait() {
            Ok(Some(exit)) => {
                status = Some(exit);
                break;
            }
            Ok(None) => {
                if std::time::Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    timed_out = true;
                    break;
                }
                thread::sleep(Duration::from_millis(50));
            }
            Err(err) => return Err(format!("The program could not run: {err}")),
        }
    }
    // Bounded wait for the reader threads: a grandchild holding the pipe
    // open must not hang the app after the program itself has finished.
    let mut stdout = String::new();
    let mut stderr = String::new();
    let mut got = 0;
    while got < 2 {
        match rx.recv_timeout(Duration::from_millis(2_000)) {
            Ok((is_stdout, text)) => {
                if is_stdout {
                    stdout = text;
                } else {
                    stderr = text;
                }
                got += 1;
            }
            Err(_) => break,
        }
    }
    Ok(serde_json::json!({
        "exitCode": if timed_out { 124 } else { status.and_then(|exit| exit.code()).unwrap_or(1) },
        "stdout": stdout,
        "stderr": stderr,
        "timedOut": timed_out,
    }))
}

#[tauri::command]
async fn localfs_run(
    runtime: String,
    id: String,
    script_name: String,
    code: String,
    cwd: String,
    timeout_ms: u64,
    grants: Vec<String>,
) -> Result<serde_json::Value, String> {
    blocking(move || localfs_run_sync(runtime, id, script_name, code, cwd, timeout_ms, grants)).await
}

#[tauri::command]
async fn mcp_stdio_start(
    state: tauri::State<'_, AppState>,
    id: String,
    command: String,
    args: Vec<String>,
    env: HashMap<String, String>,
) -> Result<(), String> {
    let sessions = state.stdio.clone();
    blocking(move || {
        if command.trim().is_empty() || command.contains('\0') {
            return Err("Missing command.".into());
        }
        let mut guard = sessions.lock().map_err(|_| "stdio lock".to_string())?;
        if let Some(mut existing) = guard.remove(&id) {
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
        let (tx, rx) = mpsc::channel::<Result<String, String>>();
        thread::spawn(move || {
            let mut reader = BufReader::new(stdout);
            loop {
                match read_framed(&mut reader) {
                    Ok(frame) => {
                        if tx.send(Ok(frame)).is_err() {
                            return;
                        }
                    }
                    Err(err) => {
                        let _ = tx.send(Err(err));
                        return;
                    }
                }
            }
        });
        guard.insert(id, StdioSession { stdin, rx, child });
        Ok(())
    })
    .await
}

#[tauri::command]
async fn mcp_stdio_request(state: tauri::State<'_, AppState>, id: String, message: serde_json::Value) -> Result<serde_json::Value, String> {
    let sessions = state.stdio.clone();
    blocking(move || {
        let mut guard = sessions.lock().map_err(|_| "stdio lock".to_string())?;
        let want_id = message.get("id").cloned();
        let result = (|| {
            let session = guard.get_mut(&id).ok_or("That stdio server is not running.")?;
            let body = serde_json::to_vec(&message).map_err(|err| err.to_string())?;
            let header = format!("Content-Length: {}\r\n\r\n", body.len());
            session.stdin.write_all(header.as_bytes()).map_err(|err| err.to_string())?;
            session.stdin.write_all(&body).map_err(|err| err.to_string())?;
            session.stdin.flush().map_err(|err| err.to_string())?;
            // Bounded wait: a silent server must not block the app forever.
            // Server notifications (no matching id) are skipped, not
            // mistaken for the response.
            let deadline = std::time::Instant::now() + STDIO_TIMEOUT;
            loop {
                let remaining = deadline.saturating_duration_since(std::time::Instant::now());
                if remaining.is_zero() {
                    return Err("That tool server did not answer in time. It was stopped; try again.".to_string());
                }
                match session.rx.recv_timeout(remaining) {
                    Ok(Ok(raw)) => {
                        let parsed: serde_json::Value = serde_json::from_str(&raw).map_err(|err| err.to_string())?;
                        if let Some(want) = &want_id {
                            if parsed.get("id") != Some(want) {
                                continue;
                            }
                        }
                        return Ok(parsed);
                    }
                    Ok(Err(err)) => return Err(err),
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        return Err("That tool server did not answer in time. It was stopped; try again.".to_string());
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => {
                        return Err("MCP server closed the pipe.".to_string());
                    }
                }
            }
        })();
        if result.is_err() {
            // The pipe is desynced after an error or timeout; a later
            // request must start a fresh server, not read a stale frame.
            if let Some(mut session) = guard.remove(&id) {
                let _ = session.child.kill();
            }
        }
        result
    })
    .await
}

#[tauri::command]
async fn mcp_stdio_stop(state: tauri::State<'_, AppState>, id: String) -> Result<(), String> {
    let sessions = state.stdio.clone();
    blocking(move || {
        let mut guard = sessions.lock().map_err(|_| "stdio lock".to_string())?;
        if let Some(mut session) = guard.remove(&id) {
            let _ = session.child.kill();
        }
        Ok(())
    })
    .await
}

#[tauri::command]
async fn computer_call(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    method: String,
    params: serde_json::Value,
) -> Result<serde_json::Value, String> {
    let computer = state.computer.clone();
    blocking(move || {
        if method == "status" && keychain_get_sync("e2b")?.is_none() {
            return Ok(serde_json::json!({
                "status": "needs_key",
                "message": "Add an E2B API key in Settings. Polyagent starts a desktop sandbox only after you press Start."
            }));
        }
        let mut guard = computer.lock().map_err(|_| "computer lock".to_string())?;
        // The host captures E2B_API_KEY at spawn. If the key was saved or
        // changed after the host started, respawn so Start actually uses it.
        let current_key = keychain_get_sync("e2b")?;
        let current_fp = current_key.as_deref().map(key_fingerprint);
        if let Some(host) = guard.as_ref() {
            if host.key_fingerprint != current_fp {
                if let Some(mut old) = guard.take() { let _ = old.child.kill(); }
            }
        }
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
            // Bounded wait: a hung host must not block the app forever.
            match host.rx.recv_timeout(COMPUTER_TIMEOUT) {
                Ok(response) => {
                    if response.trim().is_empty() {
                        if let Some(mut host) = guard.take() {
                            let _ = host.child.kill();
                        }
                        return Err("The computer host closed.".into());
                    }
                    let parsed: serde_json::Value = serde_json::from_str(&response).map_err(|err| err.to_string())?;
                    if let Some(error) = parsed.get("error").and_then(|value| value.as_str()) {
                        return Err(error.to_string());
                    }
                    return Ok(parsed.get("result").cloned().unwrap_or(serde_json::json!({})));
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    if let Some(mut host) = guard.take() {
                        let _ = host.child.kill();
                    }
                    return Err("The computer host did not answer in time. It was stopped; try again.".into());
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    if let Some(mut host) = guard.take() {
                        let _ = host.child.kill();
                    }
                    return Err("The computer host closed.".into());
                }
            }
        }
        Err("The computer host closed.".into())
    })
    .await
}

fn key_fingerprint(secret: &str) -> u64 {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut hasher = DefaultHasher::new();
    secret.hash(&mut hasher);
    hasher.finish()
}

fn spawn_computer_host(app: &tauri::AppHandle) -> Result<ComputerHost, String> {
    let script = host_script(app)?;
    let key = entry("e2b")?.get_password().ok();
    let mut cmd = Command::new(node_binary());
    cmd.arg(&script)
        .current_dir(script.parent().unwrap_or(std::path::Path::new(".")))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env_remove("E2B_API_KEY");
    if let Some(secret) = &key {
        cmd.env("E2B_API_KEY", secret);
    }
    let mut child = cmd.spawn().map_err(|err| {
        format!("Could not start the computer host (Node.js is required on PATH): {err}")
    })?;
    let stdin = child.stdin.take().ok_or("computer stdin missing")?;
    let stdout = child.stdout.take().ok_or("computer stdout missing")?;
    let (tx, rx) = mpsc::channel::<String>();
    thread::spawn(move || {
        let mut reader = BufReader::new(stdout);
        loop {
            let mut line = String::new();
            match reader.read_line(&mut line) {
                Ok(0) | Err(_) => return,
                Ok(_) => {
                    if tx.send(line).is_err() {
                        return;
                    }
                }
            }
        }
    });
    Ok(ComputerHost { key_fingerprint: key.as_deref().map(key_fingerprint), stdin, rx, child })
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
    if name != "polyagent.sqlite" && !name.starts_with("polyagent.sqlite.corrupt-") {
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

/// Parse one HTTP request off the loopback listener. Returns `None` for
/// anything that is not a real OAuth callback (favicon, prefetch, an
/// empty /callback hit) so the listener keeps waiting instead of
/// consuming its single accept on browser noise and stranding sign-in.
fn parse_oauth_request(text: &str) -> Option<OauthCallback> {
    let request = text.lines().next().unwrap_or("");
    let path = request.split_whitespace().nth(1).unwrap_or("/");
    let (route, query) = match path.split_once('?') {
        Some((route, query)) => (route, query),
        None => (path, ""),
    };
    if route != "/callback" {
        return None;
    }
    let callback = OauthCallback {
        code: query_param(query, "code"),
        state: query_param(query, "state"),
        ticket: query_param(query, "ticket"),
        error: query_param(query, "error"),
        email: query_param(query, "email"),
    };
    if callback.code.is_empty() && callback.ticket.is_empty() && callback.error.is_empty() {
        return None;
    }
    Some(callback)
}

fn read_oauth_callback(mut stream: TcpStream) -> Option<OauthCallback> {
    stream.set_read_timeout(Some(Duration::from_secs(10))).ok();
    // Read until the header block ends; a single read() can return a
    // partial request line on a slow browser.
    let mut buffer = Vec::with_capacity(8192);
    let mut chunk = [0_u8; 2048];
    loop {
        match stream.read(&mut chunk) {
            Ok(0) => break,
            Ok(read) => {
                buffer.extend_from_slice(&chunk[..read]);
                if buffer.windows(4).any(|window| window == b"\r\n\r\n") || buffer.len() >= 8192 {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    let text = String::from_utf8_lossy(&buffer);
    let callback = parse_oauth_request(&text);
    let (status, page) = match &callback {
        Some(found) if found.error.is_empty() => (
            "200 OK",
            "<!doctype html><meta charset=\"utf-8\"><title>Poly</title><body style=\"background:#0a0a0a;color:#fff;font-family:sans-serif;text-align:center;padding-top:20vh\"><h1>Poly is connected ✓</h1><p>Return to the Poly app. This window will close.</p><script>setTimeout(function(){window.close()},900)</script>",
        ),
        Some(_) => (
            "200 OK",
            "<!doctype html><meta charset=\"utf-8\"><title>Polyagent</title><body style=\"background:#0a0a0a;color:#fff;font-family:sans-serif\"><p>Polyagent did not connect. You can close this window.</p>",
        ),
        None => (
            "404 Not Found",
            "<!doctype html><meta charset=\"utf-8\"><title>Polyagent</title><body style=\"background:#0a0a0a;color:#fff;font-family:sans-serif\"><p>Waiting for sign-in to finish\u{2026}</p>",
        ),
    };
    let response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        page.len(),
        page
    );
    let _ = stream.write_all(response.as_bytes());
    callback
}

#[tauri::command]
async fn oauth_loopback_start(state: tauri::State<'_, OauthWait>) -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|err| err.to_string())?;
    let port = listener.local_addr().map_err(|err| err.to_string())?.port();
    listener.set_nonblocking(true).map_err(|err| err.to_string())?;
    let (tx, rx) = mpsc::channel();
    *state.rx.lock().map_err(|err| err.to_string())? = Some(rx);
    thread::spawn(move || {
        // Keep accepting until a real callback arrives or the wait
        // expires: browsers ask for /favicon.ico and prefetch, and a
        // single accept() used to eat one of those and strand sign-in.
        let deadline = std::time::Instant::now() + Duration::from_secs(300);
        loop {
            if std::time::Instant::now() >= deadline {
                let _ = tx.send(Err("Timed out waiting for the browser.".to_string()));
                return;
            }
            match listener.accept() {
                Ok((stream, address)) => {
                    if !address.ip().is_loopback() {
                        continue;
                    }
                    if let Some(callback) = read_oauth_callback(stream) {
                        let _ = tx.send(Ok(callback));
                        return;
                    }
                }
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(50));
                }
                Err(err) => {
                    let _ = tx.send(Err(err.to_string()));
                    return;
                }
            }
        }
    });
    Ok(port)
}

#[tauri::command]
async fn oauth_loopback_wait(state: tauri::State<'_, OauthWait>, timeout_ms: u64) -> Result<OauthCallback, String> {
    let rx = state
        .rx
        .lock()
        .map_err(|err| err.to_string())?
        .take()
        .ok_or("No OAuth listener is waiting.")?;
    let timeout = Duration::from_millis(timeout_ms.clamp(1_000, 300_000));
    blocking(move || match rx.recv_timeout(timeout) {
        Ok(result) => result,
        Err(mpsc::RecvTimeoutError::Timeout) => Err("Timed out waiting for the browser.".into()),
        Err(mpsc::RecvTimeoutError::Disconnected) => Err("The OAuth listener stopped.".into()),
    })
    .await
}

fn validate_external_url(url: &str) -> Result<(), String> {
    if !url.starts_with("https://") || url.len() > 4096 {
        return Err("Refusing to open that URL.".into());
    }
    if url.chars().any(|ch| ch.is_whitespace() || ch.is_control() || ch == '"' || ch == '\'') {
        return Err("Refusing to open that URL.".into());
    }
    Ok(())
}

/// Program + args that open `url` in the system browser on `os`.
///
/// Windows must NOT go through `cmd /C start`: cmd re-parses its
/// command line, so an `&` in the URL (every OAuth start URL has
/// several query params) splits it into separate commands and the
/// browser only ever receives the part before the first `&` —
/// GitHub connect arrived at the broker with `state` but no
/// `code_challenge`, hence "Missing PKCE challenge or state."
/// rundll32's FileProtocolHandler takes the URL as one argument
/// with no shell in between. This one opener serves every
/// connector (broker + MCP-native), so fixing it fixes them all.
fn external_open_command(os: &str, url: &str) -> (&'static str, Vec<String>) {
    match os {
        "windows" => ("rundll32", vec!["url.dll,FileProtocolHandler".into(), url.into()]),
        "macos" => ("open", vec![url.into()]),
        _ => ("xdg-open", vec![url.into()]),
    }
}

#[tauri::command]
async fn open_external(url: String) -> Result<(), String> {
    validate_external_url(&url)?;
    let (program, args) = external_open_command(std::env::consts::OS, &url);
    Command::new(program).args(&args).spawn().map(|_| ()).map_err(|err| err.to_string())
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
            stdio: Arc::new(Mutex::new(HashMap::new())),
            computer: Arc::new(Mutex::new(None)),
        })
        .manage(OauthWait { rx: Arc::new(Mutex::new(None)) })
        .invoke_handler(tauri::generate_handler![
            keychain_set,
            keychain_get,
            keychain_has,
            keychain_delete,
            app_file_read,
            app_file_write,
            localfs_canonicalize,
            localfs_list,
            localfs_read,
            localfs_write,
            localfs_search,
            localfs_run,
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
            // Reached only after the main window was created, so a log that
            // ends here means startup died before the window, not after it.
            startup_log("setup complete");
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
    fn windows_opener_keeps_oauth_query_string_intact() {
        let url = "https://polyagent.cloud/api/oauth/github/start?state=abc&code_challenge=xyz&connector=github&desktop_redirect=http%3A%2F%2F127.0.0.1%3A1234%2Fcallback";
        let (program, args) = external_open_command("windows", url);
        assert_eq!(program, "rundll32");
        assert_eq!(args, vec!["url.dll,FileProtocolHandler".to_string(), url.to_string()]);
    }

    #[test]
    fn shortcut_stays_command_shift_p_on_macos() {
        assert_eq!(toggle_modifiers("macos"), Modifiers::META | Modifiers::SHIFT);
        assert!(!toggle_modifiers("macos").contains(Modifiers::CONTROL));
        assert_eq!(toggle_shortcut_label("macos"), "Command+Shift+P");
    }

    #[test]
    fn oauth_request_ignores_browser_noise_and_keeps_waiting() {
        assert!(parse_oauth_request("GET /favicon.ico HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n").is_none());
        assert!(parse_oauth_request("GET /callback HTTP/1.1\r\n\r\n").is_none());
        assert!(parse_oauth_request("GET /callback?state=only HTTP/1.1\r\n\r\n").is_none());
    }

    #[test]
    fn oauth_request_parses_code_state_ticket_and_email() {
        let found = parse_oauth_request(
            "GET /callback?code=abc&state=xyz&ticket=t1&email=ada%40example.com HTTP/1.1\r\n\r\n",
        )
        .expect("callback");
        assert_eq!(found.code, "abc");
        assert_eq!(found.state, "xyz");
        assert_eq!(found.ticket, "t1");
        assert_eq!(found.email, "ada@example.com");
        let denied = parse_oauth_request("GET /callback?error=access_denied&state=xyz HTTP/1.1\r\n\r\n")
            .expect("error callback");
        assert_eq!(denied.error, "access_denied");
    }

    #[test]
    fn external_url_validation_keeps_oauth_query_intact() {
        assert!(validate_external_url(
            "https://polyagent.cloud/api/oauth/github/start?state=a&code_challenge=b&desktop_redirect=http%3A%2F%2F127.0.0.1%3A43123%2Fcallback"
        )
        .is_ok());
        assert!(validate_external_url("https://example.com/a b").is_err());
        assert!(validate_external_url("https://example.com/\"x").is_err());
        assert!(validate_external_url("http://example.com").is_err());
    }

    #[test]
    fn tmp_file_names_are_unique_per_write() {
        assert_ne!(tmp_file_name("polyagent.sqlite"), tmp_file_name("polyagent.sqlite"));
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
