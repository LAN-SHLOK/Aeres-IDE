//! Terminals of the bottom panel.

use portable_pty::{ChildKiller, CommandBuilder, MasterPty, NativePtySystem, PtySize, PtySystem};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;
use tauri::{AppHandle, Emitter};

const HISTORY_BYTES: usize = 200_000;
const SHELLS: &[&str] = &["powershell", "pwsh", "cmd", "bash", "zsh", "fish"];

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
    app: AppHandle, cwd: Option<String>, shell: Option<String>, python: Option<String>,
) -> Result<Value, String> {
    let shell = shell.unwrap_or_else(|| if cfg!(windows) { "powershell.exe" } else { "bash" }.to_string());
    if !is_known_shell(&shell) {
        return Err(format!("{shell} is not a known shell"));
    }
    let pair = NativePtySystem::default()
        .openpty(PtySize { rows: 24, cols: 80, pixel_width: 0, pixel_height: 0 })
        .map_err(|e| e.to_string())?;

    let mut cmd = CommandBuilder::new(&shell);
    if shell.to_lowercase().contains("powershell") || shell.to_lowercase().contains("pwsh") {
        cmd.args(["-NoLogo", "-NoProfile"]);
    }
    if let Some(dir) = cwd.filter(|d| Path::new(d).is_dir()) {
        cmd.cwd(dir);
    }
    if let Some(python) = python.map(PathBuf::from).filter(|p| p.is_file()) {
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

    TERMINALS.lock().unwrap().insert(id.clone(), Terminal { master: pair.master, writer, killer, output: output.clone() });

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

    Ok(json!({ "id": id }))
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
        assert!(!is_known_shell("calc.exe"));
    }
}
