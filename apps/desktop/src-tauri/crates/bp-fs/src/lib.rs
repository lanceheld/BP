//! Blank Page file access for the desktop app (ADR 0013): atomic write, bounded read, and a
//! grant table so the frontend only ever touches paths the user picked in a native dialog.
//!
//! std only, no Tauri: `cargo test -p bp-fs` runs without a webview. The app crate wraps
//! `FsService` in Tauri commands and implements `DialogProvider` over `tauri-plugin-dialog`.

mod atomic;
mod error;
mod ipc;
mod read;
mod service;

pub use atomic::{write_atomic, MAX_FILE_BYTES};
pub use error::{FsError, FsErrorCode};
pub use ipc::{parse_write_request, WriteBody, GRANT_HEADER, RAW_IPC_UNAVAILABLE};
pub use read::read_limited;
pub use service::{DialogProvider, FileType, FsService, GrantedFile, Grants};
