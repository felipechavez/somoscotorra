// En Windows, sin consola en las compilaciones de producción.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    somoscotorra_desktop_lib::run()
}
