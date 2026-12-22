//! Blank Page file access for the desktop app (ADR 0013): atomic write, bounded read, and a
//! grant table so the frontend only ever touches paths the user picked in a native dialog.
//!
//! std only, no Tauri: `cargo test -p bp-fs` runs without a webview. The app crate wraps
//! `FsService` in Tauri commands and implements `DialogProvider` over `tauri-plugin-dialog`.
//!
//! `RecoveryStore` keeps the recovery copies of unsaved work (ADR 0021 9b), and `RecentStore` the
//! recent files list, which re-grants paths a dialog granted before (ADR 0022 §8).

mod atomic;
mod error;
mod ipc;
mod read;
mod recent;
mod recovery;
mod service;

pub use atomic::{write_atomic, MAX_FILE_BYTES};
pub use error::{FsError, FsErrorCode};
pub use ipc::{
    parse_recovery_write_request, parse_write_request, RecoveryWrite, WriteBody, GRANT_HEADER,
    RAW_IPC_UNAVAILABLE, RECOVERY_NAME_HEADER, RECOVERY_SAVED_AT_HEADER,
};
pub use read::read_limited;
pub use recent::{RecentEntry, RecentStore, RECENT_LIMIT};
pub use recovery::{RecoveryClaim, RecoveryStore, SettleAction};
pub use service::{DialogProvider, FileType, FsService, Grant, GrantedFile, Grants};
