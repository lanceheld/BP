//! Tauri shell for Blank Page. File access goes through four commands that wrap
//! `bp_fs::FsService` (ADR 0013): paths come only from native dialogs shown here in Rust,
//! and the frontend refers to files by grant id. Recovery copies go through five `recovery_*`
//! commands over `bp_fs::RecoveryStore`, in the app's own folder (ADR 0021 9b). The recent files
//! list goes through five `recent_*` commands over `bp_fs::RecentStore`: the page sends grant ids
//! and entry ids, never a path (ADR 0022 §8). Closing the window waits for the page's answer
//! (ADR 0016; the decisions are in `close_guard`). Keep the code here free of logic: it is not
//! covered by tests until the tauri-driver smoke test lands (#145).

mod close_guard;
mod menu;

use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use bp_fs::{
    parse_recovery_write_request, parse_write_request, DialogProvider, FileType, FsError,
    FsErrorCode, FsService, GrantedFile, Grants, RecentEntry, RecentStore, RecoveryStore,
    SettleAction, WriteBody, GRANT_HEADER, RECOVERY_NAME_HEADER, RECOVERY_SAVED_AT_HEADER,
};
use close_guard::{CloseAction, CloseGuard};
use menu::MenuState;
use serde::{Deserialize, Serialize};
use tauri::ipc::{Channel, InvokeBody, Request, Response};
use tauri::webview::PageLoadEvent;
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ClaimDto {
    name: Option<String>,
    saved_at: f64,
    byte_length: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum SettleArg {
    Adopt,
    Release,
    Remove,
}

impl From<SettleArg> for SettleAction {
    fn from(action: SettleArg) -> Self {
        match action {
            SettleArg::Adopt => Self::Adopt,
            SettleArg::Release => Self::Release,
            SettleArg::Remove => Self::Remove,
        }
    }
}

/// Runs `call` on the blocking pool against the store, for the calling window's label.
async fn with_recovery<T: Send + 'static>(
    window: WebviewWindow,
    call: impl FnOnce(&RecoveryStore, &str) -> Result<T, FsError> + Send + 'static,
) -> Result<T, ErrorDto> {
    blocking(move || Ok(call(&window.state::<RecoveryStore>(), window.label())?)).await
}

#[tauri::command]
async fn recovery_claim(window: WebviewWindow) -> Result<Option<ClaimDto>, ErrorDto> {
    let claim = with_recovery(window, |store, label| store.claim(label)).await?;
    Ok(claim.map(|claim| ClaimDto {
        name: claim.name,
        // At most 8.64e15, which an f64 holds exactly.
        saved_at: claim.saved_at as f64,
        byte_length: claim.byte_length,
    }))
}

#[tauri::command]
async fn recovery_claimed_read(window: WebviewWindow) -> Result<Response, ErrorDto> {
    let bytes = with_recovery(window, |store, label| store.claimed_read(label)).await?;
    Ok(Response::new(bytes))
}

#[tauri::command]
async fn recovery_settle(window: WebviewWindow, action: SettleArg) -> Result<(), ErrorDto> {
    with_recovery(window, |store, label| store.settle(label, action.into())).await
}

#[tauri::command]
async fn recovery_write(window: WebviewWindow, request: Request<'_>) -> Result<(), ErrorDto> {
    let header = |name| request.headers().get(name).map(|value| value.as_bytes());
    let body = match request.body() {
        InvokeBody::Raw(bytes) => WriteBody::Raw(bytes),
        _ => WriteBody::NotRaw,
    };
    let write = parse_recovery_write_request(
        header(RECOVERY_SAVED_AT_HEADER),
        header(RECOVERY_NAME_HEADER),
        body,
    )?;
    // As in `fs_write`: the body is borrowed, and moving it would copy up to 1 GiB.
    tokio::task::block_in_place(|| {
        window
            .state::<RecoveryStore>()
            .write(window.label(), &write)
    })?;
    Ok(())
}

#[tauri::command]
async fn recovery_clear(window: WebviewWindow) -> Result<(), ErrorDto> {
    with_recovery(window, |store, label| store.clear(label)).await
}

/// The store in `app_local_data_dir()/recovery/`: local, so 1 GiB files never travel with a
/// roaming profile.
fn recovery_store(app: &AppHandle) -> RecoveryStore {
    match app.path().app_local_data_dir() {
        Ok(dir) => RecoveryStore::new(dir.join("recovery")),
        Err(error) => {
            eprintln!("Blank Page: no folder for recovery copies: {error}");
            RecoveryStore::disabled()
        }
    }
}

/// An entry of the recent files list, as the page gets it. `location` is for display only.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RecentDto {
    id: String,
    name: String,
    location: String,
    opened_at: f64,
}

fn recent_dtos(entries: Vec<RecentEntry>) -> Vec<RecentDto> {
    entries
        .into_iter()
        .map(|entry| RecentDto {
            name: entry.name(),
            location: entry.location(),
            // At most 8.64e15, which an f64 holds exactly.
            opened_at: entry.opened_at as f64,
            id: entry.id,
        })
        .collect()
}

/// Runs `call` on the blocking pool against the recent files store and the grant table.
async fn with_recent<T: Send + 'static>(
    window: WebviewWindow,
    call: impl FnOnce(&RecentStore, &Grants) -> Result<T, FsError> + Send + 'static,
) -> Result<T, ErrorDto> {
    blocking(move || {
        Ok(call(
            &window.state::<RecentStore>(),
            &window.state::<Grants>(),
        )?)
    })
    .await
}

#[tauri::command]
async fn recent_list(window: WebviewWindow) -> Result<Vec<RecentDto>, ErrorDto> {
    with_recent(window, |store, _| store.list().map(recent_dtos)).await
}

#[tauri::command]
async fn recent_add(window: WebviewWindow, grant_id: u64) -> Result<Vec<RecentDto>, ErrorDto> {
    with_recent(window, move |store, grants| {
        store.add(grants, grant_id).map(recent_dtos)
    })
    .await
}

/// A new grant for a stored entry, as `fs_open_dialog` gives for a picked file.
#[tauri::command]
async fn recent_open(window: WebviewWindow, id: String) -> Result<HandleDto, ErrorDto> {
    with_recent(window, move |store, grants| {
        store.open(grants, &id).map(handle_dto)
    })
    .await
}

#[tauri::command]
async fn recent_remove(window: WebviewWindow, id: String) -> Result<Vec<RecentDto>, ErrorDto> {
    with_recent(window, move |store, _| store.remove(&id).map(recent_dtos)).await
}

#[tauri::command]
async fn recent_clear(window: WebviewWindow) -> Result<(), ErrorDto> {
    with_recent(window, |store, _| store.clear()).await
}

/// The store in `app_local_data_dir()/recent.txt`: paths are machine-specific, so they don't
/// travel with a roaming profile.
fn recent_store(app: &AppHandle) -> RecentStore {
    match app.path().app_local_data_dir() {
        Ok(dir) => RecentStore::new(dir.join("recent.txt")),
        Err(error) => {
            eprintln!("Blank Page: no folder for the recent files list: {error}");
            RecentStore::disabled()
        }
    }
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
            // A reloaded page claims the copy of the page it replaces (ADR 0021 9b.2).
            .on_page_load(|window, payload| {
                if payload.event() == PageLoadEvent::Started {
                    window
                        .state::<RecoveryStore>()
                        .forget_window(window.label());
                }
            })
            .build()?;
    }
    Ok(())
}

/// Builds and runs the Tauri application.
pub fn run() {
    tauri::Builder::default()
        // The default menu has its own Quit and no File commands: `menu` builds the bar (ADR 0018).
        .enable_macos_default_menu(false)
        .plugin(tauri_plugin_dialog::init())
        .manage(Grants::new())
        .manage(WindowGuard(Mutex::new(CloseGuard::new())))
        .manage(MenuState::default())
        .setup(|app| {
            // Before the window and the page exist, so that Quit works from the start.
            menu::install_small_bar(app.handle())?;
            app.manage(recovery_store(app.handle()));
            app.manage(recent_store(app.handle()));
            Ok(create_windows(app.handle())?)
        })
        .on_window_event(|window, event| {
            match event {
                WindowEvent::CloseRequested { api, .. } => on_close_requested(window, api),
                // Its recovery copy, if it still has one, is left for the next launch.
                WindowEvent::Destroyed => window
                    .state::<RecoveryStore>()
                    .forget_window(window.label()),
                _ => {}
            }
        })
        .on_menu_event(menu::on_menu_event)
        .invoke_handler(tauri::generate_handler![
            fs_open_dialog,
            fs_save_dialog,
            fs_read,
            fs_write,
            window_guard_close,
            window_close_handled,
            window_close,
            menu::menu_set,
            menu::menu_update,
            recovery_claim,
            recovery_claimed_read,
            recovery_settle,
            recovery_write,
            recovery_clear,
            recent_list,
            recent_add,
            recent_open,
            recent_remove,
            recent_clear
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
        assert_eq!(windows[0].label, "main"); // menu::on_menu_event and the capability name it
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
                "allow-fs-open-dialog",
                "allow-fs-save-dialog",
                "allow-fs-read",
                "allow-fs-write",
                "allow-window-guard-close",
                "allow-window-close-handled",
                "allow-window-close",
                "allow-menu-set",
                "allow-menu-update",
                "allow-recovery-claim",
                "allow-recovery-claimed-read",
                "allow-recovery-settle",
                "allow-recovery-write",
                "allow-recovery-clear",
                "allow-recent-list",
                "allow-recent-add",
                "allow-recent-open",
                "allow-recent-remove",
                "allow-recent-clear"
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
    fn settle_actions_and_claims_have_the_wire_form() {
        for (wire, action) in [
            ("adopt", SettleAction::Adopt),
            ("release", SettleAction::Release),
            ("remove", SettleAction::Remove),
        ] {
            let parsed: SettleArg = serde_json::from_value(serde_json::json!(wire)).unwrap();
            assert_eq!(SettleAction::from(parsed), action);
        }
        for wire in ["Adopt", "delete", ""] {
            assert!(serde_json::from_value::<SettleArg>(serde_json::json!(wire)).is_err());
        }
        let claim = ClaimDto {
            name: None,
            saved_at: 5.0,
            byte_length: 7,
        };
        assert_eq!(
            serde_json::to_string(&claim).unwrap(),
            r#"{"name":null,"savedAt":5.0,"byteLength":7}"#
        );
    }

    #[test]
    fn recent_entries_have_the_wire_form() {
        let root = std::env::temp_dir();
        let path = root.join("Landing.bp");
        let dtos = recent_dtos(vec![RecentEntry {
            id: "1a-2b-3".to_string(),
            opened_at: 1_766_400_000_000,
            extensions: vec!["bp".to_string()],
            path: path.clone(),
        }]);
        let json = serde_json::to_value(&dtos).unwrap();
        assert_eq!(
            json,
            serde_json::json!([{
                "id": "1a-2b-3",
                "name": "Landing.bp",
                "location": root.to_string_lossy(),
                "openedAt": 1_766_400_000_000.0
            }])
        );
        // The extensions and the full path stay in Rust.
        assert!(json[0].get("extensions").is_none());
        assert!(json[0].get("path").is_none());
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
