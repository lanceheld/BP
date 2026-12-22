# ADR 0022: Recent files and File > Open Recent (#9, slice 9c)

- **Status:** Proposed
- **Date:** 2026-12-22
- **Issue:** #9 (slice 9c: 9c-1 web and `ui`, 9c-2 desktop); builds on [ADR 0013](0013-platform-fs-atomic-write.md) (handles, grants), [ADR 0014](0014-web-fs-document-session.md) (web adapter, session), [ADR 0017](0017-menu-spec.md) (menu tree), [ADR 0018](0018-native-menu-bar.md) (macOS bar) and [ADR 0021](0021-autosave-recovery.md) (IndexedDB adapter, app-data store); look, wording and behavior in [open-recent.md](../ui/open-recent.md)
- **Deciders:** System Architect persona; final approval by Lance on merge; needs Security review (persisted file handles in 9c-1; five `recent_*` commands, a store of paths and a capability change in 9c-2) and UI/UX review (rows of the Open Recent submenu)

## Context

#9 asks for a recent files list "shown on the Home screen and in File > Open Recent". The menu tree already has `sub('file.openRecent', 'Open Recent', [cmd('file.clearRecent')])`, with `file.clearRecent` planned for 9. ADR 0013 deferred `recent()` to #9 and promised that desktop "re-grants recent files from a list Rust stores itself, so the frontend still never supplies a path". ADR 0014 deferred "opening a given handle, asking for read permission again". ADR 0018 noted that the bar's structure is fixed after the first `show` and that recent files will need `menu_set` again.

**In scope:** a `PlatformRecent` interface, a web adapter (persisted `FileSystemFileHandle`s), the `ui` store, opening an entry through the session, the menu rows, and the desktop design. **Out of scope:** the Home screen (#13; §9 shows how it uses this), re-attaching a recovered document to its file (ADR 0021 §5; §10 below), and plugins' dynamic menus (#53).

_(ran)_: run in headless Chromium 159 through Playwright 1.63, here. _(read)_: read in source or docs, not run. _(unchecked)_: neither.

## Decision

### 1. Platform interface

```ts
// packages/platform/src/recent.ts
export const RECENT_LIMIT = 10;

/** One entry, newest first in every list. Names are cleaned by the adapter; nothing here is trusted by Rust. */
export interface RecentFile {
  readonly id: string; // opaque, /^[A-Za-z0-9-]{1,64}$/, made by the adapter (web: randomUUID; desktop: Rust)
  readonly name: string; // base name, 'Landing.bp'
  readonly location?: string; // desktop only: the parent folder's path, display only (like FileHandle.path); absent on web
  readonly openedAt: number; // Date.now() when last recorded
}

export interface PlatformRecent {
  /** False where nothing can ever be listed (a browser without File System Access): the empty row gets its hint. */
  readonly supported: boolean;
  /** The stored list. Resolves [] where the build can't keep one (no IndexedDB, desktop before 9c-2). */
  list(): Promise<readonly RecentFile[]>;
  /** Records a handle this platform's `fs` gave out, moving it to the top. A handle that can't be reopened later
   *  (a web download-only handle) is ignored. Resolves the new list. */
  add(handle: FileHandle): Promise<readonly RecentFile[]>;
  /** A handle `fs.readFile` accepts. Needs the caller's user activation on the web (read permission prompt), so call it
   *  with no `await` before it. null = the user declined; `not_found` = unknown id or the file is gone. */
  open(id: string): Promise<FileHandle | null>;
  remove(id: string): Promise<readonly RecentFile[]>;
  clear(): Promise<void>;
}
// Platform gains: readonly recent: PlatformRecent;
```

- **A top-level member, not `fs.recent()`** as ARCHITECTURE.md sketched, for the reason ADR 0021 §2 gave for `recovery`: its own storage and life cycle. The sketch is updated in 9c-1.
- **Ids, not handles or paths, cross into `ui`.** The Home screen needs to list entries before any handle exists, and on desktop the id is all the page may send (§8). Menu rows use positions, resolved back to these ids (§6).
- **No paths on the web.** A web page never knows one. On desktop, `location` is for display only: the row's tooltip (`location` + name) and the folder suffix that tells two `Index.bp` apart (open-recent.md §2), and #13's list. The page already receives `FileHandle.path` for the title bar, so this adds no new exposure. It is never sent back.
- **`supported`:** web, `hasPickers(env)` and IndexedDB present; desktop, `true` (also in 9c-1, where the list is just empty).
- **Failures** reject with `PlatformFsError` (existing codes). `list()` failing is treated as an empty list by `ui` (§5).

### 2. Web adapter (`packages/platform/src/web/recent.ts`)

**Storage:** IndexedDB database `bp-recent`, version 1, one store `files` (keyPath `id`): `{ id, v: 1, name, openedAt, handle }`, where `handle` is the `FileSystemFileHandle`. A handle survives the structured clone and a reload, `isSameEntry` and `getFile()` work on the copy read back _(ran, with an origin-private file system handle, which is what E2E uses, in a **persistent** browser profile; in a non-persistent context the unmodified `chrome-headless-shell` that CI runs disconnects when the handle is read back, see As built (9c-1))_. Only Chromium-based browsers have `showOpenFilePicker`, so only they ever record anything.

**Sharing the handle map.** Handles are opaque objects in `web/fs.ts`'s module `WeakMap` (ADR 0013 §1). `web/fs.ts` exports two helpers inside the `web/` folder only (not from `web/index.ts`): `fsaHandleOf(handle): FsaFileHandle | null` (null for detached or foreign handles) and `toFsaFileHandle(fsa): FileHandle`. `createWebRecent(env)` uses them; nothing else changes in `fs`.

| Call         | What it does                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list()`     | Read all records, validate (below), sort by `openedAt` descending, keep them in an in-memory map `id → record` (so `open` needs no storage read), return the entries. No permission check, no `getFile()`: that would need a prompt per entry                                                                                                                                                         |
| `add(h)`     | `fsaHandleOf(h)`; null gives the current list unchanged. Otherwise compare with each stored handle by `isSameEntry` (at most 10, outside any transaction, since a transaction can't wait on it); in **one** readwrite transaction put the record (same id if it matched, else `randomUUID()`; new `name`, `openedAt = Date.now()`) and delete the oldest records past `RECENT_LIMIT`. Return the list |
| `open(id)`   | Record from the map, else from storage; none is `not_found`. `queryPermission({ mode: 'read' })`; if not `granted`, `requestPermission({ mode: 'read' })`. `granted` gives `toFsaFileHandle(record.handle)`; `denied` or `prompt` (dismissed) gives `null`; a throw is mapped as in ADR 0014 §5 (`SecurityError` without activation is `permission_denied`)                                           |
| `remove(id)` | Delete the record; return the list                                                                                                                                                                                                                                                                                                                                                                    |
| `clear()`    | Clear the store                                                                                                                                                                                                                                                                                                                                                                                       |

- **Read permission only.** The Open picker grants read; Save already asks for `readwrite` when it needs it (`ensureWritable`, ADR 0014 §5). Asking for `readwrite` up front would show a stronger prompt for a file the user may only look at.
- **Activation.** `open` runs from the menu click with no `await` before it (§4); the only `await`s before `requestPermission` are `queryPermission` and, if the map is cold, one IndexedDB read, both far inside Chromium's 5 s activation window (ADR 0014 §5). A Playwright click handler that reads IndexedDB and then calls a `requestPermission` checking `navigator.userActivation.isActive` gets `granted` _(ran)_.
- **Stale entries.** A moved or deleted file is found only when opened: `getFile()` then throws `NotFoundError` _(ran)_, which `readFile` already maps to `not_found`. The runtime removes the entry then (§4).
- **Validation on read** (records are untrusted, as in ADR 0021 §3): `v === 1`; `id` matches the pattern; `openedAt` finite; `name` a string of at most 255 UTF-16 units, put through `cleanRecoveredName` (ADR 0021 9b.6; null gives `Untitled.bp`); `handle.kind === 'file'` with `getFile`, `queryPermission`, `requestPermission` and `isSameEntry` functions. A record that fails is deleted.
- **Missing IndexedDB** (or `open` of the database failing): `list()` resolves `[]`, `add`, `remove` and `clear` reject `unsupported` or `io`. `QuotaExceededError` is `no_space`.
- **Two tabs** each keep their own in-memory map. The list is re-read when the tab becomes visible again (`visibilitychange`), through the `ui` store (§5). Two tabs adding the same file at the same moment can leave one duplicate, removed by the next `add` of it: `isSameEntry` can't run inside the transaction.
- **Injectable `env`** (`indexedDB`, `randomUUID`, `now`), as `createWebRecovery`, so tests use `fake-indexeddb` and fake handles.

### 3. Session: open from a given handle

```ts
interface DocumentSession {
  /** `pick` replaces the Open dialog (default `fs.openFile`). Same order: pick, approve, read, install. */
  open(pick?: () => Promise<FileHandle | null>): Promise<SessionResult>;
}
```

`openPicked` calls `pick()` where it now calls `fs.openFile`, synchronously inside `run('open', …)`. Everything after it (approval, reading after approval, the edited-while-loading loop, install) is ADR 0014 §4 unchanged. **Permission comes before the unsaved-changes prompt** for the same reason the picker does: the prompt's Save may use up the activation (open-recent.md §5, steps 2 and 3).

**`DocumentSessionDeps` gains `onFile?(handle: FileHandle): void`,** called after every install from a file (Open, Open Recent) and every successful write (Save, Save As, and a save from the unsaved-changes prompt), in that order with `notify()`. That is open-recent.md §1.1's table: a plain Save moves the file to the top too, failures and cancels record nothing, and New, Close, Revert and Restore never call it. A session subscription couldn't see a Save to the same handle; a callback from the two places that already know is simpler.

### 4. Runtime

`DocumentRuntime` gains `recent: RecentFiles` (§5) and `openRecent(id: string): Promise<void>`:

- Refused, like `run`, while a dialog is open, during the recovery check, or when `id` isn't in the store's current list.
- **The current document's own entry does nothing** (open-recent.md §5, step 1). The store keeps `currentId`: the id at the top of the list that `add` returned for the session's current handle, cleared when the session's handle becomes null or another handle is installed. Comparing ids avoids an async `isSameEntry` in the click.
- Otherwise `session.open(() => platform.recent.open(id))`, with no `await` before it, then the same result handling as `run('file.open')` (the error dialog by `during` and code, `view.reset()` on `done`). That handling moves into one helper both use.
- **Removal** follows open-recent.md §5.1: `not_found`, `permission_denied` and `not_granted` remove the entry (`recent.remove(id)` before the dialog shows) and the error dialog gets the third paragraph `ERROR_RECENT_REMOVED` (`ErrorInfo` gains an optional `note`, test id `error-dialog-recent`); anything else keeps it. **One exception, for UI/UX to confirm:** a `permission_denied` thrown by the permission request itself (on the web, `requestPermission` without a user activation) keeps the entry, because it is the app's failure, not the file's. The runtime tells the two apart by wrapping `pick`. `null` (the prompt declined or dismissed): `cancelled`, nothing shown, entry kept.
- **Recording:** `onFile` (§3) calls `recent.record(handle)`. A download-only web handle is ignored by the adapter.

### 5. `ui` store (`packages/ui/src/document/recent.ts`)

`createRecentFiles(recent: PlatformRecent): RecentFiles` with `getEntries(): readonly RecentFile[]` (a frozen array, the same object until the list changes), `supported`, `currentId` (§4), `subscribe`, `start()` (idempotent: the first `list()`, and the `visibilitychange` re-read), `record(handle)`, `remove(id)`, `clear()`. Each call replaces the cache with the list the platform returns, so the cache always shows what was stored.

- **`createDocumentRuntime` touches no storage;** `DocumentApp`'s effect calls `recent.start()` next to `recovery.start()` (StrictMode, ADR 0021 §6). Until the first `list()` resolves the menu shows "No Recent Files"; nothing waits on it.
- **Errors never block.** A failing call logs `console.warn('Blank Page: recent files failed.', { code, detail })` once per code and keeps the cache; no toast, no dialog. Never log names or paths beyond what `detail` already has (#81).
- **Clear Recent** clears the cache at once and then storage.

### 6. Menu

**Tree.** A new entry kind for the data-dependent rows, as ADR 0017 §3 foresaw:

```ts
| { kind: 'recentFiles' }   // in MenuEntry
sub('file.openRecent', 'Open Recent', [{ kind: 'recentFiles' }, sep, cmd('file.clearRecent')])
```

`CommandState` gains `recent: readonly RecentFile[]` (the store's frozen array; `sameState` compares it by identity, which is still field by field). `resolveMenu` expands `recentFiles` to:

- **Entries:** one item each, newest first, `id: 'file.openRecent.<n>'` with `n` the position from 0 (open-recent.md §3), `keys: null`, `checked: null`, `enabled: !busy && !dialogOpen`. **Label:** `displayName()` and the 80-character middle shortening of document-dialogs.md §6, keeping the extension; this also keeps labels under the 200 characters Rust accepts (ADR 0018 §2), where one long name would otherwise fail the whole bar. Desktop (9c-2): the folder suffix for equal names (open-recent.md §2), from `location`.
- **Empty list:** one item `file.openRecent.none`, "No Recent Files", always disabled. The PM listed it (ADR 0017, As built 11a).
- **`file.clearRecent`** is built, label `{ mac: 'Clear Menu', other: 'Clear Recent' }` (open-recent.md §1): enabled when the list isn't empty, not busy, no dialog; runs `recent.clear()`.

**Ids are positions, resolved against the list that made the labels.** ``type RecentItemId = `file.openRecent.${number}` | 'file.openRecent.none'``; `ui`'s `MenuNode` becomes `PlatformMenuNode<AppCommandId | RecentItemId>`. They fit Rust's id rules (ADR 0018 §2) and give E2E fixed test ids. No `AppCommandId` starts with `file.openRecent.` (a test). **`runMenuItem(id, runtime, recent)`** replaces the direct `runCommand` call in `menu-popup.tsx`'s `activate` and in `native-menu.ts`'s `onCommand`: a recent id is looked up by position in `recent`, the list the caller resolved its rows from, and goes to `runtime.openRecent(entry.id)` synchronously (activation); anything else goes to `runCommand` as now. The runtime then checks that opaque id against the store, so a row can never open another file than the one it showed, at worst nothing.

- **Hamburger:** the popup reads `recent` with the rest of the state when it opens and keeps that array while open (open-recent.md §3: rows don't move under the pointer); other state changes still update `enabled`. Rows get a `title`: on desktop the full path, on the web the clipped-label title only, and on `file.openRecent.none` the hint `RECENT.unsupportedHint` when `!supported` (open-recent.md §7). The renderer takes these from the same `recent` array by position; `MenuNode` gets no tooltip field, since the native bar has none.
- **macOS bar** (9c-2): `native-menu.ts` keeps the `recent` it last resolved and resolves clicks against it. With position ids a reorder or a rename is only a label change (`menu_update`); only a change in the **number** of rows changes the structure. `createTauriMenuBar` compares a structure key (kinds and ids, labels and `enabled` left out) with the last one sent and sends `menu_set` again when it differs (5 to 19 ms for the whole bar, ADR 0018 §2). Rust needs no change: `menu_set` already replaces the menu, items and channel on any call.

**This is the one place where state changes the structure,** which ADR 0017 §3 and ADR 0018 §1 rule out today; both get a status line. In 9c-1 the desktop list is always empty, so the bar's structure never changes and `tauri/menu.ts` is untouched.

### 7. Cap, order, duplicates

At most `RECENT_LIMIT = 10` entries, newest `openedAt` first; recording an entry already in the list moves it to the top and keeps its id. Same file: `isSameEntry` on the web, the canonical path (`fs::canonicalize`, falling back to the path as given if that fails) on desktop. A missing file stays listed until it is opened (then removed, §4) or cleared; lists never stat or read files, which on a network drive could hang and on the web needs a prompt per file.

### 8. Desktop (slice 9c-2)

**Store.** `bp_fs::RecentStore` (std only, new `src/recent.rs`), file `app_local_data_dir()/recent.txt` (local, like recovery, ADR 0021 9b.1: paths are machine-specific and shouldn't roam). Written with `write_atomic`, read with `read_limited` at 64 KiB. UTF-8 lines: `bp-recent 1`, then one line per entry: `<id>\t<openedAt ms>\t<extensions, comma-separated>\t<path percent-encoded>` (`%`, tab, CR, LF and C0/C1 controls escaped). A path that isn't valid Unicode, or longer than 4,096 bytes, isn't recorded. A malformed file or line is skipped (the file is rewritten on the next change), never an error. No serde: `bp-fs` stays std only. Ids as in 9b.1 (`<pid hex>-<nanos hex>-<counter hex>`, at most 64 characters).

**Commands,** thin wrappers over `blocking(...)` in `lib.rs`, as ADR 0013 asks:

| Command         | Input          | Output                                                                                                  |
| --------------- | -------------- | ------------------------------------------------------------------------------------------------------- |
| `recent_list`   | none           | `RecentDto[]` (`{ id, name, location, openedAt }`)                                                      |
| `recent_add`    | `grantId: u64` | `RecentDto[]`. Unknown grant: `not_granted`                                                             |
| `recent_open`   | `id: String`   | `{ id, name, path }`, a **new grant** (as from `fs_open_dialog`). Unknown id or not a file: `not_found` |
| `recent_remove` | `id: String`   | `RecentDto[]`                                                                                           |
| `recent_clear`  | none           | `null`                                                                                                  |

- **The page never sends a path.** `recent_add` takes a grant id and copies the grant's path and accepted extensions (a new `Grants::get(id)`); only a native dialog or `recent_open` creates grants, and `recent_open` takes only paths `recent_add` stored. So the paths the page can reach are exactly those the user picked in a dialog, now or in an earlier session. **ADR 0013 §2's checks are not skipped because a path came from the store:** the extensions are stored with the entry and the new grant carries them, so `fs_write` refuses a symlink to another type of file as it does for a dialog's grant, and `recent_open` applies the same rule before granting (a stored path that has become a link to a file with none of the extensions is `permission_denied`). `recent_open` checks `fs::metadata(path)?.is_file()` before granting, so a vanished file is `not_found` before any read.
- **What a hijacked page gains (an accepted risk, #198):** `recent_open` gives it read **and write** grants, with no user gesture and no prompt, to up to ten files the user picked in a dialog in **earlier** sessions, not only in this one. Without the store it could reach only files picked in the current session. This is how desktop apps behave (their Open Recent asks nothing either), and the web build still asks again through `requestPermission`. What bounds it: the page sends only an `id` (validated against the pattern, else `not_found`), never a path; the paths are those a native dialog granted; and a reopened grant goes through ADR 0013 §2's checks like any other (above). The Security persona records it in `docs/security/THREAT_MODEL.md`.
- **Capability:** `build.rs` and `capabilities/default.json` add `allow-recent-list`, `allow-recent-add`, `allow-recent-open`, `allow-recent-remove` and `allow-recent-clear`, one sentence in the description, the generated permission files, and `the_page_gets_exactly_these_permissions`.
- **Two app instances** (Windows and Linux allow it) share the file. Each change re-reads the file under the store's mutex before writing, so concurrent changes rarely collide; when they do, the last write wins, which costs at most one entry. No file lock: the list is a convenience.
- **`createTauriRecent(invoke)`** validates each DTO as `RecentFile` (pattern, finite time, name through `cleanRecoveredName`) and drops bad ones; `open` builds the handle with `tauri/fs.ts`'s `toHandle` (exported in `tauri/` only), so `fs_read` and `fs_write` take it like any other.
- **The macOS bar** re-sends `menu_set` when the number of rows changes (§6), including at launch when the first `list()` arrives.

### 9. Home screen (#13)

#13 reads `runtime.recent.getEntries()`, subscribes, and calls `runtime.openRecent(entry.id)` from a click with no `await` before it: the same store, permission path, current-document rule and removal handling. `location` gives it the folder on desktop; the web shows names only.

### 10. Re-attach after restore: not in 9c

ADR 0021 §5 said 9c could offer to re-attach a restored document to its file. It stays out: the recovery copy would have to carry the recent id, the prompt would need a second button or a follow-up question (UI/UX), and writing to the file still needs `readwrite` permission and a check that it hasn't changed since the crash. It becomes a follow-up issue after 9c-2, when both adapters can reopen a file by id.

## Slices

- **9c-1 (this run, one PR):** §1 to §7 for the web build and `ui`; desktop gets `createTauriRecent()` that resolves `[]` and ignores `add`, `remove` and `clear` (`open` rejects `not_found`). Satisfies the issue's "File > Open Recent lists and opens recent files" on the web build.
- **9c-2:** §8 (Rust store, five commands, capability, adapter) and the macOS bar's structure update (§6). Must land before the first macOS or Windows build, with 9b.
- **Follow-up:** re-attach after restore (§10).

## Files (9c-1)

- `packages/platform`: new `src/recent.ts`; new `src/web/recent.ts` (+ `recent.test.ts`); new `src/tauri/recent.ts` (no-op, + test); `src/platform.ts` (`recent`), `src/index.ts`, `src/web/index.ts`, `src/tauri/index.ts`; `src/web/fs.ts` (`fsaHandleOf`, `toFsaFileHandle`); `src/web/fsa.ts` (`isSameEntry` on `FsaFileHandle`, an `ensureReadable` next to `ensureWritable`).
- `packages/ui`: new `src/document/recent.ts` (+ test); `src/document/session.ts` (`open(pick?)`, `onFile`), `runtime.ts` (`recent`, `openRecent`, removal, shared result handling), `dialogs.ts` and `DocumentDialogs.tsx` (`ErrorInfo.note`, `error-dialog-recent`), `strings.ts` (`ERROR_RECENT_REMOVED`, `RECENT.unsupportedHint`, `No Recent Files`), `test-hooks.ts` (`recent(): string[]`, the cached names), `App.tsx` (`recent.start()` in the effect); `src/commands/app-commands.ts` (`CommandState.recent`, `file.clearRecent` built with its per-group label, `RecentItemId`, `runMenuItem`); `src/menus/menu-spec.ts` (`recentFiles`), `menu-popup.tsx` (snapshot while open, `title`s, `runMenuItem`), `native-menu.ts` (`runMenuItem`, subscribe to the store), `mac-menu.fixture.json` (No Recent Files, separator, Clear Menu); `src/testing/fake-platform.ts` + new `src/testing/memory-recent.ts`; the tests that build a `CommandState` literal (`recent: []`) and `pm-parity.test.ts`.
- `e2e/recent.spec.ts` (new) and `e2e/support/pickers.ts` (new: the OPFS picker helper moved out of `document.spec.ts`, which imports it; open-recent.md §9 asks for that helper).
- Docs: `docs/ARCHITECTURE.md` (sketch: `recent` member, capability table row), `docs/ui/app-menu.md` (a pointer to open-recent.md), status lines in ADR 0013 (§1 deferral done), ADR 0017 (§3, the `recentFiles` kind and the non-primitive field) and ADR 0018 (§1, structure changes in 9c-2). `docs/ui/open-recent.md` is UI/UX's and lands in the same PR.

## Tests (9c-1, #62)

**Unit (Vitest), `web/recent.test.ts`** (`fake-indexeddb`, fake handles with `isSameEntry`, `queryPermission`, `requestPermission`, `getFile`): an FSA handle is listed with its name; a detached or foreign handle is ignored; the same file again moves to the top, keeps its id and takes the new name; the eleventh drops the oldest; newest first; invalid records (wrong `v`, bad id, non-finite time, not a file handle) are deleted, and a name with U+202E comes back cleaned; `open`: `granted` gives a handle `fs.readFile` reads, `prompt` then `granted` asks once, `denied` and a dismissed `prompt` give null, a throwing `requestPermission` (`SecurityError`) is `permission_denied`, an unknown id is `not_found`, a cold map reads storage first; `remove`; `clear`; `QuotaExceededError` is `no_space`; no IndexedDB gives `[]` from `list()`. **`tauri/recent.test.ts`:** `[]`, no `invoke` call.

**Unit, `ui`:** `recent.test.ts`: `start()` lists once; the array is the same object until a change; a failing call warns once per code and never rejects; `visibilitychange` re-reads; `currentId` follows the session's handle. `session.test.ts`: `open(pick)` calls `pick` synchronously and not `fs.openFile`; null is cancelled; a rejection is `failed('open')`; edited document: prompt after `pick`, read after approval; `onFile` after Open, Save, Save As and a save from the prompt, never after a failure, cancel, New, Close, Revert or Restore. `runtime.test.ts`: `openRecent` done resets the view and reorders; the current document's entry does nothing; each row of open-recent.md §5.1 removes or keeps the entry and sets `note` when removed; `permission_denied` thrown by the permission request keeps it; declined shows nothing and keeps it; refused while busy, with a dialog, during the recovery check and for an id not in the list. `app-commands.test.ts`: Clear Recent's enablement table and its two labels; `runMenuItem` resolves a position against the list it is given and calls `openRecent` synchronously, `none` and an out-of-range position do nothing, other ids go to `runCommand`; no `AppCommandId` starts with `file.openRecent.`. `menu-spec.test.ts`: empty list gives disabled No Recent Files, a separator and disabled Clear; three entries in order with ids `.0` to `.2`, disabled while busy; a 255-character name is cut with `…` and `.bp` kept; JSON round trip. `AppMenu.test.tsx`: a click on a recent row calls `openRecent` before the menu closes; rows don't change while open when the store does; the hint `title` when unsupported. `native-menu.test.ts`: a position from the bar opens the entry shown; the fixture matches.

**E2E (Playwright, web build), "File > Open Recent lists and opens recent files"** (`e2e/recent.spec.ts`): the scenarios of open-recent.md §9 (Chromium with the OPFS pickers for the list, all three browsers for the empty state, keyboard), driven through the hamburger with real clicks. `page.evaluate` runs with a user activation in Chromium _(ran)_, so only clicks test the activation rule. One addition, **permission again:** an init script makes `FileSystemHandle.prototype.queryPermission` resolve `prompt` and `requestPermission` resolve `granted` only when `navigator.userActivation.isActive`, counting calls (the patch reaches handles read back from IndexedDB _(ran)_); after a reload, opening from the menu asks once and opens. With `requestPermission` resolving `denied`: document unchanged, no dialog, entry kept.

## Consequences and risks

- **Recent files on the web need Chromium** (File System Access). Firefox and Safari users see No Recent Files; the fallback has nothing that can be reopened. Edge, Opera and other Chromium browsers work.
- **A prompt on each reopen after a reload,** unless the user granted Chromium's persistent permission. That is the browser's rule; BP asks only for read.
- **File names in browser storage** next to the recovery copies; cleared with site data, and by Clear Recent.
- **State now changes menu structure** in one place (§6). The macOS bar rebuilds then; rebuilding while the user has the menu open is _(unchecked)_ on a Mac and goes on ADR 0018's checklist in 9c-2.
- **Performance (#55):** one IndexedDB read after start-up, off the first paint; up to ten `isSameEntry` calls per open or Save As. Nothing on a gesture path.
- **Incognito-like contexts** _(unchecked)_: see As built (9c-1). If real Chrome crashes reading a stored handle in an Incognito window, that is a product bug; it needs one manual check.

## As built (9c-1)

What PR #194 built where it differs from, or adds to, the sections above.

- **§2 Web adapter.** `createWebPlatform(env, recoveryEnv, recentEnv)` takes a third argument; `WebRecentEnv` is `{ indexedDB, randomUUID, now, pickers }`, and `pickers` (with IndexedDB, it makes `supported`) defaults to `hasPickers()` of the same `env` the `fs` adapter uses. `list()` also deletes valid records past `RECENT_LIMIT` (a duplicate left by two tabs adding at once), writing only when there is something to delete. Read permission goes through a new `ensureReadable(handle)` in `web/fsa.ts`, next to `ensureWritable`: `true` when granted, `false` when declined or dismissed, and a throw mapped by `toFsError`.
- **§2 Handles read back in a non-persistent context.** In the unmodified `chrome-headless-shell` 1243 (what CI's Playwright runs), putting an origin-private file system handle into IndexedDB works, but reading it back in a normal, non-persistent browser context disconnects the browser _(ran)_. In a persistent context (`launchPersistentContext`) the same steps work _(ran)_. The E2E specs that store handles (document, recovery, recent) therefore use a persistent context in Chromium, from `e2e/support/persistent.ts`, fresh for each test. Not checked: handles to real disk files, and a real Chrome Incognito window. There is no cheap guard in the product: the crash happens inside the browser on the read, before the page can see anything, and a page can't reliably tell that it runs in Incognito. If the manual check finds a crash in real Chrome, the fix is to keep handles out of IndexedDB in such a window (follow-up).
- **§4 Recording.** `onFile` calls `recent.record(handle)` only when `!platform.fs.savesByDownload(handle)`, and otherwise `recent.follow(handle)`. The store takes `currentId` from `list[0]` of what `add` resolved, so a handle the adapter ignored would otherwise mark another file as current. That makes `savesByDownload` more than wording (ADR 0015); ARCHITECTURE.md says so. `PlatformRecent.add`'s contract now states that a recorded handle's entry is first in the list it resolves.
- **§4 The `permission_denied` exception** is built: the runtime wraps `pick`, and a rejection from `platform.recent.open()` sets `requestFailed`; a `permission_denied` then keeps the entry and the dialog has no third paragraph. Any other code from `open()` (`not_found` for an unknown id) removes the entry as §5.1 says. UI/UX accepted it; open-recent.md §5.1 records it.
- **§5 Store.** `RecentFiles` also has `follow(handle | null)`, called by the runtime from a session subscription and from `onFile`: another handle, or none, clears `currentId`. The store's platform calls (`list`, `add`, `remove`, `clear`) run one at a time, so a slow `list()` can't overwrite a newer `add`. `platform.recent.open` bypasses the store and its queue, called directly by `openRecent` from the click, so it keeps the user activation. A re-read that returns the same entries keeps the same array (no menu rebuild).

## As built (9c-2)

What the PR for slice 9c-2 built where it differs from, or adds to, the sections above. Built and tested on Linux (`cargo test`, Vitest); _(unchecked)_ on macOS and Windows.

- **§8 Store (`bp_fs::RecentStore`, `crates/bp-fs/src/recent.rs`).** As specified, plus:
  - **Validation on read,** line by line: the id is `^[0-9a-f-]{1,64}$` (what the store makes, a subset of `RECENT_ID_PATTERN`); `openedAt` is 1 to 16 digits, at most 8.64e15; there are 1 to 16 extensions of 1 to 16 ASCII letters and digits; the path's percent escapes are exactly `%` and two hex digits, a raw control byte is refused, the decoded bytes must be UTF-8, and the decoded path must be absolute, have a file name, be at most 4,096 bytes and contain **no control character, NUL included**. A line that fails is skipped; so are later duplicates of an id or a path. The file must start with `bp-recent 1\n`; a last line without its newline is skipped. Tests: tables, plus deterministic fuzzing (xorshift, fixed seeds) of random lines and of damaged files, and a round trip of random storable paths.
  - **What isn't recorded:** `recent_add` rejects `unsupported` and writes nothing (#205), so `RecentFiles.record` leaves `currentId` unset rather than taking `list[0]`, another file's entry, for the current document; the store logs the code once and keeps its list. Rust's `FsErrorCode` gains `unsupported` for this (`fs-error-codes.json`: now shared, last in wire order; ADR 0013 §1). It applies to a path with a control character (so a file name with a newline in it can't be listed), one that isn't Unicode or is over 4,096 bytes, and a grant whose extensions aren't 1 to 16 valid ones (1 to 16 ASCII letters and digits each), so also one with none. Without extensions the symlink check would be off (ADR 0013 §2: empty means no check), so such a grant isn't stored at all. Every dialog BP shows today accepts `bp`, so only the path rules can be met in practice.
  - **The file stays under 64 KiB:** entries that don't fit are dropped, oldest first (only paths full of `%` come near it).
  - **Order:** the file is written newest first and read back sorted by `openedAt` (stable). A recorded entry gets `max(now, newest + 1)`, so it is first even if the clock went back, which keeps `PlatformRecent.add`'s contract.
  - **Same file:** equal paths, or equal `fs::canonicalize` results; the entry keeps its id and takes the newer path.
  - **The store file itself** is read and written only if it is a regular file, not a link; the folder is created `0700`, as recovery's. No app data folder: `list()` is empty, `open` is `not_found`, the changes are `io`.
  - **`recent_remove`** with a malformed id is `not_found`; with an unknown one it returns the list unchanged.
- **§8 `createTauriRecent(invoke)`** validates every DTO (id pattern, a time a `Date` holds, a name of at most 255 UTF-16 units through `cleanRecoveredName`, a `location` string of at most 4,096 units) and drops a bad one and a later duplicate id; a reply that isn't a list is `io`. `add` with a handle the adapter didn't make doesn't call `recent_add`; it resolves the current list. `open` refuses a malformed id without calling Rust, and turns the reply into a handle with `tauri/fs.ts`'s `toHandle` (exported in `tauri/` only, with `grantIdOf`).
- **§6 Clicks on the macOS bar (#198 item 4).** `native-menu.ts` keeps the list of the last `show` that resolved (`confirmed`) and the lists sent since. A click on `file.openRecent.<n>` opens the entry only if position `n` is the same entry in all of them, so it opens the row it showed or nothing, never another file. This needs `show` to resolve only once Rust has the nodes, so **ADR 0018 §3 changes:** a failed `menu_update` is logged and the whole bar is sent again with `menu_set`; if that fails too, `show` rejects and the page falls back to the hamburger (ADR 0018 §7). Before, a failed update was only logged. A failure after the bar was first shown thus also falls back: the hamburger appears, and the native bar keeps its last items, which then do nothing (`connectNativeMenu` has stopped), except Quit, which Rust handles.
- **§6 Structure key and channels.** `createTauriMenuBar` compares kinds, ids and roles (not labels, keys or `enabled`) with what `menu_set` last sent, and sends `menu_set` again when they differ: the number of recent rows, including at launch when the first `list()` arrives. **Each `menu_set` gets a new channel:** Tauri 2.13 tells the page's `Channel` to end when Rust drops its side (`menu_set` replaces the channel it holds) and numbers each Rust channel's messages from 0, so a channel can't be passed twice _(read, `tauri` 2.13.0 `ipc/channel.rs` and `@tauri-apps/api` `core.js`)_.
- **§6 Labels (open-recent.md §2).** `menus/recent-labels.ts`: entries whose cleaned label another entry also has get `—` and their parent folders from `location`, added from the right until they differ (`\` on Windows, which also splits on `/`). Folder names go through `visibleText` (the cleaning of `displayName`, which now uses it) and folders with nothing visible are left out. The suffix is at most 60 code points, keeping its start (the folder that tells the rows apart), so a label with its suffix is at most 143, under the 200 Rust accepts. Web entries have no `location`, so no suffix.
- **Tooltips (open-recent.md §2).** In the hamburger, desktop rows have `title` = the full path (`location` + name, cleaned, not shortened), and the clipped-label `title` is not set over it. Web rows keep only the clipped-label `title`.
- **`&` in labels:** Rust's `escape_label` already handles it for `menu_set` and `menu_update` (ADR 0018), so nothing changed for #198's note.
- **Rebuilding the bar while the user has the menu open** is _(unchecked)_ on a Mac: item 11 of ADR 0018's checklist.
