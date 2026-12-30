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
    /// An older encoding without a mark: Windows-1252, Shift_JIS, GBK, Big5, EUC-KR...
    Legacy(&'static encoding_rs::Encoding),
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
        Err(e) => {
            // Guess which older encoding it is. Reading everything as Windows-1252 garbled
            // Japanese, Chinese and Korean files (DATA-22).
            let bytes = e.into_bytes();
            let mut detector = chardetng::EncodingDetector::new(chardetng::Iso2022JpDetection::Deny);
            detector.feed(&bytes, true);
            let found = detector.guess(None, chardetng::Utf8Detection::Deny);
            Ok((found.decode_without_bom_handling(&bytes).0.into_owned(), Encoding::Legacy(found)))
        }
    }
}

/// The bytes to write, and the encoding they are in.
fn encode(text: String, encoding: Encoding) -> (Vec<u8>, Encoding) {
    let utf16 = |mark: [u8; 2], unit: fn(u16) -> [u8; 2]| {
        mark.into_iter().chain(text.encode_utf16().flat_map(unit)).collect::<Vec<u8>>()
    };
    let bytes = match encoding {
        Encoding::Utf8 => text.into_bytes(),
        Encoding::Utf8Bom => [b"\xef\xbb\xbf".as_slice(), text.as_bytes()].concat(),
        Encoding::Utf16Le => utf16([0xff, 0xfe], u16::to_le_bytes),
        Encoding::Utf16Be => utf16([0xfe, 0xff], u16::to_be_bytes),
        Encoding::Legacy(old) => {
            let (bytes, _, missing) = old.encode(&text);
            if missing {
                // A character the old encoding does not have: UTF-8 keeps every character
                return (text.into_bytes(), Encoding::Utf8);
            }
            bytes.into_owned()
        }
    };
    (bytes, encoding)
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
    let (bytes, used) = encode(data, encoding);
    atomic_write(Path::new(&path), &bytes).map_err(|e| e.to_string())?;
    if used != encoding {
        ENCODINGS.lock().unwrap().remove(&key(&path)); // the file is UTF-8 now
    }
    Ok(())
}

/// Write the new content next to the file, then put it in the file's place in one step.
/// Writing into the file directly empties it first, so a crash or a full disk at that moment
/// left an empty or half file (DATA-23).
fn atomic_write(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    // Through a link: replace the file it points to, and keep the link
    let target = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let (Some(dir), Some(name)) = (target.parent(), target.file_name()) else {
        return std::fs::write(&target, bytes);
    };
    let temp = dir.join(format!(".{}.{}.aeres-tmp", name.to_string_lossy(), uuid::Uuid::new_v4().simple()));
    let written = (|| {
        let mut file = File::create(&temp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        if let Ok(meta) = std::fs::metadata(&target) {
            std::fs::set_permissions(&temp, meta.permissions())?;
        }
        std::fs::rename(&temp, &target)
    })();
    if written.is_err() {
        let _ = std::fs::remove_file(&temp);
        if target.exists() && std::fs::metadata(&target).map(|m| m.permissions().readonly()).unwrap_or(false) {
            return written; // a read-only file stays as it is
        }
        // The folder does not allow new files, or another program holds the file open: write in place
        return std::fs::write(&target, bytes);
    }
    Ok(())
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

/// Turns a canonical Windows path into one Explorer understands. `\\?\UNC\server\share` is a
/// network drive and becomes `\\server\share`; cutting off only `\\?\` left `UNC\server`,
/// which Explorer could not find (UI-37).
fn shell_path(path: &str) -> String {
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else {
        path.strip_prefix(r"\\?\").unwrap_or(path).to_string()
    }
}

/// Shows the file in the file manager, or opens it with its usual program.
#[tauri::command]
pub async fn open_path(path: String, reveal: bool) -> Result<(), String> {
    let target = std::fs::canonicalize(&path).map_err(|e| e.to_string())?;
    let target = shell_path(&target.to_string_lossy());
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
    if parts.last().is_some_and(|name| name.ends_with(".aeres-tmp")) {
        return false; // the temporary file of a save (the rename that ends the save is reported)
    }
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
    fn network_drive_paths_reach_explorer_whole() {
        assert_eq!(shell_path(r"\\?\UNC\server\share\notes.txt"), r"\\server\share\notes.txt");
        assert_eq!(shell_path(r"\\?\C:\Users\me\a.py"), r"C:\Users\me\a.py");
        assert_eq!(shell_path("/home/me/a.py"), "/home/me/a.py");
    }

    #[test]
    fn encodings_survive_reading_and_writing() {
        for bytes in [
            b"plain \xc3\xa9".to_vec(), b"\xef\xbb\xbfwith mark".to_vec(), b"caf\xe9 \x80".to_vec(),
            b"\xff\xfeh\0i\0".to_vec(), b"\xfe\xff\0h\0i".to_vec(),
        ] {
            let (text, encoding) = decode(bytes.clone()).unwrap();
            assert!(!text.starts_with('\u{feff}'));
            assert_eq!(encode(text, encoding).0, bytes);
        }
        assert_eq!(decode(b"caf\xe9".to_vec()).unwrap().0, "café");
        let latin = Encoding::Legacy(encoding_rs::WINDOWS_1252);
        assert_eq!(encode("日本".into(), latin), ("日本".as_bytes().to_vec(), Encoding::Utf8));
        assert!(decode(vec![1, 0, 2]).is_err());
    }

    #[test]
    fn asian_encodings_are_read_and_saved_unchanged() {
        // DATA-22: these were read as Windows-1252 and garbled
        let samples = [
            (encoding_rs::SHIFT_JIS, "日本語のテキストです。設定ファイルを読み込みます。"),
            (encoding_rs::GBK, "这是一个简体中文的文本文件，用于测试编码。"),
            (encoding_rs::BIG5, "這是一個繁體中文的文字檔案，用來測試編碼。"),
            (encoding_rs::EUC_KR, "이것은 한국어 텍스트 파일입니다. 인코딩을 시험합니다."),
        ];
        for (enc, text) in samples {
            let bytes = enc.encode(text).0.into_owned();
            let (read, found) = decode(bytes.clone()).unwrap();
            assert_eq!(read, text, "{}", enc.name());
            assert_eq!(encode(read, found).0, bytes, "{}", enc.name());
        }
    }

    #[test]
    fn saving_replaces_the_file_in_one_step() {
        // DATA-23
        let dir = std::env::temp_dir().join(format!("aeres-save-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("a.txt");
        std::fs::write(&file, "old content").unwrap();
        atomic_write(&file, b"new").unwrap();
        assert_eq!(std::fs::read(&file).unwrap(), b"new");
        atomic_write(&dir.join("fresh.txt"), b"x").unwrap();
        assert_eq!(std::fs::read(dir.join("fresh.txt")).unwrap(), b"x");
        // No temporary file is left behind
        let names: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names.len(), 2, "{:?}", names);
        // A read-only file is not replaced
        let mut perms = std::fs::metadata(&file).unwrap().permissions();
        perms.set_readonly(true);
        std::fs::set_permissions(&file, perms.clone()).unwrap();
        assert!(atomic_write(&file, b"changed").is_err());
        assert_eq!(std::fs::read(&file).unwrap(), b"new");
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        std::fs::set_permissions(&file, perms).unwrap();
        std::fs::remove_dir_all(&dir).unwrap();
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
            ("src/.a.js.0f3c.aeres-tmp", false),
        ] {
            assert_eq!(is_project_change(root, &root.join(path)), expected, "{path}");
        }
    }
}
