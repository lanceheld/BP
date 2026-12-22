# ADR 0021: Recovery copies and the restore prompt (#9, slices 9a and 9b)

- **Status:** Proposed
- **Date:** 2026-12-22
- **Issue:** #9 (slice 9a; slice 9b, the desktop adapter, in its own section below); builds on [ADR 0012](0012-bp-container-format.md), [ADR 0014](0014-web-fs-document-session.md), [ADR 0015](0015-document-ui-wiring.md) and [ADR 0016](0016-window-close.md); look and wording in [recovery-prompt.md](../ui/recovery-prompt.md)
- **Deciders:** System Architect persona; final approval by Lance on merge; needs Security review (new `Platform` member, new dev dependency; 9b: five `recovery_*` commands and their capability entries)

## Context

A crash, a killed tab or a reload that drops unsaved changes loses everything since the last save. `beforeunload` (ADR 0015 §6) only warns, and several quit paths on desktop don't even warn (ADR 0016 §4, #154). #9 asks for a periodic snapshot and an offer to restore it at the next launch.

**Slice 9a** (one PR): a `PlatformRecovery` interface, its web adapter (IndexedDB), a no-op desktop adapter, a scheduler in `ui`, the restore prompt and the session change needed to install a restored document. **Out of scope:** the desktop adapter (9b, below), recent files and File > Open Recent (9c), re-attaching the original file handle (9c, it needs the same persisted handles), the Home screen (#13), moving the codec to a worker (#81).

_(ran)_: run in headless Chromium 158 through Playwright, here. _(read)_: read in source or docs, not run. _(unchecked)_: neither.

## Decision

### 1. Where things live

```
packages/platform/src/recovery.ts           PlatformRecovery, RecoveryCopy, ClaimedRecovery (interfaces only)
packages/platform/src/platform.ts           + Platform.recovery
packages/platform/src/web/recovery.ts       createWebRecovery(env = globalThis): IndexedDB + Web Locks
packages/platform/src/tauri/recovery.ts     createTauriRecovery(): no-op in 9a, the recovery_* commands since 9b
packages/ui/src/document/recovery.ts        createRecoveryScheduler (no React, no DOM apart from injected timers)
packages/ui/src/document/session.ts         + restore(), 'restore' operation, restored name (§5)
packages/ui/src/document/runtime.ts         + recovery: start-up check, prompt, scheduler (§6)
packages/ui/src/document/dialogs.ts         + kind 'recover', recover() → 'restore' | 'discard'
```

The scheduler needs the session, the codec and the platform, so it lives in `ui` beside the session, as ADR 0014 §1 reasoned. The browser parts (IndexedDB, Web Locks) stay in `packages/platform/src/web`.

### 2. Platform interface

```ts
/** One recovery copy: a whole `.bp` file plus what the prompt shows. Untrusted when read back. */
export interface RecoveryCopy {
  readonly bytes: Uint8Array; // `.bp` container bytes (writeBp)
  readonly name: string | null; // the document's file name when written ('Landing.bp'); null = never saved
  readonly savedAt: number; // Date.now() when written
}

/** A copy left by a window that is gone, reserved for this window until it decides. */
export interface ClaimedRecovery {
  readonly copy: RecoveryCopy;
  /** Restore: the claimed copy becomes this window's own copy, so the next write replaces it and clear() deletes it. */
  adopt(): void;
  /** Discard, or a damaged copy: delete it. */
  remove(): Promise<void>;
  /** Leave it for a later launch (made by a newer version). */
  release(): void;
}

export interface PlatformRecovery {
  /** The newest copy no running window owns, reserved for this window; null if none. Once per window, before write(). */
  claim(): Promise<ClaimedRecovery | null>;
  /** Writes this window's own copy, replacing the previous one. */
  write(copy: RecoveryCopy): Promise<void>;
  /** Deletes this window's own copy, if any. */
  clear(): Promise<void>;
}
// Platform gains: readonly recovery: PlatformRecovery;
```

The session state also gains `fileName: string | null` (§5): `name` without the `'Untitled'` fallback, which is what a copy records.

- **A top-level member, not `fs.autosave`** as ARCHITECTURE.md sketched: it has no handles, no dialogs and its own life cycle. ARCHITECTURE.md's sketch and its capability table are updated in this PR (the table said OPFS with an IndexedDB fallback; §3 explains why only IndexedDB).
- **Failures** reject with `PlatformFsError` (existing codes: `no_space` for quota, `too_large`, `io` for the rest, `unsupported` where IndexedDB or Web Locks are missing). Nothing here is ever a dialog (§7).
- **Desktop in 9a:** `createTauriRecovery()` returns `claim: async () => null` and `write`/`clear` that resolve doing nothing. Nothing on desktop changes behavior, and no Rust, command or capability is added.

### 3. Web adapter

**Storage: IndexedDB only.** Database `bp-recovery`, version 1, two object stores written in **one** transaction, so the metadata never points at missing bytes: `meta` (keyPath `id`: `{ id, name, savedAt, byteLength, v: 1 }`) and `bytes` (key `id`, value the `Uint8Array`). `claim()` lists `meta` without loading every copy's bytes. A `Uint8Array` survives the structured clone _(ran)_. OPFS is rejected: `createWritable` arrived only in Safari 26 and Firefox 111 (ADR 0015), a copy would need a separate metadata file, and nothing makes the two atomic.

**One copy per tab, owned through Web Locks.** IndexedDB is shared by every tab of the origin, so a single slot would let tab B offer, overwrite or delete tab A's live copy. Each page load picks `id = crypto.randomUUID()` and holds the lock `bp-recovery/<id>` for its whole life (`navigator.locks.request(name, () => never-settling promise)`). The browser releases it when the page goes, including a crash or reload. So a copy is **orphaned** exactly when no lock with its name is held.

`claim()`: take this page's own lock; read `meta`; drop entries whose lock `navigator.locks.query()` reports as held; for the rest, newest `savedAt` first, `request(name, { ifAvailable: true })`. The first one granted is claimed (two tabs opening at once can't both claim it). Then validate the record, reading its bytes only after the `meta` entry has passed (so an oversized value behind a bad length is never loaded): `v === 1`, `bytes` a `Uint8Array` with `length === byteLength ≤ MAX_FILE_BYTES`, `name` null or a string of at most 255 UTF-16 units, `savedAt` a finite number. A record that fails is deleted and the next candidate tried. `adopt()` makes the claimed id this page's id (its own fresh lock is released); `release()` releases the claimed lock and leaves the copy.

_(ran)_ in Chromium: a lock held by a page is free again on the page after `reload()` (5 of 5 tries, no wait needed), and a second tab of the same context is refused with `ifAvailable`. Firefox and WebKit: _(unchecked)_; Web Locks exist from Chrome 69, Firefox 96 and Safari 15.4 _(read: MDN)_, below the fallback minimums of ADR 0014 §5.

**Limits:** `write` refuses `bytes.length > MAX_FILE_BYTES` with `too_large` before opening a transaction; the codec already refuses anything over `DEFAULT_LIMITS` (§4). `navigator.storage.persist()` is **not** called: Firefox shows a permission prompt for it. Best-effort storage can be evicted under disk pressure; a copy is a safety net, not a save.

**Injectable `env`** (`indexedDB`, `locks`, `randomUUID`) as with `createWebFs(env)`, so tests use `fake-indexeddb` and a fake lock manager.

### 4. Snapshot format

**The copy is the `.bp` file itself**, made by the session's codec (`codec.write(point.document, resources)`), not JSON:

- **One validated load path (security).** Restoring runs the same `codec.read` as File > Open: the size, entry, ratio and hash checks of ADR 0012 and `deserialize`'s schema validation. Bytes from IndexedDB are as untrusted as a file from disk: another page on the origin, an extension or a tampered profile can write them.
- Resources come along, de-duplicated and verified, and migrations (`migratedFrom`) work for copies made by an older version.
- **Cost:** `writeBp` zips and hashes every resource on the UI thread until #81 (ADR 0012 §4: about 1 s per GB of resources). §6 keeps writes off gestures and in idle time; the PR measures it (§Risks).

**What is snapshotted:** `editor.savePoint().document` (the last committed document; an open gesture is excluded, ADR 0014 §2) and `session.getState().resources`. The `name` is `handle?.name ?? restoredName ?? null` (§5).

### 5. Session: `restore()`

```ts
export type SessionOperation = 'new' | 'open' | 'save' | 'saveAs' | 'revert' | 'close' | 'restore';
interface DocumentSession {
  /** Installs a recovered document: no handle, `name` kept, edited until saved. Goes through the unsaved-changes approval. */
  restore(file: ReadBpResult, name: string | null): Promise<SessionResult>;
}
```

- `run('restore', …)`: `approve('open')` (the workspace is inert during the check, §6, so this normally doesn't prompt; it is the backstop that never drops edits), then `install(file.document, null, file.resources)` and set `restoredName = name`.
- **Restored as "no handle, name kept".** `state.fileName = handle?.name ?? restoredName ?? null` and `state.name = state.fileName ?? 'Untitled'`; `canRevert` is false (no handle); Save is Save As with `suggestedName = restoredName ?? 'Untitled.bp'`. This is the "if not" branch of recovery-prompt.md §4, which 9a always takes.
- **A `restored` flag counts as edited**, like `saveAsFailed`: the editor is clean after `reset()`, but the work exists nowhere else. It and `restoredName` are cleared by a successful save and by any other install (New, Open, Close, Revert).
- **Why not re-attach the original handle:** handles are opaque objects tied to an adapter's `WeakMap` (ADR 0013 §1); persisting one needs a new adapter API, works only for File System Access handles in Chromium (not fallback downloads, not Tauri grant ids, which die with the process), and writing to it needs a new permission prompt with a user activation. Saving silently over a file that may have changed since the crash is also the wrong default. 9c persists handles for Open Recent and can then offer it here.

### 6. Runtime: start-up check and scheduler

**Start-up** (`runtime.recovery.start()`, idempotent, called from a `DocumentApp` effect): `createDocumentRuntime` itself touches no storage, because StrictMode builds a spare runtime that would claim a copy and hold its lock for the page's life.

```
phase = 'checking'                 // DocumentApp renders the workspace `inert` (recovery-prompt.md §1: no edits)
claimed = await recovery.claim()   // rejects: log code + detail, phase = 'ready', scheduler starts, nothing shown
                                   // not settled in 3 s: log code 'timeout', likewise; a later claim is release()d
if claimed:
  file = await codec.read(claimed.copy.bytes)
    newer_version     -> claimed.release(); show nothing
    other BpFormatError -> await claimed.remove(); showMessage(RECOVERY.unreadable)
    anything else     -> claimed.release(); show nothing (our bug, not damage: never delete the only copy)
  else answer = await dialogs.recover({ name: claimed.copy.name, savedAt: claimed.copy.savedAt })
    'restore' -> claimed.adopt(); session.restore(file, claimed.copy.name); view.reset()
                 (restore not 'done' -> the copy stays adopted; the scheduler keeps it while edited)
    'discard' -> await claimed.remove()
phase = 'ready'; scheduler.start()
```

- **Decode before prompting,** so a damaged copy never gets a Restore button that then fails (recovery-prompt.md §5).
- **The scheduler starts only after the decision.** Before that, the blank document's first snapshot or a `clear()` could replace or delete the copy being offered.
- **Esc and an `onDismiss` restore** (recovery-prompt.md §3): the controller maps every answer but `'discard'` to `'restore'`.
- **Check timeout** (`RECOVERY_CHECK_TIMEOUT_MS = 3000`): an IndexedDB `open` or a lock request may never settle, which would leave the workspace inert for good. After the timeout the app is ready and the scheduler starts, with no prompt. A claim that resolves later is released at once, so the copy is offered at the next launch.
- **While the check runs and while its prompt shows,** shortcuts, commands and in-app menus are disabled, and the workspace is `inert`. During the check the macOS menu bar is not greyed out, so that it doesn't flicker at every launch; its commands are refused. The prompt disables it like any other dialog.
- **Close while checking or prompting** (ADR 0016 §3): `closeRequested()` calls `platform.window.close()` at once when the open dialog is `'recover'`, or during the check before any dialog. No copy has been adopted, so it is offered again next launch. Web: the document is clean, so `beforeunload` doesn't ask and the lock is released with the page.

**Scheduler** (`createRecoveryScheduler({ editor, session, recovery, codec, now?, clock?, onFailure? })`, uses global `setTimeout`, so `vi.useFakeTimers()` drives it). `onFailure` is called for the first failed write only; the runtime shows the toast there. `clock` (default `performance.now`) times each encode:

| Constant                   | Value  | Meaning                                                                              |
| -------------------------- | ------ | ------------------------------------------------------------------------------------ |
| `RECOVERY_DEBOUNCE_MS`     | 2,000  | quiet time after the last document change                                            |
| `RECOVERY_MAX_WAIT_MS`     | 10,000 | longest delay after the first unsnapshotted change, so continuous editing is saved   |
| `RECOVERY_RETRY_MS`        | 10,000 | after a failed write, wait this long before trying again (no retry per edit)         |
| `RECOVERY_IDLE_TIMEOUT_MS` | 1,000  | `requestIdleCallback` timeout once a write is due (plain timeout where it's missing) |

**Cost rule.** Each snapshot encodes on the UI thread (until #81), so the scheduler times every `codec.write` and keeps the last cost. At `RECOVERY_HEAVY_MS = 50` or less, and before the first write, the constants above apply. Over it:

| Wait                | Value                          | At 400 ms |
| ------------------- | ------------------------------ | --------- |
| debounce            | `clamp(20 × cost, 2, 30)` s    | 8 s       |
| max wait            | `clamp(100 × cost, 10, 120)` s | 40 s      |
| retry after failure | at least the max wait          | 40 s      |

Continuous editing then spends about 1% of the main thread on copies, and the long task falls after a pause. `flush()` ignores the waits.

- **Write only when edited and changed:** on each editor or session change, if `session.edited` and the save-point document or `name` differs from the last written, arm the debounce/max-wait timers. When due: if a gesture is open, wait for it to end (a drag is never interrupted by a zip; the max wait doesn't override this); then in idle time `savePoint()`, `codec.write`, `recovery.write`. Documents are frozen, so "differs" is an identity check.
- **One write at a time.** Changes during a write re-arm the timers after it settles.
- **Clear when not edited:** when `session.edited` turns false (a save succeeded, Don't save, New, Open, Close, Revert), cancel the timers and `recovery.clear()`, after any write in flight settles, so a slow write can't resurrect a cleared copy. Edits made during a save keep `edited` true, so the copy stays.
- **Flush, best effort:** on `visibilitychange` to hidden, on `pagehide`, and from the existing `beforeunload` listener when it warns, call `scheduler.flush()` without awaiting it. While the browser's box is showing the write usually completes _(unchecked)_; nothing depends on it.
- **`beforeunload` stays exactly as ADR 0015 §6.** A copy can be 10 s old or more, so it doesn't make leaving safe. The desktop close guard is unchanged.
- **Test hook** (e2e builds): `__bpTest.document.recovery(): { phase: 'checking' | 'ready'; writes: number; lastError: string | null }`, so a spec waits for a write instead of sleeping.

### 7. Errors never block editing

- A failed `codec.write` (`too_large`) or `recovery.write` (`no_space`, `io`, `unsupported`): `console.warn('Blank Page: recovery copy failed.', { code, detail })` once per code, `lastError` set, retry after `RECOVERY_RETRY_MS`, or longer for a large document (§6). On the **first** failure of a page's life, one toast through `runtime.showMessage`: `RECOVERY.writeFailed` (wording in [recovery-prompt.md](../ui/recovery-prompt.md) section 7). Never a dialog; nothing awaits the scheduler.
- A failed `clear()`: warn and forget; the stale copy is harmless (a later launch offers it, the user discards it).
- Never log document content or an error's `cause` (#81).

### 8. Multiple tabs

One copy per tab (§3). A new tab claims only copies whose tab is gone, newest first, one per launch; the others wait for later launches (recovery-prompt.md §1). Two tabs editing at once each keep their own copy. A tab that adopts a copy owns it from then on. There is no cap on orphaned copies in 9a: they exist only after crashes or dropped reloads, each is removed when offered and discarded, and a newer-version copy stays until that version opens it.

## 9b: desktop adapter (one PR, needed before #154's builds ship)

**Decision: (b), plain `.bp` files in the app's local data folder, written by Rust.** (a), `createWebRecovery` in the webview, is rejected:

- **#9 asks for an app-data recovery folder,** and a copy that is a plain `.bp` file can be opened with File > Open, or handed to support, even when the app itself won't start.
- **Webview storage is the weak part.** Persistence and eviction of IndexedDB in WKWebView, WebView2 and WebKitGTK are _(unchecked)_; the origin differs per OS and between dev and release (`tauri://localhost`, `http://tauri.localhost`, `http://127.0.0.1:1420`), and changing it (Tauri's `useHttpsScheme`, an identifier change) orphans every copy without a trace. Quotas for 1 GiB values are unknown.
- **Web Locks follow the web content process, not the app.** Whether two app processes share a lock manager (WebKitGTK runs one network process per app process) is _(unchecked)_, and none of it can be tested: E2E runs against the web build, and tauri-driver is #145.
- **(b) is testable now:** the store is std-only Rust in `bp-fs`, run by `cargo test` in CI. Its cost is five commands and a Security review, with no new crate and no path from the page.

The interface of §2 doesn't change, and nothing in `ui` changes.

### 9b.1 Layout

The folder is `app_local_data_dir()/recovery/`, not `app_data_dir()`: on Windows that is `%APPDATA%` (Roaming), where 1 GiB files would travel with a roaming profile. macOS: `~/Library/Application Support/com.rarifiederr.blankpage/recovery`; Linux: `~/.local/share/com.rarifiederr.blankpage/recovery`; Windows: `%LOCALAPPDATA%\com.rarifiederr.blankpage\recovery`. Created on first use (`create_dir_all`, mode `0o700` on Unix). One copy is three files, named by an id Rust makes (`<pid hex>-<nanos hex>-<counter hex>`, unique, never shown to the page):

| File        | Content                                                                                        |
| ----------- | ---------------------------------------------------------------------------------------------- |
| `<id>.lock` | empty; held with an exclusive OS lock (`File::try_lock`) for as long as a window owns the copy |
| `<id>.bp`   | the `.bp` bytes, written with `bp_fs::write_atomic` (temp file, fsync, rename; ADR 0013 §2)    |
| `<id>.meta` | UTF-8, at most 4 KiB: `bp-recovery 1`, `savedAt` in decimal ms, the name (empty line = null)   |

- **The `.bp` file is the copy; `.meta` is a hint.** `.meta` is written after `.bp`, each atomically. A missing, oversized or malformed `.meta`, or one older than its `.bp` (a crash between the two writes), gives `name: null` and `savedAt` = the `.bp` file's mtime; it never makes a copy count as damaged. The name changes only on Save and Save As, which clear the copy anyway.
- **Only regular files named `^[0-9a-f-]{1,64}\.(bp|meta|lock)$` are touched** (checked with `symlink_metadata`, never followed). Anything else in the folder is ignored. Temp files of `write_atomic` (`.~bp-*.tmp`) older than one hour are deleted by `claim`; a crash mid-write is the only way to leave one.

### 9b.2 Ownership, claims and windows

- **Owned = its `.lock` is locked.** The OS releases the lock when the process ends, crash and kill included, so a copy is **orphaned** exactly when `try_lock` on its `.lock` succeeds. `std::fs::File::try_lock` (flock on macOS and Linux, `LockFileEx` on Windows) locks per open file, so it excludes a second handle in the same process as well as another process: two app instances, which Windows and Linux allow, are safe without a single-instance plugin. `bp-fs` and the app crate move to `rust-version = "1.89"` for it (CI already builds with stable).
- **State per window,** keyed by window label, in a managed `RecoveryStore`: `own: Option<Slot>` and `claimed: Option<Slot>`, where a `Slot` is an id plus its open, locked `.lock` file. The global map lock is held only to look up the window's entry; the window's own lock is held during its I/O, so a 1 GiB write in one window never blocks another. (The app has one window today, ADR 0016; keying by label costs nothing and is ready for more.)
- **`claim`**: release any earlier unsettled claim of this window; list `*.bp`; skip this process's own slots; newest `savedAt` first, `try_lock` the `.lock` (creating it if missing); the first one locked is the claim. An entry over `MAX_FILE_BYTES` is deleted and skipped; a `.lock` or `.meta` without a `.bp` is deleted once locked. Two windows or processes claiming at once can't both get one copy; the ids this process holds are also kept in a set, so that a file system whose locks are per process (some network mounts) can't hand a window's live copy to it. A tidy-up deletion that fails here (an over-limit copy, a stray `.lock` or `.meta`) is logged and skipped, so one undeletable file never hides the other copies. Only metadata is read here; the bytes come with `recovery_claimed_read`.
- **`adopt`**: the claimed slot becomes `own`; the previous own slot, if any, is released (its files stay, as on the web; none is written before the decision, §6). **`release`**: unlock and drop the claimed slot, files kept. **`remove`**: delete `.bp` and `.meta`, then close the `.lock` handle and delete it (Windows can't delete an open file).
- **`write`**: create `own` on first use (a new id, `.lock` created with `create_new` and locked), then write `.bp` and `.meta`. Another process tidying the folder may lock and delete the new `.lock` before its creator locks it (it has no `.bp` yet), so after locking, `write` checks the file is still there and otherwise takes another id. An `own` whose `.lock` has vanished (someone emptied the folder) is replaced the same way. A `.bp` or `.meta` path that is a link or a folder fails the write with `io`: `write_atomic` would follow a link. **`clear`**: delete own `.bp` and `.meta`; the slot and its lock stay for the next write.
- **Reloads and closed windows.** A reloaded page must be able to claim the copy of the page it replaces, as on the web. `create_windows` adds `on_page_load` (`PageLoadEvent::Started`), and `on_window_event` handles `WindowEvent::Destroyed`; both call `RecoveryStore::forget_window(label)`, which drops the window's slots, releasing their locks and keeping their files. A window that closes after Don't save has already cleared its copy (§6); one destroyed without asking (#154) leaves it for the next launch, which is the point. `forget_window` never waits for a write in flight (it runs on the main thread): that write's locks are released when it ends, so a page reloaded during it sees the copy only at a later claim.

### 9b.3 Commands and capability

All five act on the **calling window's** state (`WebviewWindow` argument, like `window_close`). The page never names a path or an id.

```rust
#[tauri::command] async fn recovery_claim(window: WebviewWindow) -> Result<Option<ClaimDto>, ErrorDto>;
// ClaimDto { name: Option<String>, saved_at: f64, byte_length: u64 }  (serde camelCase)
#[tauri::command] async fn recovery_claimed_read(window: WebviewWindow) -> Result<Response, ErrorDto>; // raw bytes
#[tauri::command] async fn recovery_settle(window: WebviewWindow, action: SettleAction) -> Result<(), ErrorDto>;
// SettleAction: "adopt" | "release" | "remove"  (serde lowercase enum; anything else fails to deserialize)
#[tauri::command] async fn recovery_write(window: WebviewWindow, request: Request<'_>) -> Result<(), ErrorDto>;
// raw body = `.bp` bytes; headers `bp-recovery-saved-at`, optional `bp-recovery-name`; block_in_place as fs_write
#[tauri::command] async fn recovery_clear(window: WebviewWindow) -> Result<(), ErrorDto>;
```

- The logic is in `bp-fs` (`RecoveryStore` in `src/recovery.rs`, header parsing `parse_recovery_write_request` in `src/ipc.rs`); `lib.rs` keeps thin wrappers over `blocking(...)`, as ADR 0013 asks. `RecoveryStore::new(dir)` is managed in `setup`; if `app_local_data_dir()` fails, the store is created disabled and every command returns `io`.
- **Capability:** `build.rs` lists the five commands; `capabilities/default.json` adds `allow-recovery-claim`, `allow-recovery-claimed-read`, `allow-recovery-settle`, `allow-recovery-write` and `allow-recovery-clear`, and its description gains one sentence (recovery copies only in the app's own folder, through `recovery_*`, ADR 0021). The generated `permissions/autogenerated/recovery_*.toml` are committed. Still no `fs:*`, `dialog:*` or `core:default`. The test `the_page_gets_exactly_these_permissions` lists them.
- **What the page can do with them:** keep at most one 1 GiB file per window in a folder it can't name, read back only a copy it holds the claim on, and delete only its own or its claimed copy. Security review is required.

**Write request** (`parse_recovery_write_request(saved_at, name, body)`, tested without a webview): `bp-recovery-saved-at` is 1 to 16 ASCII digits, at most 8.64e15; `bp-recovery-name`, when present, is `encodeURIComponent` of the name (header values must be Latin-1), at most 3,060 bytes, decoding to valid UTF-8 of 1 to 255 UTF-16 units with no control or bidi control character (U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069). A bad header is `io` with detail `malformed recovery header`; a non-raw body is `io` with `RAW_IPC_UNAVAILABLE`; the store's `write` (not this parser) refuses more than `MAX_FILE_BYTES` with `too_large`, before anything touches the disk.

### 9b.4 Errors

`FsError` codes pass through unchanged as `{ code, message, detail? }` and are rebuilt by the existing `toError` of `tauri/fs.ts` (exported for this): `ENOSPC` gives `no_space`, over the limit `too_large`, the rest `io` (or `permission_denied` and `in_use` where the OS says so; the scheduler doesn't branch on codes, §7). `recovery_claimed_read` and `recovery_settle` without an unsettled claim give `not_found`. A file system without file locks (`ErrorKind::Unsupported`) gives `io`: recovery then fails as it does on the web without IndexedDB, with a warning and one toast, never a dialog.

### 9b.5 TypeScript adapter

`createTauriRecovery(invoke = coreInvoke)` in `packages/platform/src/tauri/recovery.ts`, given `invoke` by `createTauriPlatform`:

- **Every call goes through one promise queue,** so a fire-and-forget `adopt()` or `release()` (they return `void` in §2) reaches Rust before the next `write`. Their failures are logged (`console.warn('Blank Page: recovery copy failed.', { code, detail })`), never thrown.
- `claim()`: `recovery_claim`; null gives null; otherwise check the DTO (`savedAt` a valid date, `byteLength ≤ MAX_FILE_BYTES`, `name` null or a string), then `recovery_claimed_read`, bytes through `toBytes`. A DTO that fails, or bytes whose length isn't `byteLength`, are settled with `remove` and `claim()` resolves null (one offer per launch, §8; the next launch tries the next copy). If the read itself fails, the claim is settled with `release`, keeping the copy, and `claim()` rejects, as on the web.
- `write`: `checkSize`, then `invoke('recovery_write', bytes, { headers })`, with the name cleaned first (9b.6).

### 9b.6 Recovered names (#190, Security 3)

The name is never part of a path in 9b (files are named by id), but it reaches two places that matter: the restore prompt, where a bidi override can disguise it, and the Save dialog's suggested name. So:

- **`cleanRecoveredName(name: string | null): string | null`** in new `packages/platform/src/recovery-name.ts`: `sanitizeName(name, BP_ACCEPT)` (ADR 0014 §5: drops separators, control, bidi and other default-ignorable characters, lone surrogates (`encodeURIComponent` refuses them) and characters file systems reserve, trims leading spaces and trailing dots and spaces so `..` is blank, prefixes Windows device names, caps at 255 bytes, keeps or adds `.bp`), returning null instead of `Untitled.bp` when nothing visible is left. `sanitizeName` moves from `web/name.ts` to `src/name.ts` (it uses no browser API) so both adapters share it.
- **Applied in both adapters, on the way in and out:** every `ClaimedRecovery.copy.name` from `createWebRecovery` and `createTauriRecovery` is cleaned, and so is the name each `write` stores. `ui` changes nothing; the runtime receives clean names from the platform.
- **Rust, defence in depth:** `recovery_write` refuses control and bidi characters (9b.3), and `bp_fs::sanitize_file_name` (the Save dialog's prefill) also drops the bidi controls listed in 9b.3 and treats a name of only dots and spaces as blank.

### 9b.7 #190: what this PR does

- **Done here:** Security 3 (9b.6).
- **Wait for a "9a follow-ups" PR** (web and `ui`, unrelated to the desktop store): Security 4 (orphaned `bytes` entries in IndexedDB), the menu bar unit test during the check and prompt, the 3 s timeout in recovery-prompt.md and a time limit on recovery writes, and IndexedDB `onblocked`/`onversionchange` before schema version 2. The write time limit covers desktop too without any adapter change: it belongs in the scheduler.

### 9b.8 Files

- `apps/desktop/src-tauri/crates/bp-fs`: new `src/recovery.rs` (+ unit tests) and `tests/recovery.rs`; `src/ipc.rs` (`parse_recovery_write_request`, header names), `src/service.rs` (`sanitize_file_name`), `src/lib.rs` (exports), `Cargo.toml` (`rust-version = "1.89"`).
- `apps/desktop/src-tauri`: `src/lib.rs` (five commands, `manage`, `on_page_load`, `Destroyed`), `build.rs`, `capabilities/default.json`, `permissions/autogenerated/recovery_*.toml` (generated), `Cargo.toml` (`rust-version`, and `default-members` with `bp-fs`: without it, `cargo test` and `cargo clippy` in this folder, as CI runs them, skip `bp-fs`'s own tests).
- `packages/platform`: `src/tauri/recovery.ts` (+ test), `src/tauri/index.ts`, `src/tauri/fs.ts` (export `toError`, `toBytes`); `src/fs.ts` (`checkSize`, moved from `src/web/errors.ts` so both adapters share it); new `src/name.ts` (moved from `src/web/name.ts`, with its test), new `src/recovery-name.ts` (+ test); `src/web/recovery.ts`, `src/web/fs.ts` (imports, cleaned names) and `src/web/recovery.test.ts`.
- Docs: `docs/ARCHITECTURE.md` (platform sketch comment, capability table) is updated with this decision, and `docs/ui/recovery-prompt.md` (desktop behaves like the web).

### 9b.9 Tests

**Rust (`cargo test -p bp-fs`, `tempfile`; a second `RecoveryStore` on the same folder stands in for another process, since locks are per open file):** write then claim from another store gives the bytes, name and `savedAt`; a window's own copy is never claimed by its own store; a copy whose owning store is alive is skipped, and is claimable once that store is dropped; of two stores claiming one copy, only one gets it; newest first; adopt then write replaces the claimed files and clear deletes them; release keeps the files and frees the lock; remove deletes all three; `forget_window` then claim by the same label returns the page's previous copy (reload); a missing, oversized or malformed `.meta`, or one older than its `.bp`, gives `name: null` and the mtime, never deletion; a `.bp` over the limit (sparse file) is deleted and skipped; stray `.lock` and `.meta` are deleted; a symlink, a directory and other names in the folder are ignored and not followed; temp files older than an hour are deleted, newer ones kept; `claimed_read` and `settle` without a claim are `not_found`; `too_large` before any file exists; a header table for `parse_recovery_write_request` (saved-at bounds and forms; name absent, percent-decoding, invalid UTF-8, a control and each bidi control, 255 and 256 UTF-16 units, over 3,060 bytes); a non-raw body is `io` with `RAW_IPC_UNAVAILABLE`; `sanitize_file_name` drops bidi controls and blanks `..`. In `lib.rs`: the permissions list.

**Unit (Vitest), `tauri/recovery.test.ts` with a mocked `invoke`:** no copy gives null; a copy gives a frozen `ClaimedRecovery` with the bytes and the cleaned name; `adopt`, `release` and `remove` send `recovery_settle` with their action; a slow `adopt` still reaches `invoke` before the next `write`; `write` sends the raw bytes, `bp-recovery-saved-at` and the percent-encoded name, and no name header for null; `too_large` before `invoke`; Rust errors become `PlatformFsError` with their code (`no_space`, `not_found`), anything else `io`; a failing `adopt` or `release` warns and doesn't throw; a bad DTO or a wrong byte length is removed and gives null; `createTauriPlatform` wires it. **`recovery-name.test.ts`:** null; `Landing.bp` unchanged; `Landing` gets `.bp`; separators and `../` dropped; `..`, `''`, spaces and bidi-only give null; U+202E and the other bidi controls, C0 and C1 controls removed; a ZWJ emoji kept; `CON.bp` prefixed; 300 characters capped at 255 bytes. Web adapter: a stored name with U+202E comes back cleaned.

**E2E:** none new. The web build's `e2e/recovery.spec.ts` covers the shared `ui` path; the desktop store is covered by the Rust tests and the adapter by the mocked `invoke`, until the tauri-driver smoke test (#145) can kill and relaunch the app.

**Risks:** file locks on network home folders (NFS) may be unsupported, which gives `io` (no recovery, a toast) rather than a wrong claim. A hung disk holds only that window's lock. Copies keep document content in the user's profile, like the web build's IndexedDB; each is deleted on save and on discard.

## Files (9a)

- `packages/platform`: new `src/recovery.ts`, `src/web/recovery.ts` (+ test), `src/tauri/recovery.ts` (+ test); `src/platform.ts`, `src/index.ts`, `src/web/index.ts`, `src/tauri/index.ts`; `package.json` devDependency `fake-indexeddb` pinned to `6.2.9` (Apache-2.0, no runtime dependencies).
- `packages/ui`: new `src/document/recovery.ts` (+ test), `src/document/RecoveryDialog.tsx` or a `recover` branch in `DocumentDialogs.tsx` (+ test), `src/document/recovery-time.ts` (the `{when}` text, + test); changed `session.ts`, `runtime.ts`, `dialogs.ts`, `strings.ts`, `test-hooks.ts`, `App.tsx` (start effect, `inert`, flush listeners), `testing/fake-platform.ts` (+ an in-memory `PlatformRecovery` in `testing/memory-recovery.ts`, lock semantics included).
- `e2e/recovery.spec.ts` (new).
- Docs: `docs/ARCHITECTURE.md` (sketch and capability table), `docs/ui/recovery-prompt.md` (`RECOVERY.writeFailed`), status line of ADR 0014 (adds `restore`).

## Tests (9a, #62)

**Unit (Vitest), "snapshot scheduling (fake timers)":** no write while clean; one write 2 s after an edit; continuous edits every 500 ms give a write at 10 s; a gesture open at the due time delays the write until it ends; the written bytes are the save point (an open gesture excluded) and `readBp` gives an equal document and resources; an unchanged document isn't written twice; a change during a write writes again after it; save, Don't save, New, Open, Close and Revert clear, and a write in flight when the save finishes doesn't leave a copy; an edit during a save keeps the copy; a failing write retries after 10 s, not per edit, warns once per code, shows one toast per page life and never rejects; `flush()` writes at once when due; the cost rule of §6 (8 s of quiet and a 40 s max wait after a 400 ms encode, the 2 s and 10 s constants again once it drops, retry no sooner than the max wait).

**Unit, "recovery detection":** runtime with the in-memory store: no copy shows nothing; a copy shows `recover` with name and time; Restore installs it with the name, edited, no handle, `canRevert` false, Save calling Save As with the name suggested, view reset; Discard removes it; Esc restores; a damaged copy is removed with the toast and no dialog; `newer_version` is released, not removed, nothing shown; `claim()` rejecting shows nothing and deletes nothing; nothing is written or cleared before the decision; `start()` twice claims once; a `claim()` that never settles is given up after 3 s, and one that resolves later is released, not adopted or removed; `createDocumentRuntime` alone never touches the store; `closeRequested` with the prompt open closes the window and keeps the copy. Session: `restore` while edited prompts; the `restored` flag counts as edited and is cleared by a save and each install. Web adapter (`fake-indexeddb`, fake locks): write, claim from another "page", own copy never claimed, held lock skipped, two claimers get one copy, adopt then clear deletes, release keeps, invalid records deleted and skipped, `too_large`, `QuotaExceededError` → `no_space`. Tauri: `claim()` is null and `write` does nothing.

**E2E (Playwright, web build), "edit, reload without saving → restore prompt → content restored"** (`e2e/recovery.spec.ts`; Chromium, Firefox and WebKit, since IndexedDB and Web Locks are in all three; a browser that fails is skipped with a linked issue, not silently):

- Edit, poll `recovery().writes ≥ 1`, reload accepting the `beforeunload` box (`page.on('dialog', d => d.accept())`), see `recovery-dialog` with the name, Restore: identical `json()`, edited marker, name kept.
- The same with Discard: blank document; reload again: no prompt.
- Edit, Save (mocked OPFS picker, Chromium), reload: no prompt.
- Two tabs in one context, both edited: reloading one offers only its own copy, and the other tab's copy is untouched.
- `page.clock` fixed for the `{when}` text (recovery-prompt.md §7).

## Consequences and risks

- **Main-thread cost until #81.** Each snapshot runs `writeBp` on the UI thread, as Save does. Measured on #55's fixture (20,000 nodes, 100 images of 1 KiB; 9.3 MB of JSON; production build, headless Chromium, 2-core container): `writeBp` median 325 to 363 ms, longest main-thread task 400 to 436 ms, `serialize` alone about 155 ms, the IndexedDB write about 3 ms. The first draft of this ADR held the slice for a worker over 200 ms. It doesn't: the cost rule of §6 limits how often the pause happens, and a codec worker (its bundling and the cost of posting the document) is its own design under #55 and #81. When it lands, the scheduler calls it through the same `codec.write`, and the rule stays as a safety net.
- **Desktop recovery comes with 9b (done).** ADR 0016 §4 relies on autosave for the quit paths that don't ask, so 9b had to land before the first macOS or Windows build for users.
- **A copy can be up to ~10 s old**, up to 120 s for a very large document (§6), and more during a long drag or after write failures. Storage can be evicted under disk pressure.
- **Lock behavior was run only in Chromium.** If Firefox or WebKit release a reloaded page's lock late, the reload wouldn't see its own copy; the E2E covers it, and a short retry (`request` with a 500 ms `signal` instead of `ifAvailable`) is the fallback.
- **Leaving with "Leave" in the browser's box keeps the copy,** so the next launch offers it. That is intended: the box doesn't say the work is gone for good.
- **Restore doesn't re-attach the file** until 9c, so a restored document of a saved file needs Save As once. UI/UX's spec already allows this.
