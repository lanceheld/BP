fn main() {
    // App commands need an explicit grant in capabilities/ (ADR 0013 §3).
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "fs_open_dialog",
            "fs_save_dialog",
            "fs_read",
            "fs_write",
            "window_guard_close",
            "window_close_handled",
            "window_close",
            "menu_set",
            "menu_update",
            "recovery_claim",
            "recovery_claimed_read",
            "recovery_settle",
            "recovery_write",
            "recovery_clear",
            "recent_list",
            "recent_add",
            "recent_open",
            "recent_remove",
            "recent_clear",
        ]),
    ))
    .expect("failed to run tauri-build");
}
