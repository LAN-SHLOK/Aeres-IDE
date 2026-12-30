//! Login token, Git token and API keys, kept in the password store of the system
//! (Windows Credential Manager, macOS Keychain, Linux Secret Service).

use keyring::{Entry, Error};

const SERVICE: &str = "com.aeres.ide";
const NAMES: [&str; 4] = ["login", "git", "groq", "ai"];
/// Windows allows 2560 bytes per entry, and login tokens can be longer.
const PART_SIZE: usize = 2000;

fn entry(name: &str, part: usize) -> Result<Entry, String> {
    Entry::new(SERVICE, &format!("{name}.{part}")).map_err(|e| e.to_string())
}

fn check_name(name: &str) -> Result<(), String> {
    if NAMES.contains(&name) { Ok(()) } else { Err(format!("Unknown secret: {name}")) }
}

fn delete_from(name: &str, mut part: usize) -> Result<(), String> {
    loop {
        match entry(name, part)?.delete_credential() {
            Ok(()) => part += 1,
            Err(Error::NoEntry) => return Ok(()),
            Err(e) => return Err(e.to_string()),
        }
    }
}

fn read(name: &str) -> Result<Option<String>, String> {
    let mut bytes = Vec::new();
    for part in 0.. {
        match entry(name, part)?.get_secret() {
            Ok(chunk) => bytes.extend(chunk),
            Err(Error::NoEntry) => break,
            Err(e) => return Err(e.to_string()),
        }
    }
    if bytes.is_empty() {
        return Ok(None);
    }
    String::from_utf8(bytes).map(Some).map_err(|e| e.to_string())
}

fn write(name: &str, value: &str) -> Result<(), String> {
    let mut parts = 0;
    for chunk in value.as_bytes().chunks(PART_SIZE) {
        entry(name, parts)?.set_secret(chunk).map_err(|e| e.to_string())?;
        parts += 1;
    }
    delete_from(name, parts) // left over from a longer value
}

/// Removes every saved key and token. The uninstaller calls it when the user asks to delete app data (REL-34).
pub fn forget_all() {
    for name in NAMES {
        let _ = delete_from(name, 0);
    }
}

#[tauri::command]
pub async fn get_secret(name: String) -> Result<Option<String>, String> {
    check_name(&name)?;
    read(&name)
}

/// An empty value deletes the secret.
#[tauri::command]
pub async fn set_secret(name: String, value: String) -> Result<(), String> {
    check_name(&name)?;
    write(&name, &value)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn long_values_survive_and_are_deleted() {
        let name = format!("test-{}", uuid::Uuid::new_v4());
        let long = "é1".repeat(2500);
        write(&name, &long).unwrap();
        assert_eq!(read(&name).unwrap(), Some(long));
        write(&name, "short").unwrap();
        assert_eq!(read(&name).unwrap(), Some("short".into()));
        write(&name, "").unwrap();
        assert_eq!(read(&name).unwrap(), None);
    }
}
