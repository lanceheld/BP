fn main() {
    // App commands need an explicit grant in capabilities/ (ADR 0013 §3).
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "fs_open_dialog",
            "fs_save_dialog",
            "fs_read",
            "fs_write",
        ]),
    ))
    .expect("failed to run tauri-build");
}
