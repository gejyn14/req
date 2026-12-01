fn main() {
    // Listing the commands puts every one of them behind a capability, local pages included.
    let commands = tauri_build::AppManifest::new().commands(&["tab_key", "print_page", "badge", "os_notify", "strip", "server_get", "server_set"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(commands)).expect("tauri build");
}
