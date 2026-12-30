//! Reading, writing and searching files.

use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use crate::SKIP_DIRS;

const MAX_RESULTS: usize = 5000;
const MAX_SEARCH_FILE: u64 = 5 * 1024 * 1024;
const MAX_LINE: usize = 300;

#[derive(Clone, Copy, PartialEq, Debug)]
enum Encoding {
    Utf8,
    Utf8Bom,
    Utf16Le,
    Utf16Be,
    Windows1252,
}

lazy_static::lazy_static! {
    /// Files that are not plain UTF-8 are saved the way they were found.
    static ref ENCODINGS: Mutex<HashMap<PathBuf, Encoding>> = Mutex::new(HashMap::new());
}

fn decode(bytes: Vec<u8>) -> Result<(String, Encoding), String> {
    let utf16 = |rest: &[u8], unit: fn([u8; 2]) -> u16| {
        String::from_utf16_lossy(&rest.chunks_exact(2).map(|c| unit([c[0], c[1]])).collect::<Vec<_>>())
    };
    if let Some(rest) = bytes.strip_prefix(b"\xef\xbb\xbf") {
        if let Ok(text) = std::str::from_utf8(rest) {
            return Ok((text.to_string(), Encoding::Utf8Bom));
        }
    }
    if let Some(rest) = bytes.strip_prefix(b"\xff\xfe") {
        return Ok((utf16(rest, u16::from_le_bytes), Encoding::Utf16Le));
    }
    if let Some(rest) = bytes.strip_prefix(b"\xfe\xff") {
        return Ok((utf16(rest, u16::from_be_bytes), Encoding::Utf16Be));
    }
    if bytes.iter().take(8000).any(|b| *b == 0) {
        return Err("This is a binary file, so it cannot be shown as text.".to_string());
    }
    match String::from_utf8(bytes) {
        Ok(text) => Ok((text, Encoding::Utf8)),
        Err(e) => Ok((encoding_rs::WINDOWS_1252.decode_without_bom_handling(e.as_bytes()).0.into_owned(), Encoding::Windows1252)),
    }
}

fn encode(text: String, encoding: Encoding) -> Vec<u8> {
    let utf16 = |mark: [u8; 2], unit: fn(u16) -> [u8; 2]| {
        mark.into_iter().chain(text.encode_utf16().flat_map(unit)).collect::<Vec<u8>>()
    };
    match encoding {
        Encoding::Utf8 => text.into_bytes(),
        Encoding::Utf8Bom => [b"\xef\xbb\xbf".as_slice(), text.as_bytes()].concat(),
        Encoding::Utf16Le => utf16([0xff, 0xfe], u16::to_le_bytes),
        Encoding::Utf16Be => utf16([0xfe, 0xff], u16::to_be_bytes),
        Encoding::Windows1252 => {
            // A character that the old encoding does not have: use UTF-8, so nothing is lost
            let (bytes, _, missing) = encoding_rs::WINDOWS_1252.encode(&text);
            if missing { text.clone().into_bytes() } else { bytes.into_owned() }
        }
    }
}

fn key(path: &str) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| PathBuf::from(path))
}

#[tauri::command]
pub async fn read_file(path: String) -> Result<String, String> {
    let (text, encoding) = decode(std::fs::read(&path).map_err(|e| e.to_string())?)?;
    let mut encodings = ENCODINGS.lock().unwrap();
    if encoding == Encoding::Utf8 {
        encodings.remove(&key(&path));
    } else {
        encodings.insert(key(&path), encoding);
    }
    Ok(text)
}

#[tauri::command]
pub async fn write_file(path: String, data: String) -> Result<(), String> {
    let encoding = ENCODINGS.lock().unwrap().get(&key(&path)).copied().unwrap_or(Encoding::Utf8);
    std::fs::write(&path, encode(data, encoding)).map_err(|e| e.to_string())
}

/// Moves to the Recycle Bin. `permanent` is for places without one, after the user agreed.
#[tauri::command]
pub async fn delete_path(path: String, permanent: Option<bool>) -> Result<(), String> {
    let target = PathBuf::from(&path);
    if permanent != Some(true) {
        return tauri::async_runtime::spawn_blocking(move || trash::delete(&target))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string());
    }
    if target.is_dir() { std::fs::remove_dir_all(target) } else { std::fs::remove_file(target) }.map_err(|e| e.to_string())
}

fn copy_all(from: &Path, to: &Path) -> std::io::Result<()> {
    if from.is_dir() {
        std::fs::create_dir(to)?;
        for entry in std::fs::read_dir(from)? {
            let entry = entry?;
            copy_all(&entry.path(), &to.join(entry.file_name()))?;
        }
        Ok(())
    } else {
        std::fs::copy(from, to).map(|_| ())
    }
}

/// Copies a file or folder. An existing one is never replaced.
#[tauri::command]
pub async fn copy_path(from: String, to: String) -> Result<(), String> {
    let (from, to) = (PathBuf::from(from), PathBuf::from(to));
    if to.exists() {
        return Err("A file or folder with this name already exists.".to_string());
    }
    if to.starts_with(&from) {
        return Err("A folder cannot be copied into itself.".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || copy_all(&from, &to))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Shows the file in the file manager, or opens it with its usual program.
#[tauri::command]
pub async fn open_path(path: String, reveal: bool) -> Result<(), String> {
    let target = std::fs::canonicalize(&path).map_err(|e| e.to_string())?;
    let target = target.to_string_lossy().trim_start_matches(r"\\?\").to_string();
    let mut command;
    if cfg!(windows) {
        command = std::process::Command::new("explorer.exe");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.raw_arg(if reveal { format!("/select,\"{target}\"") } else { format!("\"{target}\"") });
        }
    } else if cfg!(target_os = "macos") {
        command = std::process::Command::new("open");
        if reveal {
            command.arg("-R");
        }
        command.arg(target);
    } else {
        command = std::process::Command::new("xdg-open");
        command.arg(if reveal { Path::new(&target).parent().unwrap_or(Path::new("/")).to_path_buf() } else { target.into() });
    }
    command.spawn().map(|_| ()).map_err(|e| e.to_string())
}

fn search_file(path: &Path, re: &regex::Regex, results: &mut Vec<Value>) -> std::io::Result<()> {
    let mut file = File::open(path)?;
    if file.metadata()?.len() > MAX_SEARCH_FILE {
        return Ok(());
    }
    let mut start = [0u8; 1024];
    let read = file.read(&mut start)?;
    if start[..read].contains(&0) {
        return Ok(()); // not a text file
    }
    file.rewind()?;
    for (i, line) in BufReader::new(file).split(b'\n').enumerate() {
        let line = line?;
        let line = String::from_utf8_lossy(&line);
        if re.is_match(line.trim_end_matches('\r')) {
            let text: String = line.trim().chars().take(MAX_LINE).collect();
            results.push(json!({ "file": path.to_string_lossy(), "line": i + 1, "text": text }));
            if results.len() >= MAX_RESULTS {
                break;
            }
        }
    }
    Ok(())
}

fn search_folder(folder: &Path, re: &regex::Regex, results: &mut Vec<Value>) {
    let Ok(entries) = std::fs::read_dir(folder) else { return };
    for entry in entries.flatten() {
        if results.len() >= MAX_RESULTS {
            return;
        }
        // file_type does not follow links, so a link to a parent folder cannot loop
        let Ok(kind) = entry.file_type() else { continue };
        if kind.is_dir() {
            if !SKIP_DIRS.contains(&entry.file_name().to_string_lossy().as_ref()) {
                search_folder(&entry.path(), re, results);
            }
        } else if kind.is_file() {
            let _ = search_file(&entry.path(), re, results);
        }
    }
}

#[tauri::command]
pub async fn search_in_project(path: String, query: String, match_case: bool, use_regex: bool) -> Result<Value, String> {
    let pattern = if use_regex { query } else { regex::escape(&query) };
    let re = regex::RegexBuilder::new(&pattern).case_insensitive(!match_case).build().map_err(|e| e.to_string())?;
    let results = tauri::async_runtime::spawn_blocking(move || {
        let mut results = Vec::new();
        search_folder(Path::new(&path), &re, &mut results);
        results
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(json!({ "truncated": results.len() >= MAX_RESULTS, "results": results }))
}

/// Is this change interesting? Installs, builds and Git's own files change thousands of files.
pub fn is_project_change(root: &Path, changed: &Path) -> bool {
    let inside = changed.strip_prefix(root).unwrap_or(changed);
    let parts: Vec<_> = inside.iter().map(|p| p.to_string_lossy()).collect();
    match parts.iter().position(|p| SKIP_DIRS.contains(&p.as_ref())) {
        None => true,
        // A commit, a switched branch or staged files
        Some(i) if parts[i] == ".git" => parts.get(i + 1).is_some_and(|p| matches!(p.as_ref(), "HEAD" | "index" | "refs")),
        Some(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodings_survive_reading_and_writing() {
        for bytes in [
            b"plain \xc3\xa9".to_vec(), b"\xef\xbb\xbfwith mark".to_vec(), b"caf\xe9 \x80".to_vec(),
            b"\xff\xfeh\0i\0".to_vec(), b"\xfe\xff\0h\0i".to_vec(),
        ] {
            let (text, encoding) = decode(bytes.clone()).unwrap();
            assert!(!text.starts_with('\u{feff}'));
            assert_eq!(encode(text, encoding), bytes);
        }
        assert_eq!(decode(b"caf\xe9".to_vec()).unwrap().0, "café");
        assert_eq!(encode("日本".into(), Encoding::Windows1252), "日本".as_bytes());
        assert!(decode(vec![1, 0, 2]).is_err());
    }

    #[test]
    fn search_skips_binary_files_and_shortens_lines() {
        let dir = std::env::temp_dir().join(format!("aeres-search-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("node_modules")).unwrap();
        std::fs::write(dir.join("a.txt"), format!("no\r\nneedle{}\r\n", "x".repeat(1000))).unwrap();
        std::fs::write(dir.join("b.bin"), b"needle\0").unwrap();
        std::fs::write(dir.join("node_modules/c.txt"), "needle").unwrap();
        let mut results = Vec::new();
        search_folder(&dir, &regex::Regex::new("needle").unwrap(), &mut results);
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0]["line"], 2);
        assert_eq!(results[0]["text"].as_str().unwrap().len(), MAX_LINE);
    }

    #[test]
    fn folders_are_copied_and_never_replaced() {
        let dir = std::env::temp_dir().join(format!("aeres-copy-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("a/sub")).unwrap();
        std::fs::write(dir.join("a/sub/x.txt"), "x").unwrap();
        let copy = |from: &str, to: &str| {
            let path = |p: &str| dir.join(p).to_string_lossy().to_string();
            tauri::async_runtime::block_on(copy_path(path(from), path(to)))
        };
        assert!(copy("a", "b").is_ok());
        let copied = std::fs::read_to_string(dir.join("b/sub/x.txt")).unwrap();
        let (again, inside) = (copy("a", "b"), copy("a", "a/sub/a"));
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(copied, "x");
        assert!(again.is_err() && inside.is_err());
    }

    #[test]
    fn only_project_changes_are_reported() {
        let root = Path::new("/p/target/app"); // a folder above the project may have any name
        for (path, expected) in [
            ("src/a.js", true), ("node_modules/x/y.js", false), ("sub/dist/a.js", false),
            (".git/HEAD", true), (".git/refs/heads/main", true), (".git/objects/ab/cd", false),
        ] {
            assert_eq!(is_project_change(root, &root.join(path)), expected, "{path}");
        }
    }
}
