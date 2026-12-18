# ADR 0015: Connecting the document session to the UI (#8, slice 8d)

- **Status:** Proposed; §7 (desktop close) is settled by [ADR 0016](0016-window-close.md), which also adds `closeRequested` to `DocumentRuntime`; §3's matcher replaced by [ADR 0020](0020-keymap.md) §4
- **Date:** 2026-12-15
- **Issue:** #8 (slice 8d), #149 (S2, S6); builds on [ADR 0014](0014-web-fs-document-session.md) and [ADR 0003](0003-commands-undo-selection.md); adds one method to the `PlatformFs` of [ADR 0013](0013-platform-fs-atomic-write.md)
- **Deciders:** System Architect persona; final approval by Lance on merge

## Context

The document session exists, but nothing creates it. Slice 8d connects it to the canvas, dialogs, shortcuts, app bar and `beforeunload`, and adds the E2E tests. Look, wording and focus are in the UI spec, [document-dialogs.md](../ui/document-dialogs.md). **Out of scope:** menus (#11), the full keymap (#12), and desktop window close, proposed as slice 8e (§7).

_(checked)_ means run in headless Chromium 158, the only browser installed here, or in Node. _(unchecked)_ means not run.

## Decision

### 1. Ownership and data flow

New files in `packages/ui/src/document/`. Without React: `runtime.ts`, `dialogs.ts`, `file-shortcuts.ts`, `file-errors.ts`, `strings.ts`, `display-name.ts`, `window-title.ts`, `test-hooks.ts`. Components: `DocumentCanvas.tsx`, `DocumentDialogs.tsx`, `DownloadToast.tsx`, `WithName.tsx`.

```ts
export type FileCommandId = 'file.new' | 'file.open' | 'file.save' | 'file.saveAs' | 'file.revert' | 'file.close';
export interface DocumentRuntime {
  readonly editor: Editor; // createDocument(), coreCommands; validate 'commit' in dev and e2e builds, else 'off'
  readonly session: DocumentSession;
  readonly dialogs: DialogController;
  readonly status: {
    getState(): { id: number; downloaded: string } | null;
    subscribe(listener: () => void): () => void;
  }; // toast (§5)
  run(id: FileCommandId): Promise<void>; // never rejects (§3, §4)
}
export function createDocumentRuntime(platform: Platform): DocumentRuntime; // touches nothing global
```

- `App` provides the platform context and renders `DocumentApp`, which holds the runtime in `useState(() => createDocumentRuntime(platform))`; a later `platform` prop is ignored. **Nothing calls `dispose()`:** it is final, and StrictMode runs effect cleanups while the app lives on. StrictMode's spare runtime is garbage collected, because editor and session refer only to each other. `window` listeners are added and removed in effects.
- `DocumentApp` reads `useSyncExternalStore(session.subscribe, session.getState, session.getState)` and passes `documentName` and a new `edited` prop to `Workspace`. `App.test.tsx` renders on the server, which throws without the third argument _(checked)_. Marker, tab title and `beforeunload` use the session's `edited`, never the editor's `dirty` (#149).
- `DocumentCanvas` subscribes to the editor with the snapshot `editor.getState().document` and renders `CanvasView`, so a drag doesn't re-render the workspace (#55). `AppProps` drops `doc` and `pageId`.
- **Two changes in `CanvasView`.** (a) One effect sets both viewport and document, so every edit would reset the viewport: split it in two. Both depend on the active renderer, held in state, not on `status`: when a canvas is rebuilt after a lost WebGL context, React can batch `loading` and `ready`, `status` doesn't change, and the new canvas would stay empty _(checked)_. Each effect first checks that the renderer isn't disposed. (b) Attach the test hooks in an effect after those two, or the first blank document could replace a spec's fixture.
- **`__bpTest.loadDocument` is unchanged:** it draws on the renderer and bypasses the editor, since only the session may call `editor.reset()`. The next document change draws the editor's document again, so a spec uses either it or the hooks in §6.

### 2. Dialog controller

```ts
export type DialogRequest = { readonly id: number } & (
  | { kind: 'unsaved'; name: string; before: 'new' | 'open' | 'close' }
  | { kind: 'revert'; name: string }
  | { kind: 'error'; title: string; name?: string; message: string; workState: string }
);
export interface DialogController extends SessionPrompts {
  getState(): DialogRequest | null; // frozen, stable
  subscribe(listener: () => void): () => void;
  answer(id: number, answer: 'save' | 'discard' | 'cancel' | 'revert' | 'ok'): void; // an old id is ignored
  showError(error: { title: string; name?: string; message: string; workState: string }): void;
}
```

- `answer` clears the state, notifies and resolves the promise inside the click handler. The activation is still valid in the microtask where the session continues _(checked)_. A second request while one is open is a bug and throws.
- `DocumentDialogs` renders one native `<dialog key={request.id}>` and calls `showModal()` in a **layout** effect and `close()` in its cleanup. That cleanup runs while the dialog is still in the page, which `close()` needs to give the focus back; with a normal effect the focus doesn't return _(checked)_. If the element that had it is gone, the focus goes to `main`. The browser makes the page inert and draws `::backdrop`, so the UI spec's backdrop element and `inert` attribute aren't needed. Escape is the `cancel` event: `preventDefault()`, then answer. A `close` event can arrive after StrictMode has reopened the dialog _(checked)_, so it counts as cancel only if `dialog.open` is false.
- **Torn down with a prompt pending:** it stays pending in the controller, and a remounted component shows it again. Cancelling on unmount would cancel prompts under StrictMode. When the page itself goes, `beforeunload` has warned, because `busy` is set.

### 3. Commands and shortcuts

`packages/commands` has a registry, but its commands are synchronous, undoable changes to a document draft; file commands are neither. So `run` is a typed `Record<FileCommandId, …>` over session methods, with no second registry, labels or `isEnabled`. #11 and #12 use the same ids and the same `run`; #11 derives enabled states from the session state. `run` returns at once if a dialog is open, and otherwise calls the session **with no `await` before it**. `refused` and `cancelled` show nothing.

`matchFileShortcut(event, os): FileCommandId | null` reads a table that #12 replaces: New Mod+N, Open Mod+O, Save Mod+S, Save As Mod+Shift+S, Close Mod+W. Revert has none.

- **Mod** is Cmd on macOS and Ctrl elsewhere (`currentOs()`), without the other one and without Alt (AltGr reports Ctrl+Alt). The letter is `event.key` in lower case if it is `a` to `z`. Any other printable ASCII character matches nothing, so Dvorak's Ctrl+comma (on the W key) isn't Close, except `'` on `KeyW` (Hebrew) and `;` on `KeyS` (Lao, with Shift). Otherwise it is the letter in `event.code`, for Cyrillic, Greek, Arabic and other layouts. #12 must check the exceptions again for each letter it adds.
- One `keydown` listener on `window` in the **capture** phase, so no component can stop it. A match **always** calls `preventDefault()`, even when nothing runs (dialog open, `busy`, key repeat, IME composition), so the browser's own Save and Open never appear. It skips `run` for `event.repeat` and `event.isComposing`.
- **In an input** the shortcuts still work. No field holds uncommitted text yet; the first issue that adds one (#20, #23) commits it at the top of `run`.
- **Reserved keys:** in a normal tab, Chrome and Firefox keep Mod+N and Mod+W for themselves, and Safari probably does _(all unchecked)_. Headless Chromium delivers them _(checked)_, so a passing test proves nothing about real tabs. Until #11, **New and Close can't be reached in a browser tab, nor Revert anywhere.** Acceptable for this slice; the bindings serve desktop and installed web apps.

### 4. Errors

- `file-errors.ts` maps `during` and code to the texts of UI spec §5. Tables are typed by `PlatformFsErrorCode | BpFormatErrorCode`: `open` and `revert` must cover every code, and `save` has a generic text for the rest. All strings of this slice are in `strings.ts` (#54); `BP_ERROR_MESSAGES` is no longer shown to users.
- `run` picks the work-state line (UI spec §5.3) from the command id, the document's handle after the failure, `savesByDownload` and `platform.kind`. Only the browser's Save As can leave an empty file, also when a prompt saves an untitled document. A failed save doesn't change the handle, but a prompt can save twice, and the first save gives an untitled document its file. `SessionResult` and `SessionPrompts` stay as they are: the optional file names the UI spec asks for aren't worth an interface change, and it defines the text without them.
- **Log** `console.error('Blank Page: <during> failed.', { code, detail })`, never the error object: consoles print its `cause` (#81). `detail` is never shown.
- **A rejected operation is a bug.** `run` catches it, logs the command id and `error.stack` cut to 2,000 characters, and shows UI spec §4's text for an internal error, which claims nothing about the file. The session has already cleared `busy`.

### 5. File names and downloads

**S2:** `displayName(name)` in `display-name.ts` is applied only where a name is shown, inside `<bdi>` (the tab title has no markup). `state.name` and the handle keep the real name. It turns line breaks, tabs and the braille blank (U+2800), which looks like a space, into spaces, removes invisible and control characters, then follows UI spec §6. It isn't shared with the web adapter's `sanitizeName`: `ui` can't import adapters, and that function also drops characters that are legal in names on disk, such as `?`. Both remove the same invisible characters, and both treat U+2800 as a space; change them together. The pattern `/(?![\u200c\u200d\ufe0e\ufe0f])[\p{Cc}\p{DI}\ufff9-\ufffb]/gu` keeps joiners and emoji variation selectors _(checked)_; write it with escapes, as in #149 S4.

**S6:** the prompt's button must say "Download a copy" _before_ the save, when an untitled document has no handle, so a flag on the handle or the result comes too late. One new method on `PlatformFs`:

```ts
/** True when saving to `handle` (`null`: Save As) downloads a copy instead of writing the file. For wording only. */
savesByDownload(handle: FileHandle | null): boolean;
```

Tauri returns `false`; web returns `!hasPickers(env)` for `null`, otherwise whether the handle is `detached`. This changes a `platform` interface, so it needs Security review (#63) and an update to ARCHITECTURE.md. For the "Downloaded a copy" toast, the runtime gives the session a `PlatformFs` whose `saveFile` calls the real one synchronously and puts a finished download in `runtime.status`, which also covers saves made from a prompt. The toast's timer stops while a dialog is open and starts again in full when it closes, because the dialog covers the toast. The UI spec's busy indicator waits for #81: until then the slow parts (parsing, zipping) block the UI thread, so it would appear late or not at all.

### 6. `beforeunload` and test hooks

One `window` listener. If `edited || busy !== null` when it fires, call `preventDefault()` and set `returnValue = true`. `busy` counts for a clean document too, because an interrupted Save As may leave an empty file. Downloads don't trigger it _(checked)_.

`__bpTest.document`, e2e builds only: `DocumentApp` registers the runtime through a dynamic import, and the canvas hooks expose it with a getter. Creating `__bpTest` earlier would break specs that poll `__bpTest?.backendKind()`.

```ts
interface BpTestDocumentHooks {
  dispatch(type: string, args: unknown): void; // the real editor; throws if refused
  json(): string; // serialize(editor.getState().document)
  state(): { name: string; edited: boolean; canRevert: boolean; busy: string | null; hasHandle: boolean };
  run(id: FileCommandId): Promise<void>; // waits for prompts: don't await it in page.evaluate
}
```

### 7. Desktop close: slice 8e

It needs a Tauri close-requested handler, a capability, a `Platform` member and Security review. Until then Mod+W on desktop leaves a blank document, and the window's close button drops unsaved changes without asking, so **8e must land before any build reaches users**. 8e also sets the native title and checks whether macOS's default menu takes Cmd+W first _(unchecked)_.

## Tests (#62)

**Vitest** (jsdom has no `showModal()` _(checked)_: stub it). `dialogs`: every answer, old id, second request, unmount and remount with a prompt pending, StrictMode. `file-shortcuts`: OS, modifiers, Caps Lock, AltGr, layouts; `preventDefault` in every refused case; from an input. `runtime`: synchronous session call; failure, rejection, refusal and cancel; the log has no `cause`; download toast. `file-errors`: every code for each `during`. `display-name`. `savesByDownload` in both adapters. `App` in StrictMode: name, marker, `beforeunload` (clean, edited, busy, after a failed Save As). `CanvasView`: a new document keeps the viewport. `session` (#149): a failed Save As, then a failed Save, stays edited.

**Playwright,** `e2e/document.spec.ts`, web entry, with `?os=windows` and `Control` (once `?os=mac` and `Meta`); `ControlOrMeta` follows the test machine, not the page.

| Test                                                                                                          | Chromium | Firefox, WebKit |
| ------------------------------------------------------------------------------------------------------------- | -------- | --------------- |
| **Box 1:** edit, Mod+S, reload, Mod+O: identical `json()`. Mocked pickers return OPFS handles                 | yes      | skipped         |
| Box 1 through real `download` and `filechooser` events (an init script removes Chromium's pickers)            | yes      | yes             |
| **Box 2:** edit, `run('file.close')`: Cancel keeps the model, Don't save blanks it, Save writes it first      | yes      | yes (download)  |
| `page.close({ runBeforeUnload: true })` asks when edited, not when clean; a download while edited doesn't ask | yes      | yes             |
| Opening a file that isn't `.bp` shows the error and keeps the document                                        | yes      | yes (download)  |

- The mocks throw `SecurityError` unless `navigator.userActivation.isActive`, which catches an `await` before a picker. OPFS writes, permission queries and surviving a reload work in Chromium _(checked)_.
- **OPFS mocks run in Chromium only.** `createWritable` exists from Firefox 111 and Safari 26 (MDN data), but Playwright's builds are _unchecked_, and those browsers have no pickers, so the download test covers their real path. `showPicker()` raises `filechooser` in Chromium _(checked)_; if it doesn't elsewhere, an init script maps it to `click()`.

## Consequences and risks

- **By hand before merge (needs a person):** real pickers and the permission prompt in Chrome; in Firefox and Safari, the download path, Mod+O opening the file chooser, and no `beforeunload` dialog on download.
- **Performance (#55):** each document change costs one small React render plus a redraw. If a drag benchmark shows it, `DocumentCanvas` can call the renderer from `editor.subscribe` without API changes.
