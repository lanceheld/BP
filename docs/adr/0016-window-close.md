# ADR 0016: Closing the desktop window, and its title (#151, slice 8e of #8)

- **Status:** Proposed
- **Date:** 2026-12-15
- **Issue:** #151; builds on [ADR 0013](0013-platform-fs-atomic-write.md) §3, [ADR 0014](0014-web-fs-document-session.md) and [ADR 0015](0015-document-ui-wiring.md) §7
- **Deciders:** System Architect persona; final approval by Lance on merge; needs Security review (new commands)

## Context

The desktop window closes without asking about unsaved changes. The window must ask, and must still close when the page can't answer. **Out of scope:** the menu bar (#11), autosave (#9), more than one window, macOS's dot in the close button (`setDocumentEdited`: Tauri doesn't expose it, so it needs Objective-C code).

Versions read: tauri 2.13.0, tauri-runtime-wry 2.13.0, tao 0.38.0, wry 0.58.2, muda 0.22.2, tauri-plugin-dialog 2.9.0. _(ran)_: on Linux, WebKitGTK under Xvfb, in a throwaway Tauri app or the real one with openbox. _(source)_: read, not run. _(unchecked)_: neither. **Nothing ran on macOS or Windows.**

## Decision

### 1. Rust holds the close

`WindowEvent::CloseRequested` is held in Rust, and the page answers through three app commands. Tauri's own `onCloseRequested` is rejected: once a page listens, Tauri always prevents the close, so a hung page leaves a window that can't be closed _(ran)_. It also needs `core:window:allow-destroy`, which takes any window's label; our command closes only the calling window.

| Command                | Argument                  | Effect                                                                                                                       |
| ---------------------- | ------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `window_guard_close`   | `onRequest: Channel<u64>` | From now on, hold closes and send a request id here. Replaces an earlier channel and forgets a waiting request (page reload) |
| `window_close_handled` | `id: u64`                 | The page has dealt with this request. Any other id is ignored                                                                |
| `window_close`         | none                      | `window.destroy()` on the calling window                                                                                     |

On `CloseRequested`:

1. **No channel yet:** let it close. The page hasn't started, so there is nothing to lose.
2. **A request is already waiting, or the native dialog is open:** prevent, do nothing more.
3. **Otherwise:** prevent, unminimize if minimized, focus the window, send a new id and start a **5 second** timer. Ignore a failed send; the timer covers it.

If the id is still waiting after 5 seconds, show a native dialog from Rust (`MessageDialogBuilder`, parent: the window, `YesNoCancelCustom`, answered through `show_with_result`). Only an exact match on the second button's label calls `destroy()`; a plain function (`closes_window`) maps the result, and anything else (the first or third button, a dismissal, an unexpected result) ends the request and keeps the window, so the next close tries again.

> **Blank Page isn’t responding** Blank Page is busy or isn’t responding. You can keep waiting, or close it now and lose any changes that haven’t been saved.
> `Keep waiting` · `Close without saving` · `Cancel`

Three buttons, with the destructive one second: the plugin reports a dismissed dialog as the third button on Linux and Windows with `YesNoCancelCustom`, and macOS reports each button separately _(source)_. So Return (the first button, `Keep waiting`) and Esc (the third) both keep the window. `show` would return true for the _first_ button, hence `show_with_result` and the comparison with the label. `Keep waiting` and `Cancel` are deliberately equivalent. A new page that registers while the dialog is open doesn't end it; only its answer does. This text lives in Rust, outside `strings.ts`, because the page may be dead (note for #54); so does `Quit Blank Page` (§5). A hung page, a killed web process and a page that never answers all reach this dialog _(ran)_. On macOS, wry reloads a crashed page _(source)_; the new page registers again, and the crash has already lost the edits (#9).

**A request outlives Cancel.** Ending the request in Rust doesn't tell the page. A page that recovers later still handles the queued request: a clean document closes the window, an edited one asks again. No edits are lost. Letting the page skip requests that Rust has ended is a possible follow-up.

### 2. `Platform` member

```ts
export interface PlatformWindow {
  /**
   * The user asked to close the window; it stays open until `close()`. Resolve once the request is answered: a dialog
   * is showing, or nothing is running any more. While unresolved, the platform offers to close without saving.
   * One listener at a time, and a new one replaces it. Returns a function that removes it. Web: never called.
   */
  onCloseRequested(listener: () => Promise<void>): () => void;
  /** Closes the window without asking. Web: does nothing. */
  close(): Promise<void>;
} // new member: Platform.window
```

- **Tauri** (`tauri/window.ts`): `createTauriWindow(invoke, createChannel)`, both injectable. The first `onCloseRequested` registers one channel and never unregisters it, so StrictMode's second effect only swaps the listener. For each id: call the listener, then send `window_close_handled`. With no listener, or if it rejects, send nothing. Log a failed registration with `console.error`; closes are then not held, so the capability test below matters.
- **Web:** both do nothing. `beforeunload` (ADR 0015 §6) stays the browser's protection.

### 3. Mod+W and closing the window are the same thing

`run('file.close')` calls `platform.window.close()` after `done`, and only then. On desktop, Mod+W therefore closes the window, as ADR 0014 planned. In the browser it leaves a blank document, as now. If `window.close()` rejects, `run` shows its internal error.

`DocumentRuntime` gets `closeRequested(): Promise<void>`: call `run('file.close')` without awaiting it, then resolve as soon as `dialogs.getState() !== null` or `session.getState().busy === null`; check at once, then on each change of either. `DocumentApp` passes it to `onCloseRequested` of its first `platform` in an effect, because the runtime ignores a later one (ADR 0015 §1).

| When the request arrives                | Result                                                                                                                                          |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Clean, idle                             | Closes at once                                                                                                                                  |
| Edited, idle                            | The unsaved-changes dialog. Cancel, a cancelled Save As or a failed save keeps the window                                                       |
| Any dialog open                         | Ignored, and counts as answered. No second dialog                                                                                               |
| Saving or opening, no dialog            | The window stays. The request is dropped, not queued: the user closes again afterwards                                                          |
| The same, still running after 5 seconds | The native dialog, so a save stuck on a dead network drive can't trap the user. Also appears when a file picker has been open that long _(ran)_ |

**Before `destroy()`,** `session.close()` has saved or discarded the changes and left a blank, clean document with `busy` null. Closing during a write is safe for the file on disk: the write is atomic (ADR 0013 §2).

### 4. What fires on each system

The rows marked "No" are tracked in #154.

| Action                                             | What happens                                                                                                        | Held?            |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------- |
| Linux close button, Alt+F4                         | The window manager sends `WM_DELETE_WINDOW`, which gives `CloseRequested` _(ran: openbox's close and Alt+F4)_       | Yes              |
| Windows close button, Alt+F4, system menu, taskbar | `WM_CLOSE` gives `CloseRequested` _(source)_; that all four send it is _(unchecked)_                                | Yes              |
| macOS red button, Window and File > Close (Cmd+W)  | `performClose:`, then `windowShouldClose:` gives `CloseRequested` _(source)_                                        | Yes              |
| macOS Cmd+Q, app menu > Quit                       | `terminate:`. tao has no `applicationShouldTerminate:`, so only `RunEvent::Exit` fires, too late to stop _(source)_ | **Only with §5** |
| macOS Dock > Quit, logout, restart, AppleScript    | Expected to call `terminate:` as well _(unchecked)_                                                                 | **No**           |
| Windows sign-out, shutdown                         | tao ignores `WM_QUERYENDSESSION` and exits the process on `WM_ENDSESSION` _(source)_                                | **No**           |
| Linux logout, SIGTERM                              | Depends on the session _(unchecked)_                                                                                | **No**           |

`RunEvent::ExitRequested` needs no handler: it fires after the last window is destroyed _(ran)_ or on `app.exit()`, which only §5 calls. Destroying the window ends the app, on macOS too _(source)_. **The "No" rows need a follow-up issue that blocks the first macOS and Windows builds for users.** They need native code (`applicationShouldTerminate:`; `WM_QUERYENDSESSION` with `ShutdownBlockReasonCreate`) that can't be tested here. Autosave (#9) is the lasting answer.

### 5. macOS menu

On macOS, keep Tauri's default menu but replace its Quit: take `Menu::default(app)`, remove the last item of the first submenu and append `MenuItem::with_id(app, "quit", "Quit Blank Page", true, Some("Cmd+Q"))`. This label is another Rust-side string for #54, like the dialog text in §1; Tauri's other default menu items are in English too. `on_menu_event` for `quit` calls `close()` (not `destroy()`) on the `main` window, which fires `CloseRequested`, or `app.exit(0)` if there is no window. Put only the `.menu(app_menu)` call behind `cfg(target_os = "macos")`, and let `app_menu` compile everywhere, so Linux type-checks it _(ran: compiles; the menu itself unchecked)_. #11 replaces this menu and must keep Quit this way.

_Status (slice 11c, [ADR 0018](0018-native-menu-bar.md) §6): `app_menu` and the `cfg` are gone. `menu.rs` builds the bar from the page's data and keeps this Quit (id `quit`, label and `CmdOrCtrl+Q` in Rust, `close()` on `main`). Nothing here has run on macOS yet._

**Cmd+W:** the default menu has Close Window on Cmd+W twice, in File and Window _(source)_. wry forwards the key to WebKit first _(source)_, and whether the page or the menu then gets it is _(unchecked)_. It doesn't matter: both lead to §3, and if both fired, the second request would be ignored. No change needed.

### 6. Native title

Rust copies the page's title: `on_document_title_changed(|window, title| …set_title(&title))`, skipping an empty title, which a reload or a crash produces _(ran)_. So there is no `Platform` member, no command and no permission: `DocumentApp` already sets `document.title`, with the marker and `displayName` (which removes control characters). Hebrew names and `•` reach the X11 title intact _(ran)_; macOS and Windows have the same hook _(source)_.

The hook exists only on the builder, so set `"create": false` on the window in `tauri.conf.json` and build it in `setup` with `WebviewWindowBuilder::from_config`. Label, size and capability stay the same _(ran)_.

### 7. `beforeunload` on desktop: keep it

- **`destroy()` ignores it:** no event on WebKitGTK _(ran)_; Microsoft documents the same for WebView2's `Close`; WKWebView _(unchecked)_. After `session.close()` the document is clean anyway.
- **Reload** (context menu, F5 in WebView2): WebKitGTK asks once the user has clicked in the page _(ran)_. Its box shows the word "true", taken from `returnValue`. WebView2 _(unchecked)_. wry has no handler for this question on macOS _(source)_, so a reload there may drop edits without asking _(unchecked)_; add it to the follow-up in §4.

### 8. Capabilities

`build.rs` lists the three commands. `default.json` becomes `core:default`, the four `allow-fs-*`, `allow-window-guard-close`, `allow-window-close-handled` and `allow-window-close`. **No `core:window:allow-*`**: `destroy` from the page is refused _(ran)_. A hijacked page could close its window or never answer; neither gives access to files. If it never answers, the user can still close the window through the native dialog. A page that answers every request at once, or registers again within 5 seconds, keeps the native dialog from appearing, and the window then can't be closed from inside the app (on macOS that includes Cmd+Q); the user has to end the process. That is a nuisance, not access to data, and is accepted.

## Files

`src-tauri`: new `src/close_guard.rs` (the state, no Tauri types: `CloseGuard<C: Clone>` with `guard`, `request`, `handled`, `overdue`, `dismissed`); `lib.rs` (the rest), `build.rs`, `tauri.conf.json`, `capabilities/default.json`. `packages/platform`: `window.ts`, `platform.ts`, `tauri/window.ts`, `web/window.ts`, exports. `packages/ui`: `runtime.ts`, `App.tsx`, `testing/fake-platform.ts`. Docs: `ARCHITECTURE.md`, the status lines of ADR 0013 and 0015, and `document-dialogs.md` (native dialog text, reviewed by UI/UX and Writer).

## Tests (#62)

**Vitest:**

- `tauri/window`: registers once across two listeners; each id calls the current listener; `handled` is sent only after it resolves, with the same id; nothing is sent without a listener or after a rejection; nothing but `close()` invokes `window_close`; a failed registration is logged. `web/window`: the listener is never called; `close()` resolves.
- `runtime`: `file.close` calls `window.close()` once after a clean close, Don't save and a successful Save; never after Cancel, a cancelled Save As, a failed save, a refusal or a rejection; never for the other commands. A rejected `window.close()` shows the internal error.
- `closeRequested`: resolves when the prompt opens; a second call with a prompt or an error dialog open adds no dialog and resolves; during a save it stays pending, then resolves without closing the window.
- `App` in StrictMode: one request gives one dialog; unmounting removes the listener.
- `apps/desktop`: the app registers the guard once through the real `Channel`. The Playwright smoke test of the desktop entry runs in a browser without Tauri, so it stubs `__TAURI_INTERNALS__` and checks the same call in the built bundle.
- **Rust** (`cargo test`; CI doesn't run it yet, so paste the result into the PR), `close_guard`: no channel closes; first request asks; a second while waiting doesn't; `handled` with the right id, an old id and after `overdue`; `overdue` is true only for the waiting id; after `dismissed` the next request gets a new id; `guard` again clears the waiting request. `default.json` has exactly the permissions of §8. The config has one window, `main`, with `create: false`.

**Native smoke (#145), Linux and Windows:** close an edited document: the dialog shows, Cancel keeps the window, Don't save ends the process; a clean one closes at once; the title follows an edit; a page stuck in a loop gets the native dialog.

**By hand, needs a person:** on macOS, Cmd+Q, Cmd+W, the red button and the menu, each with an edited document, also minimized. On Windows, Alt+F4, the system menu and the taskbar. On both, close while a file dialog is open.

## Consequences and risks

- **macOS is the weakest part:** §5 is the only protection for Cmd+Q, and nobody has run it. Don't ship a macOS build before the manual check.
- **The native dialog's default button is `Keep waiting`:** on Linux the first button has the focus, and on Windows and macOS it is expected to be the default _(unchecked)_. Return and Esc therefore keep the window. If Esc turns out to be reported as the second button on some system, move the destructive label to the third position. The dialog appears only after 5 seconds without an answer.
- **Quit paths that still don't ask** (§4) are tracked in #154 and must block the first macOS and Windows builds for users.
