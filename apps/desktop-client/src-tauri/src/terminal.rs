//! Terminals of the bottom panel.

use portable_pty::{ChildKiller, CommandBuilder, MasterPty, NativePtySystem, PtySize, PtySystem};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Window};

const HISTORY_BYTES: usize = 200_000;
const SHELLS: &[&str] = &["powershell", "pwsh", "cmd", "bash", "zsh", "fish", "wsl"];
const POWERSHELL_ARGS: &[&str] = &["-NoLogo", "-NoProfile"];
const JS_DEBUG_NOTE: &str = "JavaScript debug terminal: every Node program started here opens an inspector on a free port (NODE_OPTIONS --inspect=0). Attach with Chrome DevTools at chrome://inspect.";

/// The last output, so a terminal still shows it after its panel was closed and opened again.
#[derive(Default)]
struct Output {
    text: String,
    /// Bytes sent since the start. The window uses it to leave out text that it already has.
    end: usize,
    exit_code: Option<u32>,
}

struct Terminal {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    output: Arc<Mutex<Output>>,
    /// The window that opened it. Its terminals end when that window closes (RUN-34).
    window: String,
}

lazy_static::lazy_static! {
    static ref TERMINALS: Mutex<HashMap<String, Terminal>> = Mutex::new(HashMap::new());
}

/// Takes the complete characters out of `bytes`. Half a character at the end stays for the next read.
fn take_text(bytes: &mut Vec<u8>) -> String {
    let complete = match std::str::from_utf8(bytes) {
        Err(e) if e.error_len().is_none() => e.valid_up_to(),
        _ => bytes.len(),
    };
    let rest = bytes.split_off(complete);
    String::from_utf8_lossy(&std::mem::replace(bytes, rest)).into_owned()
}

fn add_history(output: &mut Output, text: &str) {
    output.end += text.len();
    output.text.push_str(text);
    if output.text.len() > HISTORY_BYTES * 2 {
        let mut cut = output.text.len() - HISTORY_BYTES;
        while !output.text.is_char_boundary(cut) {
            cut += 1;
        }
        output.text.drain(..cut);
    }
}

fn is_known_shell(shell: &str) -> bool {
    let name = Path::new(shell).file_stem().unwrap_or_default().to_string_lossy().to_lowercase();
    SHELLS.contains(&name.as_str())
}

/// A kind of terminal the + menu can open. Only profiles from this list can be started by id,
/// and their program and arguments come from here, never from the window.
#[derive(Clone, Debug, PartialEq, serde::Serialize)]
pub struct Profile {
    pub id: String,
    pub name: String,
    pub shell: String,
    pub args: Vec<String>,
    /// windows, unix, wsl or js-debug
    pub kind: String,
    pub available: bool,
}

fn profile(id: &str, name: &str, shell: impl Into<String>, args: &[&str], kind: &str) -> Profile {
    Profile {
        id: id.to_string(),
        name: name.to_string(),
        shell: shell.into(),
        args: args.iter().map(|a| a.to_string()).collect(),
        kind: kind.to_string(),
        available: true,
    }
}

/// The names in `wsl.exe -l -q`. Windows writes it as UTF-16LE, often with a byte order mark;
/// with WSL_UTF8=1 it is UTF-8. Docker Desktop's own distros are left out.
fn parse_wsl_list(bytes: &[u8]) -> Vec<String> {
    let looks_utf16 = bytes.len() >= 2
        && (bytes.starts_with(&[0xff, 0xfe]) || bytes.iter().skip(1).step_by(2).take(16).all(|b| *b == 0));
    let text = if looks_utf16 {
        let units: Vec<u16> = bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    };
    text.lines()
        .map(|line| line.replace(['\u{feff}', '\0'], "").trim().to_string())
        .filter(|name| !name.is_empty() && !name.to_lowercase().starts_with("docker-desktop"))
        .collect()
}

/// A program on PATH, like `where` finds it, without starting a process.
fn on_path(program: &str) -> Option<PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).map(|dir| dir.join(program)).find(|p| p.is_file())
}

/// System32\bash.exe starts WSL, not Git Bash.
fn is_wsl_launcher(path: &Path) -> bool {
    path.to_string_lossy().to_lowercase().replace('/', "\\").contains("\\windows\\system32\\")
}

#[cfg(windows)]
fn git_bash() -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"]
        .iter()
        .filter_map(|var| std::env::var_os(var))
        .map(|dir| PathBuf::from(dir).join("Git").join("bin").join("bash.exe"))
        .collect();
    candidates.push(PathBuf::from(r"C:\Program Files\Git\bin\bash.exe"));
    candidates.push(PathBuf::from(r"C:\Program Files (x86)\Git\bin\bash.exe"));
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        candidates.push(PathBuf::from(local).join("Programs").join("Git").join("bin").join("bash.exe"));
    }
    // Git\cmd\git.exe or Git\mingw64\bin\git.exe: bash is in Git\bin
    if let Some(git) = on_path("git.exe") {
        candidates.extend(git.ancestors().skip(1).take(3).map(|dir| dir.join("bin").join("bash.exe")));
    }
    candidates.into_iter().find(|p| p.is_file() && !is_wsl_launcher(p))
}

/// Runs a small helper program without a console window, and gives up after a few seconds
/// (a broken WSL can hang).
#[cfg(windows)]
fn quiet_output(program: &Path, args: &[&str]) -> Option<Vec<u8>> {
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    let mut child = Command::new(program)
        .args(args)
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdout = child.stdout.take()?;
    let reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        let _ = stdout.read_to_end(&mut bytes);
        bytes
    });
    for _ in 0..50 {
        match child.try_wait() {
            Ok(Some(status)) => return status.success().then(|| reader.join().ok()).flatten(),
            Ok(None) => thread::sleep(Duration::from_millis(100)),
            Err(_) => break,
        }
    }
    let _ = child.kill();
    let _ = child.wait();
    None
}

#[cfg(windows)]
fn detect_profiles() -> Vec<Profile> {
    let system32 = PathBuf::from(std::env::var_os("SystemRoot").unwrap_or_else(|| r"C:\Windows".into())).join("System32");
    let powershell = system32.join("WindowsPowerShell").join("v1.0").join("powershell.exe");
    let powershell = if powershell.is_file() { powershell.to_string_lossy().into_owned() } else { "powershell.exe".to_string() };
    let mut list = vec![profile("powershell", "PowerShell", powershell.clone(), POWERSHELL_ARGS, "windows")];
    let pwsh = on_path("pwsh.exe").or_else(|| {
        let p = PathBuf::from(r"C:\Program Files\PowerShell\7\pwsh.exe");
        p.is_file().then_some(p)
    });
    if let Some(pwsh) = pwsh {
        list.push(profile("pwsh", "PowerShell 7", pwsh.to_string_lossy(), POWERSHELL_ARGS, "windows"));
    }
    let cmd = system32.join("cmd.exe");
    list.push(profile("cmd", "Command Prompt", if cmd.is_file() { cmd.to_string_lossy().into_owned() } else { "cmd.exe".into() }, &[], "windows"));
    if let Some(bash) = git_bash() {
        list.push(profile("git-bash", "Git Bash", bash.to_string_lossy(), &["--login", "-i"], "windows"));
    }
    let wsl = system32.join("wsl.exe");
    if wsl.is_file() {
        for name in quiet_output(&wsl, &["-l", "-q"]).map(|b| parse_wsl_list(&b)).unwrap_or_default() {
            list.push(profile(&format!("wsl:{name}"), &name, wsl.to_string_lossy(), &["-d", &name], "wsl"));
        }
    }
    list.push(profile("js-debug", "JavaScript debug terminal", powershell, POWERSHELL_ARGS, "js-debug"));
    list
}

#[cfg(not(windows))]
fn detect_profiles() -> Vec<Profile> {
    let mut list: Vec<Profile> = Vec::new();
    let login = std::env::var("SHELL").ok().map(PathBuf::from).filter(|p| p.is_file() && is_known_shell(&p.to_string_lossy()));
    let mut add = |path: PathBuf| {
        let stem = path.file_stem().unwrap_or_default().to_string_lossy().to_string();
        if !list.iter().any(|p| p.id == stem) {
            list.push(profile(&stem, &stem, path.to_string_lossy(), &[], "unix"));
        }
    };
    if let Some(shell) = login.clone() {
        add(shell);
    }
    for name in ["bash", "zsh", "fish"] {
        if let Some(path) = on_path(name) {
            add(path);
        }
    }
    let default = login.or_else(|| on_path("bash")).map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|| "bash".into());
    list.push(profile("js-debug", "JavaScript debug terminal", default, &[], "js-debug"));
    list
}

static PROFILES: std::sync::OnceLock<Vec<Profile>> = std::sync::OnceLock::new();

/// Looked for once; later calls are instant.
fn profiles() -> Vec<Profile> {
    PROFILES.get_or_init(detect_profiles).clone()
}

fn find_profile(list: &[Profile], id: &str) -> Result<Profile, String> {
    list.iter().find(|p| p.id == id && p.available).cloned().ok_or_else(|| format!("{id} is not a terminal on this computer"))
}

/// The terminals that exist on this computer, for the + menu and Settings.
#[tauri::command]
pub async fn list_terminal_profiles() -> Result<Vec<Profile>, String> {
    tauri::async_runtime::spawn_blocking(profiles).await.map_err(|e| e.to_string())
}

/// NODE_OPTIONS of the JavaScript debug terminal: what was there, plus an inspector on a free port.
fn debug_node_options(old: Option<&str>) -> String {
    match old.map(str::trim).filter(|o| !o.is_empty()) {
        Some(old) => format!("{old} --inspect=0"),
        None => "--inspect=0".to_string(),
    }
}

/// Folders that go first in PATH, so `python` and `pip` are those of the chosen environment.
fn environment_paths(python: &Path) -> Vec<PathBuf> {
    let Some(folder) = python.parent() else { return vec![] };
    let mut paths = vec![folder.to_path_buf()];
    if cfg!(windows) && folder.join("Scripts").is_dir() {
        paths.push(folder.join("Scripts"));
    }
    paths
}

#[tauri::command]
pub async fn create_terminal(
    app: AppHandle, window: Window, cwd: Option<String>, shell: Option<String>, python: Option<String>, profile: Option<String>,
) -> Result<Value, String> {
    let cwd = cwd.filter(|d| Path::new(d).is_dir());
    // A profile id picks a detected terminal; otherwise the old shell names still work.
    let chosen = match profile.filter(|p| !p.is_empty()) {
        Some(id) => Some(
            tauri::async_runtime::spawn_blocking(move || find_profile(&profiles(), &id)).await.map_err(|e| e.to_string())??,
        ),
        None => None,
    };
    let (shell, mut args, kind) = match &chosen {
        Some(p) => (p.shell.clone(), p.args.clone(), p.kind.as_str()),
        None => {
            let shell = shell.unwrap_or_else(|| if cfg!(windows) { "powershell.exe" } else { "bash" }.to_string());
            if !is_known_shell(&shell) {
                return Err(format!("{shell} is not a known shell"));
            }
            let lower = shell.to_lowercase();
            let args = if lower.contains("powershell") || lower.contains("pwsh") { POWERSHELL_ARGS.iter().map(|a| a.to_string()).collect() } else { vec![] };
            (shell, args, "")
        }
    };
    let name = chosen.as_ref().map(|p| p.name.clone());
    let pair = NativePtySystem::default()
        .openpty(PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 })
        .map_err(|e| e.to_string())?;

    let is_powershell = { let l = shell.to_lowercase(); l.contains("powershell") || l.contains("pwsh") };
    if kind == "wsl" {
        // wsl.exe turns a Windows folder into its Linux path itself
        args.extend(["--cd".to_string(), cwd.clone().unwrap_or_else(|| "~".to_string())]);
    }
    if kind == "js-debug" && is_powershell {
        args.extend(["-NoExit".to_string(), "-Command".to_string(), format!("Write-Host -ForegroundColor DarkGray '{JS_DEBUG_NOTE}'")]);
    }
    let mut cmd = CommandBuilder::new(&shell);
    cmd.args(&args);
    if let Some(dir) = &cwd {
        cmd.cwd(dir);
    }
    if kind == "js-debug" {
        cmd.env("NODE_OPTIONS", debug_node_options(std::env::var("NODE_OPTIONS").ok().as_deref()));
    }
    if chosen.as_ref().is_some_and(|p| p.id == "git-bash") {
        cmd.env("CHERE_INVOKING", "1"); // a login shell stays in the folder instead of going home
    }
    if let Some(python) = python.map(PathBuf::from).filter(|p| p.is_file()).filter(|_| kind != "wsl") {
        let old = std::env::var_os("PATH").unwrap_or_default();
        let all = environment_paths(&python).into_iter().chain(std::env::split_paths(&old));
        if let Ok(path) = std::env::join_paths(all) {
            cmd.env("PATH", path);
        }
        if let Some(venv) = python.parent().and_then(Path::parent).filter(|d| d.join("pyvenv.cfg").is_file()) {
            cmd.env("VIRTUAL_ENV", venv);
        }
    }

    let mut child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    let killer = child.clone_killer();
    let id = uuid::Uuid::new_v4().to_string();
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
    let output = Arc::new(Mutex::new(Output::default()));
    if kind == "js-debug" && !is_powershell {
        add_history(&mut output.lock().unwrap(), &format!("\x1b[90m{JS_DEBUG_NOTE}\x1b[0m\r\n"));
    }

    TERMINALS.lock().unwrap().insert(id.clone(), Terminal { master: pair.master, writer, killer, output: output.clone(), window: window.label().to_string() });

    let (reader_app, reader_id, reader_output) = (app.clone(), id.clone(), output.clone());
    thread::spawn(move || {
        let mut buf = [0u8; 8192];
        let mut bytes = Vec::new();
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            bytes.extend_from_slice(&buf[..n]);
            let text = take_text(&mut bytes);
            if text.is_empty() {
                continue;
            }
            let mut output = reader_output.lock().unwrap();
            add_history(&mut output, &text);
            let _ = reader_app.emit(&format!("terminal:data:{reader_id}"), json!({ "data": text, "end": output.end }));
        }
    });

    let exit_id = id.clone();
    thread::spawn(move || {
        let code = child.wait().map(|status| status.exit_code()).unwrap_or(1);
        thread::sleep(Duration::from_millis(150)); // the last output comes first
        output.lock().unwrap().exit_code = Some(code);
        let _ = app.emit(&format!("terminal:exit:{exit_id}"), json!({ "code": code }));
    });

    Ok(json!({ "id": id, "name": name }))
}

/// Everything the terminal showed until now.
#[tauri::command]
pub async fn attach_terminal(id: String) -> Result<Value, String> {
    let terminals = TERMINALS.lock().unwrap();
    let terminal = terminals.get(&id).ok_or("The terminal is closed")?;
    let output = terminal.output.lock().unwrap();
    Ok(json!({ "data": output.text, "end": output.end, "exitCode": output.exit_code }))
}

#[tauri::command]
pub async fn write_terminal(id: String, data: String) -> Result<(), String> {
    match TERMINALS.lock().unwrap().get_mut(&id) {
        Some(terminal) => terminal.writer.write_all(data.as_bytes()).map_err(|e| e.to_string()),
        None => Err("The terminal is closed".to_string()),
    }
}

#[tauri::command]
pub async fn resize_terminal(id: String, rows: u16, cols: u16) -> Result<(), String> {
    if let Some(terminal) = TERMINALS.lock().unwrap().get_mut(&id) {
        let _ = terminal.master.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 });
    }
    Ok(())
}

#[tauri::command]
pub async fn kill_terminal(id: String) -> Result<(), String> {
    let terminal = TERMINALS.lock().unwrap().remove(&id);
    if let Some(mut terminal) = terminal {
        let _ = terminal.killer.kill();
    }
    Ok(())
}

/// Ends the terminals, and the programs running in them, that this window opened.
pub fn kill_for_window(label: &str) {
    if let Ok(mut terminals) = TERMINALS.lock() {
        let ids: Vec<String> = terminals.iter().filter(|(_, t)| t.window == label).map(|(id, _)| id.clone()).collect();
        for id in ids {
            if let Some(mut terminal) = terminals.remove(&id) {
                let _ = terminal.killer.kill();
            }
        }
    }
}

pub fn kill_all() {
    if let Ok(mut terminals) = TERMINALS.lock() {
        for (_, mut terminal) in terminals.drain() {
            let _ = terminal.killer.kill();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn characters_that_arrive_in_two_parts_stay_whole() {
        let text = "é😀x".as_bytes();
        let mut bytes = text[..4].to_vec();
        assert_eq!(take_text(&mut bytes), "é");
        bytes.extend_from_slice(&text[4..]);
        assert_eq!(take_text(&mut bytes), "😀x");
        assert!(bytes.is_empty());
        let mut broken = vec![b'a', 0xff, b'b'];
        assert_eq!(take_text(&mut broken), "a\u{fffd}b");
    }

    #[test]
    fn history_keeps_the_end() {
        let mut output = Output::default();
        for _ in 0..HISTORY_BYTES {
            add_history(&mut output, "éa1");
        }
        assert_eq!(output.end, HISTORY_BYTES * 4);
        assert!(output.text.len() <= HISTORY_BYTES * 2 && output.text.ends_with("éa1"));
    }

    #[test]
    fn only_shells_can_be_started() {
        assert!(is_known_shell("powershell.exe") && is_known_shell("/bin/zsh"));
        assert!(is_known_shell(r"C:\Windows\System32\wsl.exe"));
        assert!(!is_known_shell("calc.exe") && !is_known_shell("wslconfig.exe"));
    }

    fn utf16(text: &str, bom: bool) -> Vec<u8> {
        let mut bytes = if bom { vec![0xff, 0xfe] } else { vec![] };
        bytes.extend(text.encode_utf16().flat_map(|u| u.to_le_bytes()));
        bytes
    }

    #[test]
    fn wsl_list_is_read_from_utf16() {
        let names = vec!["Ubuntu".to_string(), "Debian".to_string()];
        assert_eq!(parse_wsl_list(&utf16("Ubuntu\r\nDebian\r\ndocker-desktop\r\ndocker-desktop-data\r\n", true)), names);
        assert_eq!(parse_wsl_list(&utf16("Ubuntu\r\n\0\r\nDebian\r\n", false)), names);
        assert_eq!(parse_wsl_list(b"Ubuntu\nDebian\n"), names); // WSL_UTF8=1
        assert!(parse_wsl_list(&[]).is_empty());
    }

    #[test]
    fn only_detected_profiles_can_be_started() {
        let list = vec![
            profile("powershell", "PowerShell", "powershell.exe", POWERSHELL_ARGS, "windows"),
            profile("wsl:Ubuntu", "Ubuntu", r"C:\Windows\System32\wsl.exe", &["-d", "Ubuntu"], "wsl"),
        ];
        assert_eq!(find_profile(&list, "wsl:Ubuntu").unwrap().args, vec!["-d", "Ubuntu"]);
        assert!(find_profile(&list, "calc").is_err());
        assert!(find_profile(&list, "wsl:Other").is_err());
        assert!(find_profile(&list, "").is_err());
        let mut off = list.clone();
        off[0].available = false;
        assert!(find_profile(&off, "powershell").is_err());
    }

    #[test]
    fn git_bash_is_not_the_wsl_launcher() {
        assert!(is_wsl_launcher(Path::new(r"C:\Windows\System32\bash.exe")));
        assert!(is_wsl_launcher(Path::new("c:/windows/system32/bash.exe")));
        assert!(!is_wsl_launcher(Path::new(r"C:\Program Files\Git\bin\bash.exe")));
    }

    #[test]
    fn debug_terminal_keeps_node_options() {
        assert_eq!(debug_node_options(None), "--inspect=0");
        assert_eq!(debug_node_options(Some("  ")), "--inspect=0");
        assert_eq!(debug_node_options(Some("--max-old-space-size=4096")), "--max-old-space-size=4096 --inspect=0");
    }

    #[test]
    fn detected_profiles_can_all_be_started() {
        let list = detect_profiles();
        assert!(list.iter().any(|p| p.kind == "js-debug"));
        for p in &list {
            assert!(is_known_shell(&p.shell), "{} starts {}", p.id, p.shell);
            assert!(!(p.id == "git-bash" && is_wsl_launcher(Path::new(&p.shell))));
        }
    }

    /// Shows what this computer has: cargo test print_profiles -- --ignored --nocapture
    #[test]
    #[ignore]
    fn print_profiles() {
        for p in detect_profiles() {
            println!("{:<22} {:<28} {:<9} {} {:?}", p.id, p.name, p.kind, p.shell, p.args);
        }
    }
}
