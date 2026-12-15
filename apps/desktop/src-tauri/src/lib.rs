//! Tauri shell for Blank Page. File access goes through four commands that wrap
//! `bp_fs::FsService` (ADR 0013): paths come only from native dialogs shown here in Rust,
//! and the frontend refers to files by grant id. Keep these wrappers free of logic: they are
//! not covered by tests until the tauri-driver smoke test lands.

use std::path::PathBuf;

use bp_fs::{DialogProvider, FileType, FsError, FsService, GrantedFile, Grants};
use serde::{Deserialize, Serialize};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

/// Header carrying the grant id for `fs_write`, whose body is the raw file bytes.
const GRANT_HEADER: &str = "bp-grant-id";

#[derive(Deserialize)]
struct FileTypeArg {
    description: String,
    extensions: Vec<String>,
}

#[derive(Serialize)]
struct HandleDto {
    id: u64,
    name: String,
    path: String,
}

#[derive(Serialize)]
struct ErrorDto {
    code: &'static str,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    detail: Option<String>,
}

impl From<FsError> for ErrorDto {
    fn from(error: FsError) -> Self {
        Self {
            code: error.code.as_str(),
            message: error.message,
            detail: error.detail,
        }
    }
}

fn file_types(accept: Vec<FileTypeArg>) -> Vec<FileType> {
    accept
        .into_iter()
        .map(|t| FileType {
            description: t.description,
            extensions: t.extensions,
        })
        .collect()
}

fn handle_dto(file: GrantedFile) -> HandleDto {
    HandleDto {
        id: file.id,
        name: file.name,
        path: file.path.to_string_lossy().into_owned(),
    }
}

/// `DialogProvider` over `tauri-plugin-dialog`, parented to the calling window.
struct NativeDialogs {
    window: WebviewWindow,
}

impl NativeDialogs {
    fn builder(&self, accept: &[FileType]) -> tauri_plugin_dialog::FileDialogBuilder<tauri::Wry> {
        accept.iter().fold(
            self.window.dialog().file().set_parent(&self.window),
            |builder, t| {
                let extensions: Vec<&str> = t.extensions.iter().map(String::as_str).collect();
                builder.add_filter(&t.description, &extensions)
            },
        )
    }
}

impl DialogProvider for NativeDialogs {
    fn pick_open(&self, accept: &[FileType]) -> Option<PathBuf> {
        self.builder(accept).blocking_pick_file()?.into_path().ok()
    }

    fn pick_save(&self, suggested_name: &str, accept: &[FileType]) -> Option<PathBuf> {
        self.builder(accept)
            .set_file_name(suggested_name)
            .blocking_save_file()?
            .into_path()
            .ok()
    }
}

// Async so the blocking dialogs and disk I/O never run on the main thread.

#[tauri::command]
async fn fs_open_dialog(
    window: WebviewWindow,
    grants: State<'_, Grants>,
    accept: Vec<FileTypeArg>,
) -> Result<Option<HandleDto>, ErrorDto> {
    let dialogs = NativeDialogs { window };
    let service = FsService {
        grants: &grants,
        dialogs: &dialogs,
    };
    Ok(service.open_dialog(&file_types(accept)).map(handle_dto))
}

#[tauri::command]
async fn fs_save_dialog(
    window: WebviewWindow,
    grants: State<'_, Grants>,
    suggested_name: String,
    accept: Vec<FileTypeArg>,
) -> Result<Option<HandleDto>, ErrorDto> {
    let dialogs = NativeDialogs { window };
    let service = FsService {
        grants: &grants,
        dialogs: &dialogs,
    };
    Ok(service
        .save_dialog(&suggested_name, &file_types(accept))
        .map(handle_dto))
}

#[tauri::command]
async fn fs_read(
    window: WebviewWindow,
    grants: State<'_, Grants>,
    id: u64,
) -> Result<Response, ErrorDto> {
    let dialogs = NativeDialogs { window };
    let service = FsService {
        grants: &grants,
        dialogs: &dialogs,
    };
    Ok(Response::new(service.read(id)?))
}

#[tauri::command]
async fn fs_write(
    window: WebviewWindow,
    grants: State<'_, Grants>,
    request: Request<'_>,
) -> Result<(), ErrorDto> {
    let id = request
        .headers()
        .get(GRANT_HEADER)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok())
        .ok_or_else(|| FsError::new(bp_fs::FsErrorCode::NotGranted))?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(
            FsError::with_detail(bp_fs::FsErrorCode::Io, "expected a raw byte body").into(),
        );
    };
    let dialogs = NativeDialogs { window };
    let service = FsService {
        grants: &grants,
        dialogs: &dialogs,
    };
    Ok(service.write(id, bytes)?)
}

/// Builds and runs the Tauri application.
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(Grants::new())
        .invoke_handler(tauri::generate_handler![
            fs_open_dialog,
            fs_save_dialog,
            fs_read,
            fs_write
        ])
        .run(tauri::generate_context!())
        .expect("error while running Blank Page");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_product_name_and_window_title() {
        let context: tauri::Context<tauri::Wry> = tauri::generate_context!();
        assert_eq!(context.config().product_name.as_deref(), Some("Blank Page"));
        let windows = &context.config().app.windows;
        assert_eq!(windows.len(), 1);
        assert_eq!(windows[0].title, "Blank Page");
    }

    #[test]
    fn errors_serialize_as_code_message_detail() {
        let error = ErrorDto::from(FsError::with_detail(bp_fs::FsErrorCode::NoSpace, "ENOSPC"));
        assert_eq!(
            serde_json::to_string(&error).unwrap(),
            r#"{"code":"no_space","message":"Not enough disk space","detail":"ENOSPC"}"#
        );
        let bare = ErrorDto::from(FsError::new(bp_fs::FsErrorCode::NotGranted));
        assert_eq!(
            serde_json::to_string(&bare).unwrap(),
            r#"{"code":"not_granted","message":"File access was not granted"}"#
        );
    }
}
