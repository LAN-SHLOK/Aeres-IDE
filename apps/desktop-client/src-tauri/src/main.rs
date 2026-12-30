#![cfg_attr(
    all(not(debug_assertions), target_os = "windows"),
    windows_subsystem = "windows"
)]

fn main() {
  // The uninstaller runs this when the user asks to delete app data (REL-34)
  if std::env::args().any(|a| a == "--clear-user-data") {
    app_lib::clear_user_data();
    return;
  }
  app_lib::run();
}
