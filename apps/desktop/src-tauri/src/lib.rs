//! Tauri shell for Blank Page. File access goes through four commands that wrap
//! `bp_fs::FsService` (ADR 0013): paths come only from native dialogs shown here in Rust,
//! and the frontend refers to files by grant id. Closing the window waits for the page's answer
//! (ADR 0016; the decisions are in `close_guard`). Keep the code here free of logic: it is not
//! covered by tests until the tauri-driver smoke test lands (#145).

mod close_guard;

use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use bp_fs::{
    parse_write_request, DialogProvider, FileType, FsError, FsErrorCode, FsService, GrantedFile,
    Grants, WriteBody, GRANT_HEADER,
};
use close_guard::{CloseAction, CloseGuard};
use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, InvokeBody, Request, Response};
use tauri::menu::{Menu, MenuEvent, MenuItem};
use tauri::{
    AppHandle, CloseRequestApi, Manager, State, WebviewWindow, WebviewWindowBuilder, Window,
    WindowEvent,
};
use tauri_plugin_dialog::{
    DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult,
};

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

/// How long the page has to answer a close request before the native dialog offers to close.
const CLOSE_ANSWER_TIMEOUT: Duration = Duration::from_secs(5);

// Not in the page's string catalog: the page may be dead when these show (ADR 0016 §1, #54).
const CLOSE_TITLE: &str = "Blank Page isn’t responding";
const CLOSE_MESSAGE: &str = "Blank Page is busy or isn’t responding. You can keep waiting, or close it now and lose any changes that haven’t been saved.";
const CLOSE_KEEP_WAITING: &str = "Keep waiting";
const CLOSE_CONFIRM: &str = "Close without saving";
const CLOSE_CANCEL: &str = "Cancel";

/// Whether the native dialog's answer closes the window: only the second button does. The first
/// button (the default) and the third (what dismissing maps to on Linux and Windows) keep it, and
/// so does anything unexpected.
fn closes_window(result: &MessageDialogResult) -> bool {
    matches!(result, MessageDialogResult::Custom(label) if label == CLOSE_CONFIRM)
}

/// The app has one window, so one guard.
struct WindowGuard(Mutex<CloseGuard<Channel<u64>>>);

impl WindowGuard {
    /// Never call into Tauri while holding this: it may run window events on this thread.
    fn lock(&self) -> MutexGuard<'_, CloseGuard<Channel<u64>>> {
        // Every update leaves the guard consistent, even if a holder panicked.
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[tauri::command]
fn window_guard_close(guard: State<'_, WindowGuard>, on_request: Channel<u64>) {
    // Bound to a name so it is dropped after the lock: dropping a channel calls the page.
    let _earlier = guard.lock().guard(on_request);
}

#[tauri::command]
fn window_close_handled(guard: State<'_, WindowGuard>, id: u64) {
    guard.lock().handled(id);
}

/// Closes the calling window without asking.
#[tauri::command]
fn window_close(window: WebviewWindow) -> Result<(), String> {
    window.destroy().map_err(|error| error.to_string())
}

fn on_close_requested(window: &Window, api: &CloseRequestApi) {
    let action = window.state::<WindowGuard>().lock().request();
    match action {
        CloseAction::Close => {}
        CloseAction::Ignore => api.prevent_close(),
        CloseAction::Ask { channel, id } => {
            api.prevent_close();
            show(window);
            let _ = channel.send(id); // if it fails, the timer takes over
            let window = window.clone();
            std::thread::spawn(move || {
                std::thread::sleep(CLOSE_ANSWER_TIMEOUT);
                let overdue = window.state::<WindowGuard>().lock().overdue(id);
                if overdue {
                    offer_to_close(window);
                }
            });
        }
    }
}

/// Brings the window to the front, so the user sees the question in it.
fn show(window: &Window) {
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }
    let _ = window.set_focus();
}

/// The page didn't answer, so ask natively. Three buttons, so that neither Return (the first,
/// harmless button) nor Escape (reported as the third) can close the window: with two buttons
/// Linux reports a dismissed dialog like the second one.
fn offer_to_close(window: Window) {
    window
        .dialog()
        .message(CLOSE_MESSAGE)
        .title(CLOSE_TITLE)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::YesNoCancelCustom(
            CLOSE_KEEP_WAITING.into(),
            CLOSE_CONFIRM.into(),
            CLOSE_CANCEL.into(),
        ))
        .parent(&window)
        .show_with_result(move |result| {
            window.state::<WindowGuard>().lock().dismissed();
            if closes_window(&result) {
                let _ = window.destroy();
            }
        });
}

const QUIT_ID: &str = "quit";

/// Tauri's default menu with its own Quit in the app menu (ADR 0016 §5): the system's Quit ends
/// the process without a close request, so it would drop unsaved changes.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn app_menu(app: &AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let menu = Menu::default(app)?;
    if let Some(app_submenu) = menu.items()?.first().and_then(|item| item.as_submenu()) {
        let count = app_submenu.items()?.len();
        app_submenu.remove_at(count.saturating_sub(1))?;
        app_submenu.append(&MenuItem::with_id(
            app,
            QUIT_ID,
            "Quit Blank Page",
            true,
            Some("Cmd+Q"),
        )?)?;
    }
    Ok(menu)
}

fn on_menu_event(app: &AppHandle, event: MenuEvent) {
    if event.id() == QUIT_ID {
        match app.get_webview_window("main") {
            // Not destroy(): this one asks first.
            Some(window) => {
                let _ = window.close();
            }
            None => app.exit(0),
        }
    }
}

/// Creates the windows of `tauri.conf.json`, which have `"create": false` because only the builder
/// can follow the page's title (ADR 0016 §6).
fn create_windows(app: &AppHandle) -> tauri::Result<()> {
    for config in &app.config().app.windows {
        WebviewWindowBuilder::from_config(app, config)?
            .on_document_title_changed(|window, title| {
                // A reload or a crashed page has no title for a moment.
                if !title.is_empty() {
                    let _ = window.set_title(&title);
                }
            })
            .build()?;
    }
    Ok(())
}

/// Builds and runs the Tauri application.
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(app_menu);
    builder
        .plugin(tauri_plugin_dialog::init())
        .manage(Grants::new())
        .manage(WindowGuard(Mutex::new(CloseGuard::new())))
        .setup(|app| Ok(create_windows(app.handle())?))
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                on_close_requested(window, api);
            }
        })
        .on_menu_event(on_menu_event)
        .invoke_handler(tauri::generate_handler![
            fs_open_dialog,
            fs_save_dialog,
            fs_read,
            fs_write,
            window_guard_close,
            window_close_handled,
            window_close
        ])
        .run(tauri::generate_context!())
        .expect("error while running Blank Page");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_has_one_window_that_run_creates() {
        let context: tauri::Context<tauri::Wry> = tauri::generate_context!();
        assert_eq!(context.config().product_name.as_deref(), Some("Blank Page"));
        let windows = &context.config().app.windows;
        assert_eq!(windows.len(), 1);
        assert_eq!(windows[0].title, "Blank Page");
        assert_eq!(windows[0].label, "main"); // on_menu_event and the capability name it
        assert!(!windows[0].create);
    }

    #[test]
    fn the_page_gets_exactly_these_permissions() {
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        assert_eq!(capability["windows"], serde_json::json!(["main"]));
        assert_eq!(
            capability["permissions"],
            serde_json::json!([
                "core:default",
                "allow-fs-open-dialog",
                "allow-fs-save-dialog",
                "allow-fs-read",
                "allow-fs-write",
                "allow-window-guard-close",
                "allow-window-close-handled",
                "allow-window-close"
            ])
        );
    }

    #[test]
    fn only_the_second_button_closes_the_window() {
        let custom = |label: &str| MessageDialogResult::Custom(label.to_string());
        assert!(closes_window(&custom(CLOSE_CONFIRM)));
        assert!(!closes_window(&custom(CLOSE_KEEP_WAITING)));
        assert!(!closes_window(&custom(CLOSE_CANCEL)));
        // Dismissed, or a result that isn't one of the labels.
        assert!(!closes_window(&MessageDialogResult::Cancel));
        assert!(!closes_window(&MessageDialogResult::No));
        assert!(!closes_window(&MessageDialogResult::Yes));
        assert!(!closes_window(&MessageDialogResult::Ok));
        assert!(!closes_window(&custom("close without saving")));
        assert!(!closes_window(&custom("")));
    }

    #[test]
    fn the_buttons_are_distinct() {
        let labels = [CLOSE_KEEP_WAITING, CLOSE_CONFIRM, CLOSE_CANCEL];
        assert_eq!(
            labels
                .iter()
                .collect::<std::collections::HashSet<_>>()
                .len(),
            3
        );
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
