use std::sync::{Arc, Mutex};
use tauri::{AppHandle, Manager, State, Emitter, WebviewWindowBuilder, WebviewUrl};
use serde_json::Value;
use std::collections::HashMap;
use std::process::{Command, Stdio, Child};
use std::io::{BufRead, BufReader, Write};
use std::thread;
use notify::{Watcher, RecursiveMode, RecommendedWatcher};
use std::path::Path;

mod files;
mod secrets;
mod terminal;

/// The backend's log lines can contain the session token (WebSocket addresses) or the preview key.
/// They go to a file in the Temp folder, so the values are hidden first.
fn redact_secrets(line: &str) -> String {
    static SECRET: std::sync::OnceLock<regex::Regex> = std::sync::OnceLock::new();
    SECRET
        .get_or_init(|| regex::Regex::new(r#"(?i)([?&](?:token|key)=)[^&\s"']+"#).unwrap())
        .replace_all(line, "${1}***")
        .into_owned()
}

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

/// Build a command that never flashes a console window in the packaged Windows app.
fn background_command(program: &str) -> Command {
    #[allow(unused_mut)]
    let mut cmd = Command::new(program);
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

lazy_static::lazy_static! {
    static ref DEBUG_PROCESSES: Arc<Mutex<HashMap<String, Child>>> = Arc::new(Mutex::new(HashMap::new()));
    /// Secret for this run. Only the backend process and the app window receive it.
    static ref SESSION_TOKEN: String = uuid::Uuid::new_v4().simple().to_string() + &uuid::Uuid::new_v4().simple().to_string();
    /// One per window: window label -> watcher
    static ref WATCHERS: Mutex<HashMap<String, RecommendedWatcher>> = Mutex::new(HashMap::new());
}

/// Tells the window when files of its project change. The event carries the project folder.
#[tauri::command]
async fn watch_project(app: AppHandle, window: tauri::Window, path: String) -> Result<(), String> {
    WATCHERS.lock().unwrap().remove(window.label());
    let root = Path::new(&path).to_path_buf();
    let project = path.clone();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| match res {
        Ok(event) => {
            // Access events happen on every read
            if !matches!(event.kind, notify::EventKind::Access(_))
                && event.paths.iter().any(|p| files::is_project_change(&root, p))
            {
                let _ = app.emit("tauri://file-changed", &project);
            }
        }
        Err(e) => println!("watch error: {:?}", e),
    })
    .map_err(|e| e.to_string())?;
    watcher.watch(Path::new(&path), RecursiveMode::Recursive).map_err(|e| e.to_string())?;
    WATCHERS.lock().unwrap().insert(window.label().to_string(), watcher);
    Ok(())
}

#[tauri::command]
async fn debug_launch(app: AppHandle, file_path: String, cwd: Option<String>) -> Result<Value, String> {
    let mut cmd = background_command("node");
    cmd.arg(file_path.clone());
    
    // Check extension
    if file_path.ends_with(".py") {
        cmd = background_command("python");
        cmd.arg("-u"); // Unbuffered output
        cmd.arg(file_path.clone());
    }

    if let Some(c) = cwd {
        cmd.current_dir(c);
    } else {
        let path = Path::new(&file_path);
        if let Some(parent) = path.parent() {
            cmd.current_dir(parent);
        }
    }
    
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());
    cmd.stdin(Stdio::piped());
    
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => return Err(e.to_string()),
    };
    
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let session_id = uuid::Uuid::new_v4().to_string();
    
    DEBUG_PROCESSES.lock().unwrap().insert(session_id.clone(), child);
    
    let app_clone1 = app.clone();
    let session_id_clone = session_id.clone();
    thread::spawn(move || {
        let reader = BufReader::new(stdout);
        for line in reader.lines() {
            if let Ok(l) = line {
                let _ = app_clone1.emit("debug:output", format!("{}\n", l));
            }
        }
        // Reap zombie process and remove from map when stdout closes
        if let Ok(mut lock) = DEBUG_PROCESSES.lock() {
            if let Some(mut child) = lock.remove(&session_id_clone) {
                let _ = child.wait();
            }
        }
        let _ = app_clone1.emit("debug:terminated", ());
    });
    
    let app_clone2 = app.clone();
    thread::spawn(move || {
        let reader = BufReader::new(stderr);
        for line in reader.lines() {
            if let Ok(l) = line {
                let _ = app_clone2.emit("debug:output", format!("{}\n", l));
            }
        }
    });
    
    Ok(serde_json::json!({ "session": session_id }))
}

#[tauri::command]
async fn debug_stop(session_id: String) -> Result<(), String> {
    if let Some(mut child) = DEBUG_PROCESSES.lock().unwrap().remove(&session_id) {
        let _ = child.kill();
        let _ = child.wait(); // Reap zombie
    }
    Ok(())
}

#[tauri::command]
async fn debug_evaluate(session_id: String, code: String) -> Result<Value, String> {
    if let Some(child) = DEBUG_PROCESSES.lock().unwrap().get_mut(&session_id) {
        if let Some(stdin) = child.stdin.as_mut() {
            let _ = stdin.write_all(format!("{}\n", code).as_bytes());
            let _ = stdin.flush();
        }
    }
    Ok(serde_json::json!({ "result": "sent to stdin" }))
}

#[derive(serde::Serialize)]
struct Diagnostic {
    source: String,
    message: String,
    line: i32,
    severity: String,
    #[serde(rename = "startColumn")]
    start_column: Option<i32>,
    #[serde(rename = "endLine")]
    end_line: Option<i32>,
    #[serde(rename = "endColumn")]
    end_column: Option<i32>,
}

#[tauri::command]
async fn check_diagnostics(file_path: String) -> Result<Value, String> {
    let path = Path::new(&file_path);
    if !path.exists() {
        return Ok(serde_json::json!({ "diagnostics": [] }));
    }
    
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
    let mut diagnostics: Vec<Diagnostic> = Vec::new();
    
    match ext.as_str() {
        "js" | "jsx" | "ts" | "tsx" => {
            #[cfg(target_os = "windows")]
            let npx_cmd = "npx.cmd";
            #[cfg(not(target_os = "windows"))]
            let npx_cmd = "npx";

            // RUN-33: run ESLint from the project folder so it finds its config and plugins
            let output = background_command(npx_cmd)
                .current_dir(eslint_dir(path))
                .args(["--no-install", "eslint", "--format", "json", &file_path])
                .output();
                
            if let Ok(output) = output {
                if let Ok(json_str) = String::from_utf8(output.stdout) {
                    if let Ok(parsed) = serde_json::from_str::<Value>(&json_str) {
                        if let Some(arr) = parsed.as_array() {
                            if let Some(first) = arr.first() {
                                if let Some(messages) = first.get("messages").and_then(|m| m.as_array()) {
                                    for msg in messages {
                                        let severity = match msg.get("severity").and_then(|s| s.as_i64()) {
                                            Some(2) => "Error".to_string(),
                                            Some(1) => "Warning".to_string(),
                                            _ => "Info".to_string()
                                        };
                                        diagnostics.push(Diagnostic {
                                            source: "eslint".to_string(),
                                            message: msg.get("message").and_then(|m| m.as_str()).unwrap_or("Unknown error").to_string(),
                                            line: msg.get("line").and_then(|l| l.as_i64()).unwrap_or(1) as i32,
                                            severity,
                                            start_column: msg.get("column").and_then(|c| c.as_i64()).map(|c| c as i32),
                                            end_line: msg.get("endLine").and_then(|l| l.as_i64()).map(|l| l as i32),
                                            end_column: msg.get("endColumn").and_then(|c| c.as_i64()).map(|c| c as i32),
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
            }
            
            if diagnostics.is_empty() && ext == "js" {
                let node_cmd = "node";
                if let Ok(output) = background_command(node_cmd).args(["-c", &file_path]).output() {
                    if !output.status.success() {
                        let stderr = String::from_utf8_lossy(&output.stderr);
                        // RUN-33: the real message and line, not just the file name
                        if let Some((line, message)) = node_syntax_error(&stderr) {
                            diagnostics.push(Diagnostic {
                                source: "node-syntax".to_string(),
                                message,
                                line,
                                severity: "Error".to_string(),
                                start_column: None, end_line: None, end_column: None,
                            });
                        }
                    }
                }
            }
        },
        "py" => {
            let python_cmd = "python";
            let output = background_command(python_cmd)
                .args(["-m", "ruff", "check", "--output-format", "json", &file_path])
                .output();
                
            if let Ok(output) = output {
                if let Ok(json_str) = String::from_utf8(output.stdout) {
                    if let Ok(parsed) = serde_json::from_str::<Value>(&json_str) {
                        if let Some(messages) = parsed.as_array() {
                            for msg in messages {
                                let message = msg.get("message").and_then(|m| m.as_str()).unwrap_or("Unknown error").to_string();
                                let code = msg.get("code").and_then(|c| c.as_str()).unwrap_or("");
                                let severity = if message.to_lowercase().contains("error") || code.starts_with("E") || code.starts_with("F") { 
                                    "Error".to_string() 
                                } else { 
                                    "Warning".to_string() 
                                };
                                
                                diagnostics.push(Diagnostic {
                                    source: format!("ruff({})", code),
                                    message,
                                    line: msg.get("location").and_then(|l| l.get("row")).and_then(|r| r.as_i64()).unwrap_or(1) as i32,
                                    severity,
                                    start_column: msg.get("location").and_then(|l| l.get("column")).and_then(|c| c.as_i64()).map(|c| c as i32),
                                    end_line: msg.get("end_location").and_then(|l| l.get("row")).and_then(|r| r.as_i64()).map(|r| r as i32),
                                    end_column: msg.get("end_location").and_then(|l| l.get("column")).and_then(|c| c.as_i64()).map(|c| c as i32),
                                });
                            }
                        }
                    }
                }
            }
            
            if diagnostics.is_empty() {
                let python_script = r#"
import sys, ast, json
try:
    with open(sys.argv[1], 'r', encoding='utf-8') as f:
        ast.parse(f.read())
except SyntaxError as e:
    print(json.dumps([{"message": str(e.msg), "line": e.lineno or 1}]))
except Exception:
    pass
"#;
                if let Ok(output) = background_command(python_cmd)
                    .args(["-c", python_script, &file_path])
                    .output() 
                {
                    if let Ok(json_str) = String::from_utf8(output.stdout) {
                        if let Ok(parsed) = serde_json::from_str::<Value>(&json_str) {
                            if let Some(arr) = parsed.as_array() {
                                for err in arr {
                                    diagnostics.push(Diagnostic {
                                        source: "python-syntax".to_string(),
                                        message: err.get("message").and_then(|m| m.as_str()).unwrap_or("Syntax Error").to_string(),
                                        line: err.get("line").and_then(|l| l.as_i64()).unwrap_or(1) as i32,
                                        severity: "Error".to_string(),
                                        start_column: None, end_line: None, end_column: None,
                                    });
                                }
                            }
                        }
                    }
                }
            }
        },
        "rs" => {
            let mut root_dir = path.parent().unwrap_or(Path::new(".")).to_path_buf();
            // Traverse upwards to find Cargo.toml so we run in the workspace root
            let mut current = root_dir.clone();
            loop {
                if current.join("Cargo.toml").exists() {
                    root_dir = current;
                    break;
                }
                if !current.pop() {
                    break;
                }
            }
            let output = background_command("cargo")
                .current_dir(&root_dir)
                .args(["check", "--message-format=json"])
                .output();
                
            if let Ok(output) = output {
                if let Ok(json_str) = String::from_utf8(output.stdout) {
                    for line in json_str.lines() {
                        if let Ok(parsed) = serde_json::from_str::<Value>(line) {
                            if parsed.get("reason").and_then(|r| r.as_str()) == Some("compiler-message") {
                                if let Some(msg) = parsed.get("message") {
                                    let level = msg.get("level").and_then(|l| l.as_str()).unwrap_or("");
                                    let severity = match level {
                                        "error" | "error: internal compiler error" => "Error".to_string(),
                                        "warning" => "Warning".to_string(),
                                        _ => "Info".to_string()
                                    };
                                    
                                    let mut target_span = None;
                                    if let Some(spans) = msg.get("spans").and_then(|s| s.as_array()) {
                                        for span in spans {
                                            if span.get("is_primary").and_then(|p| p.as_bool()) == Some(true) {
                                                target_span = Some(span);
                                                break;
                                            }
                                        }
                                    }
                                    
                                    if let Some(span) = target_span {
                                        let file_name = span.get("file_name").and_then(|f| f.as_str()).unwrap_or("");
                                        if file_path.replace("\\", "/").ends_with(&file_name.replace("\\", "/")) {
                                            diagnostics.push(Diagnostic {
                                                source: "cargo".to_string(),
                                                message: msg.get("message").and_then(|m| m.as_str()).unwrap_or("").to_string(),
                                                line: span.get("line_start").and_then(|l| l.as_i64()).unwrap_or(1) as i32,
                                                severity,
                                                start_column: span.get("column_start").and_then(|c| c.as_i64()).map(|c| c as i32),
                                                end_line: span.get("line_end").and_then(|l| l.as_i64()).map(|l| l as i32),
                                                end_column: span.get("column_end").and_then(|c| c.as_i64()).map(|c| c as i32),
                                            });
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        },
        "go" => {
            // RUN-32: "go build -e" is not a real flag. Build the package and throw the program away.
            let dir = path.parent().unwrap_or(Path::new("."));
            #[cfg(target_os = "windows")]
            let null_out = "NUL";
            #[cfg(not(target_os = "windows"))]
            let null_out = "/dev/null";
            if let Ok(output) = background_command("go")
                .current_dir(dir)
                .args(["build", "-o", null_out, "."])
                .output() {
                if !output.status.success() {
                    let stderr = String::from_utf8_lossy(&output.stderr);
                    for (line, column, message) in go_errors(&stderr, &file_path) {
                        diagnostics.push(Diagnostic {
                            source: "go".to_string(),
                            message,
                            line,
                            severity: "Error".to_string(),
                            start_column: Some(column),
                            end_line: None, end_column: None,
                        });
                    }
                }
            }
        },
        "c" | "cpp" | "cxx" | "h" | "hpp" => {
            let compiler = if ext == "c" { "gcc" } else { "g++" };
            if let Ok(output) = background_command(compiler)
                .args(["-fsyntax-only", &file_path])
                .output() {
                if !output.status.success() {
                    let stderr = String::from_utf8_lossy(&output.stderr);
                    if let Ok(re) = regex::Regex::new(r"^(.*?):(\d+):(\d+):\s*(error|warning):\s*(.*)$") {
                        for line in stderr.lines() {
                            if let Some(caps) = re.captures(line) {
                                diagnostics.push(Diagnostic {
                                    source: compiler.to_string(),
                                    message: caps.get(5).map_or("Unknown", |m| m.as_str()).to_string(),
                                    line: caps.get(2).and_then(|m| m.as_str().parse::<i32>().ok()).unwrap_or(1),
                                    severity: if caps.get(4).map_or("", |m| m.as_str()) == "error" { "Error".to_string() } else { "Warning".to_string() },
                                    start_column: caps.get(3).and_then(|m| m.as_str().parse::<i32>().ok()),
                                    end_line: None, end_column: None,
                                });
                            }
                        }
                    }
                }
            }
        },
        _ => {}
    }
    
    Ok(serde_json::json!({ "diagnostics": diagnostics }))
}

/// RUN-33: the nearest folder above the file with a package.json or an ESLint config.
fn eslint_dir(file: &Path) -> std::path::PathBuf {
    const MARKERS: [&str; 10] = [
        "package.json", "eslint.config.js", "eslint.config.mjs", "eslint.config.cjs", "eslint.config.ts",
        ".eslintrc", ".eslintrc.js", ".eslintrc.cjs", ".eslintrc.json", ".eslintrc.yml",
    ];
    let start = file.parent().unwrap_or(Path::new("."));
    let mut current = start.to_path_buf();
    loop {
        if MARKERS.iter().any(|m| current.join(m).exists()) {
            return current;
        }
        if !current.pop() {
            return start.to_path_buf();
        }
    }
}

/// RUN-33: read "node -c" output. The first line is "<file>:<line>", the message is the "...Error: ..." line.
fn node_syntax_error(stderr: &str) -> Option<(i32, String)> {
    let line = stderr
        .lines()
        .next()
        .and_then(|first| first.trim_end().rsplit(':').next())
        .and_then(|n| n.trim().parse::<i32>().ok())
        .unwrap_or(1);
    let error_line = regex::Regex::new(r"^\s*[A-Za-z]*Error\b").ok()?;
    let message = stderr
        .lines()
        .find(|l| error_line.is_match(l))
        .or_else(|| stderr.lines().find(|l| !l.trim().is_empty()))?;
    Some((line.max(1), message.trim().to_string()))
}

/// RUN-32: Go errors for this file. Go names files relative to the package ("./main.go" or ".\\main.go").
fn go_errors(stderr: &str, file_path: &str) -> Vec<(i32, i32, String)> {
    let Ok(re) = regex::Regex::new(r"^(.+?):(\d+):(\d+):\s*(.*)$") else { return Vec::new() };
    let target = file_path.replace('\\', "/").to_lowercase();
    let mut found = Vec::new();
    for line in stderr.lines() {
        let Some(caps) = re.captures(line.trim()) else { continue };
        let name = caps[1].replace('\\', "/").to_lowercase();
        let name = name.trim_start_matches("./");
        if name.is_empty() || !(target == name || target.ends_with(&format!("/{name}"))) {
            continue;
        }
        let line_no = caps[2].parse().unwrap_or(1);
        let column = caps[3].parse().unwrap_or(1);
        found.push((line_no, column, caps[4].to_string()));
    }
    found
}

struct BackendState {
    port: Mutex<Option<u16>>,
    process: Mutex<Option<Child>>,
}

fn kill_child_tree(mut child: Child) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        let pid = child.id();
        let _ = Command::new("taskkill")
            .args(["/PID", &pid.to_string(), "/T", "/F"])
            .creation_flags(CREATE_NO_WINDOW)
            .output();
    }
    let _ = child.kill();
    let _ = child.wait();
}

impl Drop for BackendState {
    fn drop(&mut self) {
        if let Ok(mut lock) = self.process.lock() {
            if let Some(child) = lock.take() {
                kill_child_tree(child);
            }
        }
    }
}

fn kill_sidecar_process(app_handle: &AppHandle) {
    if let Some(state) = app_handle.try_state::<BackendState>() {
        if let Ok(mut lock) = state.process.lock() {
            if let Some(child) = lock.take() {
                kill_child_tree(child);
            }
        }
    }
}

#[tauri::command]
async fn get_backend_port(state: State<'_, BackendState>) -> Result<u16, String> {
    let port = state.port.lock().unwrap();
    port.ok_or_else(|| "Backend not ready yet".to_string())
}

#[tauri::command]
fn get_backend_token() -> String {
    SESSION_TOKEN.clone()
}

const SKIP_DIRS: &[&str] = &[
    ".git", "node_modules", "__pycache__", ".next", "target", "dist", ".vscode", ".idea", "venv", ".venv",
];

fn build_tree(path: &std::path::Path, node_count: &mut usize) -> Value {
    let path_str = path.to_string_lossy().to_string();

    if *node_count >= 10000 {
        return serde_json::json!({
            "name": "[⚠️ Workspace too large. Truncated at 10,000 files]",
            "path": path_str,
            "type": "file"
        });
    }

    *node_count += 1;
    let name = path.file_name().unwrap_or_default().to_string_lossy().to_string();

    if path.is_dir() {
        let mut children = Vec::new();
        if let Ok(entries) = std::fs::read_dir(path) {
            for entry in entries.flatten() {
                if *node_count >= 10000 {
                    children.push(serde_json::json!({
                        "name": "[⚠️ Workspace too large. Truncated at 10,000 files]",
                        "path": path_str,
                        "type": "file"
                    }));
                    break;
                }

                let entry_path = entry.path();
                let entry_name = entry_path.file_name().unwrap_or_default().to_string_lossy().to_string();
                if entry_path.is_dir() && SKIP_DIRS.contains(&entry_name.as_str()) {
                    continue;
                }
                
                let child = build_tree(&entry_path, node_count);
                let is_warning = child.get("name").and_then(|v| v.as_str()) == Some("[⚠️ Workspace too large. Truncated at 10,000 files]");
                children.push(child);
                
                if is_warning || *node_count >= 10000 {
                    break;
                }
            }
        }
        // Sort: directories first, then files, alphabetically within each group
        children.sort_by(|a, b| {
            let a_type = a.get("type").and_then(|v| v.as_str()).unwrap_or("");
            let b_type = b.get("type").and_then(|v| v.as_str()).unwrap_or("");
            let a_is_dir = a_type == "dir";
            let b_is_dir = b_type == "dir";
            if a_is_dir != b_is_dir {
                return if a_is_dir { std::cmp::Ordering::Less } else { std::cmp::Ordering::Greater };
            }
            let a_name = a.get("name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
            let b_name = b.get("name").and_then(|v| v.as_str()).unwrap_or("").to_lowercase();
            a_name.cmp(&b_name)
        });
        serde_json::json!({
            "name": name,
            "path": path_str,
            "type": "dir",
            "children": children
        })
    } else {
        serde_json::json!({
            "name": name,
            "path": path_str,
            "type": "file"
        })
    }
}

#[tauri::command]
async fn get_tree(path: String) -> Result<Value, String> {
    let root = std::path::Path::new(&path);
    if !root.exists() {
        return Err("Path does not exist".to_string());
    }
    let mut node_count = 0;
    let tree = build_tree(root, &mut node_count);
    // Return just the children array for the root directory
    if let Some(children) = tree.get("children") {
        Ok(children.clone())
    } else {
        Ok(serde_json::json!([]))
    }
}

#[tauri::command]
async fn new_window(app: AppHandle) -> Result<(), String> {
    let _ = WebviewWindowBuilder::new(
        &app,
        format!("main-{}", uuid::Uuid::new_v4()),
        WebviewUrl::App("index.html".into())
    )
    .title("Aeres IDE")
    .inner_size(1200.0, 800.0)
    .min_inner_size(800.0, 600.0)
    .decorations(false)
    .transparent(true)
    .shadow(true)
    .build()
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
async fn create_folder(path: String) -> Result<(), String> {
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())
}

#[tauri::command]
async fn rename_path(old_path: String, new_path: String) -> Result<(), String> {
    // std::fs::rename silently replaces an existing file. Only allow that when both
    // names are the same file, which is how a change of letter case looks on Windows.
    if std::fs::symlink_metadata(&new_path).is_ok() {
        let same_file = matches!(
            (std::fs::canonicalize(&old_path), std::fs::canonicalize(&new_path)),
            (Ok(a), Ok(b)) if a == b
        );
        if !same_file {
            return Err("A file or folder with this name already exists.".to_string());
        }
    }
    std::fs::rename(&old_path, &new_path).map_err(|e| e.to_string())
}

#[tauri::command]
async fn path_exists(path: String) -> Result<bool, String> {
    Ok(std::path::Path::new(&path).exists())
}

/// The window to bring back when Aeres is started again: the first one, else the first still open.
fn window_to_restore(labels: &[String]) -> Option<String> {
    labels.iter().find(|l| l.as_str() == "main").or_else(|| {
        let mut sorted: Vec<&String> = labels.iter().collect();
        sorted.sort();
        sorted.into_iter().next()
    }).cloned()
}

/// Folders where the backend keeps settings, the code index and downloaded models (see config.py).
fn user_data_dirs() -> Vec<std::path::PathBuf> {
    let mut dirs = Vec::new();
    if cfg!(windows) {
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            dirs.push(std::path::PathBuf::from(local).join("Aeres").join("AeresIDE"));
        }
    } else if let Some(home) = std::env::var_os("HOME").map(std::path::PathBuf::from) {
        if cfg!(target_os = "macos") {
            dirs.push(home.join("Library").join("Application Support").join("AeresIDE"));
        } else {
            dirs.push(home.join(".local").join("share").join("AeresIDE"));
            dirs.push(home.join(".config").join("AeresIDE"));
        }
    }
    dirs
}

/// `aeres-ide --clear-user-data`: the uninstaller runs it when "Delete the application data" is
/// ticked, so the code index and the saved keys go too (REL-34).
pub fn clear_user_data() {
    secrets::forget_all();
    for dir in user_data_dirs() {
        let _ = std::fs::remove_dir_all(&dir);
        if let Some(parent) = dir.parent().filter(|p| p.ends_with("Aeres")) {
            let _ = std::fs::remove_dir(parent); // only when empty
        }
    }
    let _ = std::fs::remove_file(std::env::temp_dir().join("aeres_sidecar.log"));
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            // Any open window comes back: the first one may already be closed (UI-36)
            let windows = app.webview_windows();
            let labels: Vec<String> = windows.keys().cloned().collect();
            if let Some(window) = window_to_restore(&labels).and_then(|label| windows.get(&label)) {
                let _ = window.unminimize();
                let _ = window.show();
                let _ = window.set_focus();
            }
            // Manually forward deep links on Windows just in case the deep-link plugin drops them
            for arg in args {
                if arg.to_ascii_lowercase().starts_with("aeres://") {
                    let _ = app.emit("deep-link-received", arg);
                }
            }
        }))
        .plugin(tauri_plugin_deep_link::init())
        // Release builds keep warnings only: the trace level logged every crate's details to disk
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(if cfg!(debug_assertions) { log::LevelFilter::Debug } else { log::LevelFilter::Warn })
                .build(),
        )
        .manage(BackendState {
            port: Mutex::new(None),
            process: Mutex::new(None),
        })
        .setup(|app| {
            // The Windows installers register aeres:// themselves and remove it on uninstall. Registering it
            // again here would leave it behind after an MSI uninstall, so only dev builds do it on Windows.
            // Linux has no installer step for an AppImage.
            #[cfg(any(all(windows, debug_assertions), target_os = "linux"))]
            {
                use tauri_plugin_deep_link::DeepLinkExt;
                if let Err(e) = app.deep_link().register_all() {
                    eprintln!("[deep-link] Failed to register URL schemes: {}", e);
                }
            }

            let handle = app.handle().clone();

            tauri::async_runtime::spawn(async move {
                let log_file = std::env::temp_dir().join("aeres_sidecar.log");
                let _ = std::fs::write(&log_file, "Starting Aeres backend...\n");

                let log_line = {
                    let log_file = log_file.clone();
                    move |msg: &str| {
                        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&log_file) {
                            let _ = f.write_all(msg.as_bytes());
                            let _ = f.write_all(b"\n");
                        }
                    }
                };

                #[cfg(debug_assertions)]
                let mut cmd = {
                    let backend_path = if Path::new("../../python-backend/main.py").exists() {
                        "../../python-backend/main.py"
                    } else if Path::new("../python-backend/main.py").exists() {
                        "../python-backend/main.py"
                    } else if Path::new("apps/python-backend/main.py").exists() {
                        "apps/python-backend/main.py"
                    } else {
                        "main.py"
                    };

                    let backend_dir = Path::new(backend_path).parent().unwrap_or_else(|| Path::new("."));
                    let win_venv = backend_dir.join("venv").join("Scripts").join("python.exe");
                    let unix_venv = backend_dir.join("venv").join("bin").join("python");
                    let python_bin = if win_venv.exists() {
                        win_venv.to_string_lossy().into_owned()
                    } else if unix_venv.exists() {
                        unix_venv.to_string_lossy().into_owned()
                    } else {
                        "python".to_string()
                    };

                    log_line(&format!("Dev backend command: {} {}", python_bin, backend_path));
                    let mut c = Command::new(python_bin);
                    c.arg(backend_path);
                    c
                };

                #[cfg(not(debug_assertions))]
                let mut cmd = {
                    let resource_dir = handle.path().resource_dir().unwrap_or_default();
                    let candidate_a = resource_dir.join("resources").join("backend").join(if cfg!(windows) { "backend.exe" } else { "backend" });
                    let candidate_b = resource_dir.join("backend").join(if cfg!(windows) { "backend.exe" } else { "backend" });
                    let backend_exe = if candidate_a.exists() {
                        candidate_a
                    } else {
                        candidate_b
                    };

                    log_line(&format!("Production backend exe: {}", backend_exe.display()));
                    let mut c = Command::new(&backend_exe);
                    if let Some(parent) = backend_exe.parent() {
                        c.current_dir(parent);
                    }
                    c
                };

                // Pass BACKEND_PORT=0 so Python atomically binds a free OS port with zero TOCTOU race.
                cmd.env("BACKEND_PORT", "0")
                    .env("PYTHONUNBUFFERED", "1")
                    .env("AERES_SESSION_TOKEN", SESSION_TOKEN.as_str())
                    // The backend watches this process and stops when it ends, also after a crash (RUN-27)
                    .env("AERES_PARENT_PID", std::process::id().to_string())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped());

                #[cfg(target_os = "windows")]
                {
                    use std::os::windows::process::CommandExt;
                    cmd.creation_flags(CREATE_NO_WINDOW);
                }

                match cmd.spawn() {
                    Ok(mut child) => {
                        let stdout = child.stdout.take();
                        let stderr = child.stderr.take();

                        let state: State<BackendState> = handle.state();
                        *state.process.lock().unwrap() = Some(child);

                        if let Some(out) = stdout {
                            let handle_out = handle.clone();
                            let log_file_out = log_file.clone();
                            thread::spawn(move || {
                                let reader = BufReader::new(out);
                                for line in reader.lines().flatten() {
                                    if let Some(port_str) = line.strip_prefix("AERES_BACKEND_PORT=") {
                                        if let Ok(port) = port_str.trim().parse::<u16>() {
                                            println!("Backend bound atomically on port: {}", port);
                                            let st: State<BackendState> = handle_out.state();
                                            *st.port.lock().unwrap() = Some(port);
                                        }
                                    }
                                    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&log_file_out) {
                                        let _ = f.write_all(format!("sidecar output: {}\n", redact_secrets(&line)).as_bytes());
                                    }
                                }
                            });
                        }

                        if let Some(err) = stderr {
                            let log_file_err = log_file.clone();
                            thread::spawn(move || {
                                let reader = BufReader::new(err);
                                for line in reader.lines().flatten() {
                                    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&log_file_err) {
                                        let _ = f.write_all(format!("sidecar error: {}\n", redact_secrets(&line)).as_bytes());
                                    }
                                }
                            });
                        }
                    }
                    Err(e) => {
                        let msg = format!("Failed to spawn backend process: {}", e);
                        eprintln!("{}", msg);
                        log_line(&msg);
                    }
                }
            });

            Ok(())
        })

        .invoke_handler(tauri::generate_handler![
            get_backend_port, get_backend_token, get_tree, terminal::create_terminal, terminal::list_terminal_profiles,
            terminal::attach_terminal, terminal::write_terminal, terminal::resize_terminal, terminal::kill_terminal,
            debug_launch, debug_stop, debug_evaluate, files::search_in_project, watch_project,
            files::read_file, files::write_file, create_folder, files::delete_path, files::copy_path, files::open_path, rename_path, path_exists,
            new_window, check_diagnostics, secrets::get_secret, secrets::set_secret
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|app_handle, event| match event {
            tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::Destroyed, .. } => {
                terminal::kill_for_window(&label); // RUN-34
            }
            tauri::RunEvent::ExitRequested { .. } | tauri::RunEvent::Exit => {
                kill_sidecar_process(app_handle);
                terminal::kill_all();
                if let Ok(mut processes) = DEBUG_PROCESSES.lock() {
                    for (_, mut p) in processes.drain() {
                        let _ = p.kill();
                    }
                }
            }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::{eslint_dir, go_errors, node_syntax_error, redact_secrets, window_to_restore};

    #[test]
    fn starting_again_brings_back_a_window_even_when_the_first_is_closed() {
        let labels = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(window_to_restore(&labels(&["main-b", "main", "main-a"])), Some("main".into()));
        assert_eq!(window_to_restore(&labels(&["main-b", "main-a"])), Some("main-a".into()));
        assert_eq!(window_to_restore(&[]), None);
    }

    #[test]
    fn node_check_shows_the_real_message_and_line() {
        let stderr = "C:\\proj\\app.js:3\n  let x = ;\n          ^\n\nSyntaxError: Unexpected token ';'\n    at wrapSafe (node:internal)\n";
        assert_eq!(node_syntax_error(stderr), Some((3, "SyntaxError: Unexpected token ';'".to_string())));
        assert_eq!(node_syntax_error(""), None);
    }

    #[test]
    fn go_errors_match_relative_names() {
        let stderr = "# example.com/app\n./main.go:5:2: undefined: foo\n.\\main.go:7:9: missing return\n./other.go:1:1: not this file\n";
        let found = go_errors(stderr, r"C:\proj\app\main.go");
        assert_eq!(found, vec![(5, 2, "undefined: foo".to_string()), (7, 9, "missing return".to_string())]);
        // A file whose name only ends the same way is not a match
        assert!(go_errors("./main.go:1:1: x\n", "/proj/notmain.go").is_empty());
    }

    #[test]
    fn eslint_runs_from_the_project_folder() {
        let root = std::env::temp_dir().join(format!("aeres-eslint-{}", std::process::id()));
        let deep = root.join("src").join("ui");
        std::fs::create_dir_all(&deep).unwrap();
        std::fs::write(root.join("package.json"), "{}").unwrap();
        let file = deep.join("a.js");
        assert_eq!(eslint_dir(&file), root);
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn secrets_are_hidden_in_log_lines() {
        let line = r#"INFO: 127.0.0.1:5 - "WebSocket /api/lsp/ws?token=abc123&x=1" [accepted]"#;
        let out = redact_secrets(line);
        assert!(!out.contains("abc123"));
        assert!(out.contains("?token=***&x=1"));
        assert_eq!(redact_secrets("GET /proxy/3000/?KEY=zz"), "GET /proxy/3000/?KEY=***");
        assert_eq!(redact_secrets("nothing secret"), "nothing secret");
    }
}
