# ADR 0014: Web file access and the document session (#8, slice 8c)

- **Status:** Proposed; [ADR 0021](0021-autosave-recovery.md) adds `restore` to the session
- **Date:** 2026-12-15
- **Issue:** #8 (slice 8c); builds on [ADR 0012](0012-bp-container-format.md) and [ADR 0013](0013-platform-fs-atomic-write.md); extends the editor API of [ADR 0003](0003-commands-undo-selection.md)
- **Deciders:** System Architect persona; final approval by Lance on merge

## Context

`io` has the `.bp` codec and `platform` has `PlatformFs` with a working Tauri adapter, but the web adapter is a stub and nothing connects the editor to files. Slice 8c adds the web adapter and a headless **document session**: New, Open, Save, Save As, Revert, Close, and the unsaved-changes decision. **Out of scope (8d):** dialogs, the app-bar name and edited marker, command and shortcut wiring, window close, `beforeunload`, E2E.

Browser behavior marked _(checked)_ was run in the preinstalled Chromium 158. Headless Chromium can't complete the real file pickers, so stream behavior was checked on origin-private (OPFS) handles, which have the same interface.

## Decision

### 1. Where things live

```
packages/commands/src/editor.ts          + savePoint(), markSaved(point?) (§2)
packages/platform/src/fs.ts              + MAX_FILE_BYTES = 1 GiB, exported from `.`
packages/platform/src/web/fs.ts          createWebFs(env = window): picks FSA or fallback per call
packages/platform/src/web/fsa.ts         pickers, permission, writable stream; local types for what lib.dom lacks
packages/platform/src/web/fallback.ts    <input type=file> and download
packages/platform/src/web/errors.ts, name.ts   DOMException mapping, suggested-name sanitizing
packages/ui/src/document/session.ts      createDocumentSession (no React, no DOM)
```

The session needs `commands`, `io` and `platform`, and `ui` is the only package allowed to import all three, so it lives in **`ui`**. A new package would add a boundary with a single consumer. It is plain TypeScript, tested in the Node environment. Lint rules don't change: the session sees only the `PlatformFs` interface.

TypeScript 5.9's `lib.dom` has `createWritable` but not the pickers or `queryPermission`/`requestPermission`. Declare those few members locally in `fsa.ts`; no new dependency.

### 2. `commands`: save points

**`markSaved()` after an `await` loses data.** It reads `history.undoTop` when it is called, so an edit made while the save was in flight becomes part of the "saved" state: the document looks clean, Close doesn't prompt, and the edit is gone. With a gesture open it is also wrong: it records the entry _below_ the gesture, so if the written document included the gesture and the user then cancels it, the editor is clean but differs from the file. The session can't fix this from outside, because entry ids are private. Additive API:

```ts
export interface SavePoint {
  /** The last committed document: excludes an open gesture's changes. Write exactly this. */
  readonly document: BpDocument;
} // opaque otherwise: the editor keeps the entry id in a WeakMap, replaced on reset

interface Editor {
  savePoint(): SavePoint; // no state change, no event
  markSaved(point?: SavePoint): void; // default: savePoint(), i.e. today's behavior
}
```

- `beginGesture` keeps a reference to the document at that moment; `savePoint()` returns it while a gesture is open, with `undoTop?.id ?? baseId`. Documents are frozen, so this copies nothing.
- `markSaved(point)` sets `savedId` to the point's id. Existing dirty logic then does the right thing for edits, undo, redo and eviction during the save.
- A point taken before a `reset()` is ignored (no event): its id belongs to another document's history.

### 3. Session interface

```ts
export type SessionOperation = 'new' | 'open' | 'save' | 'saveAs' | 'revert' | 'close';

export interface DocumentSessionState {
  readonly name: string; // handle?.name ?? 'Untitled'
  readonly handle: FileHandle | null; // null = never saved
  readonly edited: boolean; // editor.dirty, or a Save As failed since the last save or install (§4)
  readonly canRevert: boolean; // handle !== null && edited
  readonly busy: SessionOperation | null;
  readonly resources: ReadonlyMap<ResourceId, Uint8Array>; // bytes for document.resources
}

export type SessionResult =
  | { status: 'done' }
  | { status: 'cancelled' }
  | { status: 'refused'; reason: 'busy' | 'nothing_to_revert' }
  // `during`: a save inside Open's prompt is 'save'
  | { status: 'failed'; during: 'open' | 'save' | 'revert'; error: PlatformFsError | BpFormatError };

/** Implemented by 8d. Must resolve directly in the button's click handler (§5). */
export interface SessionPrompts {
  unsavedChanges(info: { name: string; before: 'new' | 'open' | 'close' }): Promise<'save' | 'discard' | 'cancel'>;
  confirmRevert(info: { name: string }): Promise<boolean>;
}

export interface DocumentSession {
  getState(): DocumentSessionState; // frozen; same object until something changes (useSyncExternalStore)
  subscribe(listener: () => void): () => void;
  newDocument(): Promise<SessionResult>;
  open(): Promise<SessionResult>;
  save(): Promise<SessionResult>; // untitled = Save As
  saveAs(): Promise<SessionResult>;
  revert(): Promise<SessionResult>;
  close(): Promise<SessionResult>;
  dispose(): void; // stops listening to the editor
}

export function createDocumentSession(deps: {
  editor: Editor; // its document is the initial untitled one
  fs: PlatformFs;
  prompts: SessionPrompts;
  codec?: { read: typeof readBp; write: typeof writeBp }; // default io's; #81 swaps in the worker
  createDocument?: () => BpDocument; // default model's createDocument
}): DocumentSession;
```

- Expected failures are results. Any other exception is a bug: the operation rejects with it, after `busy` is cleared (`finally`).
- **Prompts are DOM dialogs in `ui`, not a `platform.dialogs` member.** They look the same in both builds, Playwright can drive them, and no Tauri command is needed. This replaces `dialogs.confirm` in ADR 0013 and ARCHITECTURE.md. `window.confirm` stays banned (it doesn't work in the desktop webview).
- **New document:** `createDocument()` (one empty page, no artboards), `handle: null`, name `Untitled`, not edited, no resources. Subscribers hear about real changes only, not every command in a drag.

### 4. Operations and races

**One operation at a time.** `busy` is set synchronously, before any `await`. A call while busy returns `refused: 'busy'`; nothing is queued, because a queued picker would open long after the click. A second Cmd+S during a save is therefore refused, and edits made since the first stay marked as edited.

**Save** (`target` = handle, or `null` for Save As and untitled):

1. Synchronously: `point = editor.savePoint()` and the current `resources`, then call `fs.saveFile(target, () => codec.write(point.document, resources), …)` **with no `await` before it**, so the user activation is still valid. `suggestedName` is `handle?.name ?? 'Untitled.bp'`.
2. `null` gives `cancelled`. A `PlatformFsError` or `BpFormatError` gives `failed`. Both leave the handle and name as they were. Cancelling, or failing to write to an existing handle, also leaves the edited state as it was.
   - **A failed Save As makes the document count as edited** until a save succeeds or another document is installed, whatever made it fail. The picker may have emptied the document's own file (§5), so the editor may hold the only copy, and without this Close would drop it unasked. The session can't tell which file was picked, so failing to save to a _different_ file, or failing to show the picker, also costs one needless prompt.
3. On success: store the returned handle and end that state, then `editor.markSaved(point)`.

An open gesture isn't interrupted: its changes aren't in the file and the document stays edited. (Ending it here would turn the rest of a drag into one undo step per pointer move.) Text editing must commit before Save is invoked; 8d's wiring does that.

**Approval to replace the document** (`approve`, used by New, Open and Close):

```
editor.endGesture()
while state.edited:
  'cancel'  -> cancelled
  'discard' -> stop asking
  'save'    -> run Save; unless it is 'done', return its result and abort the whole operation
               editor.endGesture(), and loop: edits made during the save prompt again
return editor.getState().document   // the approved document
```

A cancelled Save As or a failed save therefore never discards anything.

- **New, Close:** approve, then install a new document in the same turn. `close()` leaves a blank untitled document, because the editor always has one; 8d destroys the window after `done`.
- **Open:** pick, approve, read, parse, install.
  - **The picker comes first**, so each picker follows its own click: after a Save As from the prompt, the activation for a second picker may be gone. Cancelling the picker also costs no prompt.
  - **Reading comes after approval.** If the user picks the file they are editing and chooses Save, reading earlier would load the old contents over the new ones.
  - **Edits while loading:** before installing, if `editor.getState().document` isn't the approved document, go back to approve and read again.
- **Revert:** `refused: 'nothing_to_revert'` unless `canRevert`; `endGesture()`, `confirmRevert`, read the **current handle**, parse, install with the same handle. The same check for edits while loading applies, going back to `confirmRevert`. It clears the undo history and can't be undone.
- **Install** is synchronous and the only place that changes the document: set handle and resources, then `editor.reset(document)`, then notify once. The order matters, because editor listeners run inside `reset()` and may read `resources`. Everything that can fail happens before it, so a failed Open or Revert leaves document, undo history, handle and edited state untouched. If `reset()` itself throws before replacing the document (a bug), the old handle and resources are put back, so the old document is never tied to the new file.

### 5. Web adapter

**Detection, per call:** both `showOpenFilePicker` and `showSaveFilePicker` are functions, otherwise the fallback. They are missing on insecure origins _(checked)_, where `crypto.subtle`, which `io` needs, is missing too: the web build requires HTTPS or localhost. If the API exists but refuses (for example in a cross-origin frame), that is an error, not a reason to fall back.

**Handles:** one `WeakMap<FileHandle, Internal>`, `Internal = { kind: 'fsa'; handle } | { kind: 'detached'; blob: Blob }`. An unknown handle is `not_granted`.

| Call               | File System Access                                                                             | Fallback                                                            |
| ------------------ | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `openFile`         | `showOpenFilePicker`, single file                                                              | hidden `<input type=file>`, new each time; `detached` with the File |
| `saveFile(null)`   | `showSaveFilePicker`, then `data()`, then write                                                | `data()`, then download; new `detached` handle; never `null`        |
| `saveFile(handle)` | `queryPermission`, then `requestPermission` if needed (`readwrite`), then `data()`, then write | `data()`, then download; **same handle, its blob replaced**         |
| `readFile`         | `getFile()`, size check, `arrayBuffer()`                                                       | size check, `blob.arrayBuffer()`                                    |

**Activation.** Without one, both pickers throw `SecurityError` _(checked)_; a save picker right after another picker used it up throws `NotAllowedError` _(checked)_. Both are `permission_denied`. Chromium's activation lasts 5 s _(checked)_. So the picker or `requestPermission` runs before `data()`, and prompts resolve in the click handler, not after a closing animation. A permission that isn't `granted` gives `permission_denied`, **not cancel**: the user asked to save and nothing was saved.

**Writing:** `data()`, then the size check, `createWritable()`, `write`, `close`. Bytes go to a temporary copy that replaces the file on `close()`; after `abort()` the original is intact _(checked)_. On any failure call `abort()`, ignore its own error, and rethrow the first one mapped. **Limit:** more than `MAX_FILE_BYTES` is `too_large`, before `arrayBuffer()` on read and before `createWritable()` or the download on save. `platform` can't import `io`, so a `ui` test asserts the constant equals `DEFAULT_LIMITS.maxFileBytes`.

**Save As over an existing file is weaker.** Chromium empties the chosen file as soon as it is picked (its own test `SaveFile_TruncatesExistingFile`), before BP writes anything. If `data()` or the write then fails, a zero-byte file is left. The user agreed to replace it and BP can't prevent it; BP doesn't delete it. The file may be the document's own, so the session treats the document as edited after any failed Save As (§4). Atomicity holds for Save to an existing handle, which is the case that matters.

**Errors.** `AbortError` **from a picker call** is cancel (`null`). From anything else it is `io`, since a blocked write must not look like a cancel. The rest map by `name` (not `instanceof`): `NotFoundError` → `not_found`; `NotAllowedError` and `SecurityError` → `permission_denied`; `QuotaExceededError` → `no_space`; `NoModificationAllowedError` (file locked) → `in_use`; anything else, including `TypeError` → `io`. `detail` is `name: message`. A rejection of the caller's `data` passes through unmapped.

**Suggested name:** drop control characters, line separators (U+2028, U+2029), `< > : " / \ | ? *` and invisible characters that can disguise a name: all default-ignorable characters (`\p{DI}`: bidi controls, zero-width characters, fillers, tags) and U+FFF9 to U+FFFB (extended in 8d, #149). Keep U+200C, U+200D, U+FE0E and U+FE0F, which Persian, Indic scripts and emoji need. Only the first and last 512 characters of a longer name are used, so trimming stays fast. Then trim whitespace, the braille blank (U+2800), which looks like a space, and trailing dots; append the first accepted extension if none matches; cap at 255 UTF-8 bytes **keeping the extension**; a name that is empty, blank, `.`, `..` or only an extension becomes `Untitled`; a Windows device name (`CON`, `aux.v2`) gets a leading `_`. A fallback download of an existing handle puts its name through the same rules, which leave an ordinary `.bp` name as it is. The picker's final name is used as is: a web page can't rename the picked file. **Picker types:** `{ description, accept: { 'application/octet-stream': ['.bp'] } }`, `id: 'bp-document'`. An invalid MIME type throws `TypeError` _(checked)_. Downloads use the same type, so no browser treats the file as a zip.

**Fallback details**

- **Open:** use `input.showPicker()`, not `click()`. Without activation `click()` does nothing and fires no event, so the promise (and `busy`) would hang forever; `showPicker()` throws `NotAllowedError` _(both checked)_. Cancel is the input's `cancel` event (Chrome 113, Firefox 91, Safari 16.4). `showPicker()` for files needs Chrome 99, Firefox 101, Safari 16. The fallback's minimum versions are therefore Chrome 113, Firefox 101 and Safari 16.4 (MDN browser-compat-data 8.1.13). Remove the input after either event.
- **What "saved" means:** the bytes were handed to the browser as a download. The page can't tell whether the user kept it. The session still marks the document saved; otherwise these users would be warned on every Close. A file opened through the input is never written in place: Save downloads a copy with the same name, which the browser may rename.
- **Opening the file being edited:** choosing Save in Open's prompt downloads a copy, and the picked file on disk is unchanged, so Open then loads the old contents. The edits are in the download. With File System Access it loads the new contents (§4).
- **Revert works:** the handle keeps the opened File, then the last downloaded Blob, so it returns to the last saved contents. If the opened file changed on disk since it was picked, reading fails with `NotReadableError` _(checked)_: `io`, document untouched.
- **Object URLs** are revoked 60 s after the click. Revoking at once works in Chromium _(checked)_ but isn't verified in Firefox or Safari.

## Tests (#62, Vitest)

**`commands`, `editor.test.ts`:** an edit after `savePoint()` stays dirty after `markSaved(point)`, and undoing it gives clean; undo during the save gives dirty, redo gives clean; a point taken in a gesture has the pre-gesture document, cancel gives clean, end gives dirty; the saved entry evicted gives dirty; a point from before `reset()` is ignored; `markSaved()` without arguments is unchanged.

**`platform`, `web/*.test.ts`** (fake `env` and handles; jsdom for the input and anchor):

- Detection: both pickers, one only, none. Foreign handle gives `not_granted`, and `data` isn't called. Order: picker, then `data`, then `createWritable`; the same with permission. Cancel never calls `data`. Denied permission gives `permission_denied` with no `data` call.
- `createWritable`, `write` and `close` each failing: mapped code, `abort()` called where a stream exists, original bytes intact; a failing `abort()` doesn't hide the first error. `data` rejecting passes through the same error and opens no stream. The error mapping; `AbortError` from a picker against one from `close()`; `too_large` on read (size only, no `arrayBuffer` call) and on save.
- Name table: separators, reserved and control characters, bidi, multi-byte truncation keeps `.bp`, `a.v2`, `LANDING.BP`, empty, `..`.
- Fallback: change, cancel, `showPicker` throwing; the input is removed each time. Download name, type and bytes; revocation (fake timers); a second save returns the same handle, and `readFile` gives the new bytes.

**`ui`, `document/session.test.ts`** (Node; real editor and codec; a scripted fs with promises the test resolves):

- Save, then Open, gives an equal document and resources. Save on untitled uses Save As; a second Save reuses the handle. `saveFile` is called synchronously within `save()`.
- An edit during a save stays edited, and the written bytes don't contain it. A gesture open during a save: the same, and the gesture still ends as one undo step.
- For each of New, Open and Close: clean gives no prompt; save, discard, cancel; save with Save As cancelled; save failing. In the last two and cancel, document, history, handle and edited state are unchanged.
- An edit made during the prompt's save prompts again; an edit made while Open is loading prompts again and is not lost.
- Open failing at pick, read and parse (including a file with a newer schema, #8) leaves everything unchanged. Opening the current file after choosing Save loads the new contents.
- A failed Save As that emptied the document's own file: New, Open and Close prompt; a successful save or an install clears it; a cancelled one doesn't set it.
- Revert: untitled and clean are refused; confirm, decline, read failure; undo history cleared.
- While busy, every operation is refused; `busy` is cleared after done, cancelled, failed and a thrown bug. State identity is stable; no notification for a second edit in a row; one notification per install, and an editor listener running inside `reset()` already sees the new `resources`. `MAX_FILE_BYTES === DEFAULT_LIMITS.maxFileBytes`.

## Deferred

- **8d:** both prompts and the error dialog; `App` creating the editor and session; commands, shortcuts and disabling them while `busy`; committing text edits before Save; name and edited marker; `beforeunload` when `edited` or `busy`; desktop close (prevent it, call `close()`, destroy on `done`); E2E with mocked pickers returning OPFS handles. Error text is chosen by `during` **and** code: `BP_ERROR_MESSAGES` is worded for opening, not saving. Log `code` and `detail`, never `cause` (#81).
- **#9:** recent files (opening a given handle, asking for read permission again), autosave, recovery. **Image import:** a way to add bytes to `resources`.
- **#81:** parsing in a worker with a timeout, through `codec`. Until then a large file blocks the UI thread while it is parsed or written.

## Consequences and risks

- **Picking before prompting** differs from apps that ask about unsaved changes first. UI/UX should confirm the order in 8d.
- **The real pickers, permission prompts and on-disk replacement aren't covered by automated tests**, here or in 8d's E2E. Try them by hand in Chrome before 8d merges; Firefox and Safari for the fallback.
- **Memory:** a detached handle keeps the last saved Blob, so fallback browsers hold one more copy of the file. **Two tabs saving one file:** the last one to finish wins. Nothing detects changes made outside BP.
