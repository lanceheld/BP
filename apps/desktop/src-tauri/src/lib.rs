//! Tauri shell for Blank Page. File access goes through four commands that wrap
//! `bp_fs::FsService` (ADR 0013): paths come only from native dialogs shown here in Rust,
//! and the frontend refers to files by grant id. Keep these wrappers free of logic: they are
//! not covered by tests until the tauri-driver smoke test lands.

use std::path::PathBuf;

use bp_fs::{
    parse_write_request, DialogProvider, FileType, FsError, FsErrorCode, FsService, GrantedFile,
    Grants, WriteBody, GRANT_HEADER,
};
use serde::{Deserialize, Serialize};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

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

/// Runs blocking work (a modal dialog, disk I/O) on the blocking pool, so the async runtime's
/// workers stay free for other commands.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, ErrorDto> + Send + 'static,
) -> Result<T, ErrorDto> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| {
            ErrorDto::from(FsError::with_detail(
                FsErrorCode::Io,
                format!("background task failed: {error}"),
            ))
        })?
}

/// Runs `call` against an `FsService` for `window`'s app.
fn with_service<T>(window: &WebviewWindow, call: impl FnOnce(&FsService<'_>) -> T) -> T {
    let grants = window.state::<Grants>();
    let dialogs = NativeDialogs {
        window: window.clone(),
    };
    call(&FsService {
        grants: &grants,
        dialogs: &dialogs,
    })
}

#[tauri::command]
async fn fs_open_dialog(
    window: WebviewWindow,
    accept: Vec<FileTypeArg>,
) -> Result<Option<HandleDto>, ErrorDto> {
    blocking(move || {
        Ok(with_service(&window, |service| {
            service.open_dialog(&file_types(accept)).map(handle_dto)
        }))
    })
    .await
}

#[tauri::command]
async fn fs_save_dialog(
    window: WebviewWindow,
    suggested_name: String,
    accept: Vec<FileTypeArg>,
) -> Result<Option<HandleDto>, ErrorDto> {
    blocking(move || {
        Ok(with_service(&window, |service| {
            service
                .save_dialog(&suggested_name, &file_types(accept))
                .map(handle_dto)
        }))
    })
    .await
}

#[tauri::command]
async fn fs_read(window: WebviewWindow, id: u64) -> Result<Response, ErrorDto> {
    blocking(move || {
        Ok(Response::new(with_service(&window, |service| {
            service.read(id)
        })?))
    })
    .await
}

#[tauri::command]
async fn fs_write(window: WebviewWindow, request: Request<'_>) -> Result<(), ErrorDto> {
    let header = request.headers().get(GRANT_HEADER).map(|v| v.as_bytes());
    let body = match request.body() {
        InvokeBody::Raw(bytes) => WriteBody::Raw(bytes),
        _ => WriteBody::NotRaw,
    };
    let (id, bytes) = parse_write_request(header, body)?;
    // The body is borrowed from the request, so moving it to spawn_blocking would copy up to
    // 1 GiB. block_in_place instead hands this worker's other tasks to another worker while
    // the write runs. It needs a multi-threaded tokio runtime, which is Tauri's default.
    tokio::task::block_in_place(|| with_service(&window, |service| service.write(id, bytes)))?;
    Ok(())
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
        let error = ErrorDto::from(FsError::with_detail(FsErrorCode::NoSpace, "ENOSPC"));
        assert_eq!(
            serde_json::to_string(&error).unwrap(),
            r#"{"code":"no_space","message":"Not enough disk space","detail":"ENOSPC"}"#
        );
        let bare = ErrorDto::from(FsError::new(FsErrorCode::NotGranted));
        assert_eq!(
            serde_json::to_string(&bare).unwrap(),
            r#"{"code":"not_granted","message":"File access was not granted"}"#
        );
    }
}
