# ADR 0013: Platform file access: atomic write and native dialogs (#8, slice 8b)

- **Status:** Proposed; `dialogs.confirm` dropped by [ADR 0014](0014-web-fs-document-session.md) (prompts are DOM dialogs in `ui`); `PlatformFs` extended by [ADR 0015](0015-document-ui-wiring.md) (`savesByDownload`); the capability in §3 extended by [ADR 0016](0016-window-close.md) (`window_*` commands); §1's deferred `recent()` done by [ADR 0022](0022-recent-files.md) as a top-level `Platform.recent`, not a member of `fs`
- **Date:** 2026-12-15
- **Issue:** #8 (slice 8b); builds on [ADR 0012](0012-bp-container-format.md); finalizes the `fs` part of ARCHITECTURE.md "Platform abstraction"
- **Deciders:** System Architect persona; final approval by Lance on merge

## Context

ADR 0012 turns a document into `.bp` bytes and back (`writeBp`/`readBp` in `io`). Slice 8b moves those bytes to and from disk on desktop: native Open and Save dialogs, and an atomic write (temp file + rename) that never leaves a half-written or missing file. Today the Tauri app registers no commands or plugins, and `capabilities/default.json` grants only `core:default`. This slice must add file access without giving the webview general file-system access. **Out of scope:** File menu commands, the web File System Access API and download fallback, the unsaved-changes prompt, the title-bar marker and the E2E tests (8c); recent files and autosave (#9).

## Decision

### 1. TypeScript surface (`packages/platform`)

```ts
export interface FileType {
  description: string;
  extensions: readonly string[];
} // extensions without the dot: ['bp']
export interface OpenFileOptions {
  accept: readonly FileType[];
}
export interface SaveFileOptions {
  suggestedName: string;
  accept: readonly FileType[];
}

/** Opaque. Only the adapter that created a handle can use it. */
export interface FileHandle {
  readonly name: string; // base name for the title bar, e.g. "Landing.bp"
  readonly path?: string; // absolute path, display only (Tauri); absent on web; never trusted by Rust
}

/** Bytes, or a function producing them that adapters call only once the target is chosen. */
export type SaveData = Uint8Array | (() => Promise<Uint8Array>);

export interface PlatformFs {
  openFile(opts: OpenFileOptions): Promise<FileHandle | null>; // null = user cancelled
  saveFile(handle: FileHandle | null, data: SaveData, opts: SaveFileOptions): Promise<FileHandle | null>;
  readFile(handle: FileHandle): Promise<Uint8Array>;
}

export interface Platform {
  readonly kind: PlatformKind;
  readonly fs: PlatformFs;
}
```

- **`saveFile(handle, …)`** writes atomically to `handle` and returns the same handle. **`saveFile(null, …)`** is Save As: it shows the Save dialog and returns `null` on cancel (nothing written), or writes and returns a new handle. The old handle stays valid. `openFile` only picks the file; the caller then calls `readFile` (so 8c can show a progress state between the two, and #9 can reread a recent handle).
- **`data` is lazy.** When it is a function, adapters call it only after the target is chosen: after the Save dialog for Save As, after the grant check for an existing handle, and (8c, web) after `showSaveFilePicker`/`requestPermission`. A large document's serialization therefore never delays the dialog or uses up the browser's transient user activation (about 5 s in Chromium), and a cancelled Save As does no work. If the function rejects, `saveFile` rejects with **that same error** (it is the caller's, e.g. from `writeBp`, so it is not wrapped) and nothing is written.
- **Cancel is `null`, never an error.** Every failure rejects with `PlatformFsError` (apart from a rejection of the caller's own `data` function, passed through as above); any other rejection is a bug.
- **Handles are opaque frozen objects.** Each adapter keeps a module-level `WeakMap<FileHandle, Internal>`. A handle the adapter didn't create gives `not_granted`. Tauri's `Internal` is the numeric grant id from Rust (§3); 8c's web `Internal` is a `FileSystemFileHandle` or a download-only marker.
- **Deferred:** `recent()` and `autosave` (#9), `dialogs.confirm` (8c; since dropped by [ADR 0014](0014-web-fs-document-session.md)). ARCHITECTURE.md's sketch is updated to this shape in the same PR, with those members marked "added by #9 / 8c".

```ts
export type PlatformFsErrorCode =
  | 'not_granted' // handle unknown to this adapter or to Rust
  | 'not_found' | 'permission_denied' | 'no_space' | 'in_use'
  | 'too_large' // over MAX_FILE_BYTES (§2)
  | 'unsupported' // this build can't do it (8b's web stub)
  | 'io'; // anything else; `detail` has the OS message
export class PlatformFsError extends Error {
  readonly name = 'PlatformFsError';
  constructor(readonly code: PlatformFsErrorCode, message?: string, readonly detail?: string, options?: ErrorOptions);
}
```

`code` is the stable contract. Messages are short English for logs; 8c maps codes to Tech Writer-reviewed UI text. `unsupported` was TypeScript-only; Rust's `FsErrorCode` had the other seven, and gained `unsupported` (last in wire order) for `recent_add`'s unstorable grants ([ADR 0022](0022-recent-files.md) As built (9c-2)). `packages/platform/src/fs-error-codes.json` lists both sets and is read by `fs.test.ts` and by `bp-fs`'s error tests (`include_str!`), so the two sides can't drift. `detail` can hold a local path or OS message: 8c must not send it anywhere that leaves the machine.

### 2. Atomic write, in Rust

The write is a Rust command, not JS: the webview has no fs access (§3), and fsync and rename semantics need native code. The logic lives in a **new crate `apps/desktop/src-tauri/crates/bp-fs`** with no Tauri dependency (std only), in a Cargo workspace with the app crate (`[workspace] members = [".", "crates/bp-fs"]`). `cargo test -p bp-fs` therefore needs no webview: it builds and runs on machines without webkit2gtk, and the app crate only wraps it.

`pub fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), FsError>`, calling `write_atomic_with(target, bytes, &WriteOptions { max_bytes, hooks, accept })`:

1. `bytes.len() > MAX_FILE_BYTES` (1 GiB, equal to `DEFAULT_LIMITS.maxFileBytes`, so BP never writes a file it refuses to open) gives `too_large` before anything touches the disk.
2. If `target` exists it must be a regular file after following symlinks (`fs::canonicalize`); a symlink is written through, so the link survives. The **real** target's parent is the working directory. Two refusals, both `permission_denied` before any temp file exists:
   - **Read-only target** (`permissions().readonly()`): refused on every OS. On Unix the rename would otherwise silently replace a `0444` file (renaming needs only directory write access), while Windows fails; one code means one thing everywhere. This holds when running as root too, because it reads the permission bits rather than calling `access(2)`.
   - **Symlink to another file type:** if `target` itself is a symlink and its real file has none of the extensions the granting dialog accepted (`accept`, stored with the grant, §3), the write is refused. The OS overwrite prompt names the link, so Save As over a planted `Untitled.bp -> ~/.bashrc` must not replace the dotfile. A link to an accepted file (`Real.bp`) is written through. A link swapped between this check and the rename is out of scope (the attacker would already need write access to the directory).
3. Create the temp file **in that same directory** (rename is atomic only within one file system): `.~bp-<pid>-<n>.tmp`, with `OpenOptions::create_new(true)` (O_EXCL) and, on Unix, `OpenOptionsExt::mode` set to the original's `mode & 0o777` (0o666 minus the umask for a new file), so a private `0600` document is never briefly readable by other users while it is written or if a crash leaves the temp behind; `n` from a process-wide counter, at most 16 attempts. The name avoids the target's base name, so long names can't exceed the 255-byte limit. The leading dot hides it on macOS and Linux.
4. `write_all`, then `sync_all` (Rust's std uses `F_FULLFSYNC` on macOS). On Unix, set the original's permission bits on the temp file again (the umask may have cleared some at creation), masked to `0o777` so setuid, setgid and sticky are never copied; a new file keeps the default mode (0o666 & umask).
5. `fs::rename(temp, target)`. On Unix this replaces atomically. On Windows, std uses `MoveFileExW(MOVEFILE_REPLACE_EXISTING)` (POSIX-semantics rename where available). Antivirus or indexers briefly holding the target cause `ERROR_ACCESS_DENIED`/`ERROR_SHARING_VIOLATION`, so on Windows the rename is retried 5 times with 20, 40, 80, 160 and 320 ms of backoff on errors 5, 32 and 33. When the retries run out, 32/33 (sharing and lock violations) give `in_use` and 5 (`ERROR_ACCESS_DENIED`, e.g. an ACL-protected target) gives `permission_denied`, never `in_use`. The retry loop takes the rename and the sleep as closures, so the policy is unit-tested on every OS. `ReplaceFileW` (keeps ACLs and alternate streams) is rejected: it has partial-failure modes that can leave the original renamed away.
6. On Unix, `File::open(parent)?.sync_all()` so the rename itself is durable. An error here is logged and **not** returned: the new content is complete and in place, and reporting a failed save would be wrong. Windows skips this step (NTFS journals the rename).
7. **Any failure before step 5 completes** drops a `TempGuard` that closes and deletes the temp file (best effort; it also runs on panic). The original is never opened for writing, so it is byte-identical after every failure.

Errors map from `io::Error`: `NotFound` → `not_found`, `PermissionDenied` and `EROFS` → `permission_denied`, ENOSPC/EDQUOT and Windows 39/112 → `no_space`, Windows 32/33 (sharing and lock violations) → `in_use` (matched on `raw_os_error`, since `ErrorKind::StorageFull` needs Rust 1.83 and the crate's `rust-version` was 1.77 at the time; [ADR 0021](0021-autosave-recovery.md) raises it to 1.89), and everything else → `io` with the OS message in `detail`. Two concurrent saves to one path are safe: each uses its own temp file and the last rename wins. 8c serializes saves anyway.

**Read:** `pub fn read_limited(path, max_bytes) -> Result<Vec<u8>, FsError>` first checks `fs::metadata(path).is_file()` **before opening** (opening a FIFO with no writer blocks forever; a device or FIFO gives `io`), checks the type and `len()` again on the open handle (`too_large`), then reads through `take(max_bytes + 1)` in case the file grows while being read.

**Failure injection:** `hooks: &dyn WriteHooks` is `pub(crate)`, with `fn at(&self, step: Step) -> io::Result<()>` called at `TempCreated`, `HalfWritten` (the data is written in two halves), `BeforeSync`, `BeforeRename` and `RenameFailed`. Production passes `NoHooks`. Only the crate's own `#[cfg(test)]` tests can inject, so release code has no test switch.

### 3. Dialogs and least privilege

Dialogs are shown **from Rust**, through `tauri-plugin-dialog`'s Rust API (`app.dialog().file()…blocking_pick_file()` / `blocking_save_file()`, parented to the main window, inside `async` commands so the main thread never blocks). The blocking work never runs on an async-runtime worker either: `fs_open_dialog`, `fs_save_dialog` and `fs_read` run their `FsService` call on `tauri::async_runtime::spawn_blocking`. `fs_write` borrows its body from the request, so moving it to `spawn_blocking` would copy up to 1 GiB; it uses `tokio::task::block_in_place` instead, which needs the multi-threaded tokio runtime Tauri uses by default. The JS package `@tauri-apps/plugin-dialog` is **not** added, and no `dialog:*` permission is granted. If JS called the dialog itself, Rust could not tell a path the user picked from a path the frontend made up.

Rust keeps a **grant table** in managed state, `Mutex<HashMap<u64, Grant>>` (the picked path plus the extensions its dialog accepted, for the symlink check in §2), in `bp-fs` as `Grants`. Only a dialog adds entries; ids come from a counter (they need not be secret, since the frontend can only use ids Rust gave it). The table lasts for the session and is never persisted. Grants are app-wide, which is fine with the single `main` window; scope them by window label when more webviews arrive (#53). #9 re-grants recent files from a list Rust stores itself, so the frontend still never supplies a path.

| Command (`#[tauri::command] async`) | Input                                             | Output                             |
| ----------------------------------- | ------------------------------------------------- | ---------------------------------- |
| `fs_open_dialog`                    | `accept`                                          | `{ id, name, path } \| null`       |
| `fs_save_dialog`                    | `suggestedName`, `accept`                         | `{ id, name, path } \| null`       |
| `fs_read`                           | `id`                                              | raw bytes (`tauri::ipc::Response`) |
| `fs_write`                          | raw body = file bytes; header `bp-grant-id: <id>` | `null`                             |

- **Bytes move as raw IPC bodies**, never JSON number arrays: `invoke('fs_write', data, { headers: { 'bp-grant-id': String(id) } })`, and the Rust side reads `tauri::ipc::Request::body()` as `InvokeBody::Raw`. The header and body are validated by the pure, table-tested `bp_fs::parse_write_request`: the header must be 1 to 20 ASCII digits fitting a `u64`, and any other body type gives `io` with the detail `raw IPC unavailable …`. A JSON number array is **not** accepted as a fallback: it only arrives when the `ipc:` custom protocol is broken (e.g. a CSP regression sends the IPC through `postMessage`), and a 1 GiB document as JSON numbers would be about 4 GiB of text. The explicit detail makes that failure diagnosable. `fs_read` returns `Response::new(bytes)`, which arrives in JS as an `ArrayBuffer`.
- An unknown `id`, or a missing or malformed `bp-grant-id` header, gives `not_granted`. Errors cross IPC as `{ code, message, detail? }`, and the adapter rebuilds `PlatformFsError`.
- **Suggested name:** it comes from the webview, so `save_dialog` sanitizes it before prefilling the dialog: path separators and control characters (including NUL) are dropped, whitespace is trimmed, the length is capped at 255 bytes on a character boundary, and an empty result becomes `Untitled`. The user still confirms the real path in the dialog; this is defence in depth.
- **Save dialog extension:** if the chosen path has none of the accepted extensions (GTK doesn't add one), Rust appends the first one. If that path already exists, Rust shows the dialog again with the new name filled in, so the OS overwrite prompt covers it.
- **Dialog seam:** commands call `bp_fs::FsService { grants, dialogs: &dyn DialogProvider }`. `DialogProvider { pick_open(&FileTypes) -> Option<PathBuf>; pick_save(name, &FileTypes) -> Option<PathBuf> }`. `lib.rs` implements it over `tauri-plugin-dialog` (about 30 lines). Tests use `StubDialogs`.
- **Capabilities:** `build.rs` switches to `tauri_build::try_build(Attributes::new().app_manifest(AppManifest::new().commands(&["fs_open_dialog", "fs_save_dialog", "fs_read", "fs_write"])))`, so app commands need an explicit grant. `capabilities/default.json` becomes exactly `["core:default", "allow-fs-open-dialog", "allow-fs-save-dialog", "allow-fs-read", "allow-fs-write"]`. **No `fs:*` or `dialog:*` permissions**, and `tauri-plugin-fs` is not registered. (The dialog plugin's habit of adding picked paths to the fs plugin's scope does nothing without the fs plugin: it happens only in the plugin's own JS commands, through `try_fs_scope()`, which returns `None` when the fs plugin isn't registered.) `build.rs` writes the generated permission files to `permissions/autogenerated/`; they are committed so the identifiers are reviewable. The CSP is unchanged: `ipc:` and `http://ipc.localhost` are already allowed.
- **Dependencies, exact pins:** Rust `tauri-plugin-dialog = "=2.9.0"` (MIT OR Apache-2.0), and `tempfile = "=3.27.0"` (MIT OR Apache-2.0) as a **dev-dependency** of `bp-fs` only. JS `@tauri-apps/api: "2.13.0"` (Apache-2.0 OR MIT, matching the `tauri` crate 2.13.0), in `packages/platform` only. The dialog plugin also pulls in `rfd` 0.18 (MIT), `tauri-plugin` and the `tauri-plugin-fs` crate (Apache-2.0 OR MIT; compiled in as a dependency of the dialog plugin, never registered); on Linux, rfd uses GTK 3 through the plugin's default `gtk3` feature (XDG portals are the non-default `xdg-portal` feature). All of them are listed in the PR with their licences. **New dependencies need Security review**, and `cargo deny`/licence output, or a `cargo tree` listing, is pasted into the PR.

### 4. Package boundaries and injection

```
packages/platform/src/fs.ts              FileHandle, FileType, PlatformFs, PlatformFsError(+Code)
packages/platform/src/platform.ts        Platform { kind, fs }
packages/platform/src/tauri/fs.ts         createTauriFs(invoke = core.invoke): the only @tauri-apps/api import
packages/platform/src/tauri/index.ts      createTauriPlatform()
packages/platform/src/web/index.ts        createWebPlatform(): fs methods reject 'unsupported' (8c replaces them)
apps/desktop/src-tauri/crates/bp-fs/      write_atomic, read_limited, Grants, FsService, DialogProvider, FsError
apps/desktop/src-tauri/src/lib.rs         plugin + commands + NativeDialogs (thin wrappers)
```

- `package.json` exports gain the subpaths `"./tauri"` and `"./web"`, so the web bundle never resolves `@tauri-apps/api`. `.` exports only types, `PlatformFsError` and `isPlatformKind`.
- **Injection:** `apps/desktop/src/main.tsx` renders `<App platform={createTauriPlatform()} />`, and `apps/web` does the same with `createWebPlatform()`. `@bp/ui` puts it in a `PlatformContext` (`usePlatform()`). Nothing in `ui` uses `fs` until 8c.
- **Enforced by lint** (`no-restricted-imports` in `.oxlintrc.json`, with per-directory overrides):
  - `@tauri-apps/*` and `@tauri-apps/**` (oxlint's `@tauri-apps/*` alone does not match deep imports such as `@tauri-apps/api/core`) are allowed only under `packages/platform/src/tauri/**`.
  - The adapters are concrete implementations, so `@bp/platform/tauri` (and deep paths) may be imported only by `apps/desktop/**`, and `@bp/platform/web` only by `apps/web/**`. Otherwise `ui` could import the Tauri adapter and pull Tauri into the web bundle without tripping the `@tauri-apps` rule.
  - Inside `packages/platform/src`, `tauri/**` and `web/**` can't import each other (`../web`, `../../web` and the reverse), and the interface files (`src/*.ts`) can't import `./tauri` or `./web`.
  - `ui` tests use `createFakePlatform()` (`packages/ui/src/testing/fake-platform.ts`) rather than an adapter.

### 5. Native smoke test: scope for this slice

Native OS dialogs can't be driven by WebDriver, and the tauri-driver setup (#62) doesn't exist yet. This slice tests the real disk path with the dialog layer stubbed:

- **`crates/bp-fs/tests/service.rs`** (`cargo test -p bp-fs`, real temp directories): `FsService` with `StubDialogs` saves bytes through `fs_save_dialog` → `write` to a real file, then `open_dialog` → `read` returns identical bytes. Also: cancel gives `None` and writes nothing; an unknown id gives `NotGranted`; writing an ungranted path is impossible through the API; Save As to a name without `.bp` appends it.
- **No runtime test hook is added now.** A switch that bypasses dialog grants is a security risk, and nothing would use it yet. The follow-up (#145) adds one behind a non-default cargo feature (`test-dialogs`, never enabled in release bundles).
- **Follow-up issue #145** (linked from #8 and #62): "Native smoke: tauri-driver Save → Open round trip on Windows and Linux CI", depending on #62's tauri-driver infrastructure. It should also watch `fs::canonicalize` on Windows, which can fail on some virtual and network file systems (`GetFinalPathNameByHandleW`).
- **Windows and macOS runs of `cargo test --workspace`** are tracked in #146. Until then, the Windows-only branches (the rename retry and the Windows error table) are covered on every OS by tests of the platform-independent retry loop and code mapping.

**#8 checkboxes this slice ticks:** "Atomic write: a simulated failure mid-write leaves the original file intact". **Not ticked:** "Native smoke". It stays open, partly covered by `service.rs`, until #145 lands.

## Tests (#62)

**Rust, `bp-fs` unit tests (`cargo test -p bp-fs`, `tempfile::tempdir`):**

- **Simulated failure mid-write (#8):** for each `Step` (`TempCreated`, `HalfWritten`, `BeforeSync`, `BeforeRename`, `RenameFailed`), with an existing target holding `b"original"`: the call returns an error, the target's bytes are still `b"original"`, and the directory holds only the target (no temp file left). The same cases with no existing target leave the directory empty.
- Success replaces the content. A read-only target gives `permission_denied` with no temp file (every OS, root included). Unix only: permission bits are preserved; setuid/setgid/sticky are not copied; with a `0600` original, the temp file has no group or other bits at `HalfWritten`; a symlinked target keeps its link; a link to a file without an accepted extension is refused, a link to `Real.BP` is written through. `too_large` (via `max_bytes: 8`) creates no temp file. A target that is a directory gives an error and leaves no temp file. A pre-existing `.~bp-<pid>-0.tmp` is skipped (O_EXCL), not overwritten. A read-only directory gives `permission_denied`: root ignores directory permissions, so as root this case prints `SKIPPED … running as root` and returns, and `BP_REQUIRE_NONROOT_TESTS=1` turns that skip into a failure (GitHub-hosted runners run as the non-root `runner` user).
- The Windows rename retry: fails 3 times then succeeds (sleeps 20, 40, 80); always 32/33 gives `in_use` and always 5 gives `permission_denied` after 6 attempts; other errors are not retried. Runs on every OS.
- `read_limited`: exact size passes; size + 1 gives `too_large`; a directory gives `io`; a FIFO gives `io` without blocking (Unix, `mkfifo`, 5 s timeout).
- `parse_write_request`: header table (valid, missing, empty, sign, whitespace, hex, overflow, non-ASCII digits) and a non-raw body.
- The error mapping is table-tested over `io::Error::from_raw_os_error`; scans assert no OS error maps to `too_large`, and only Windows 32/33 map to `in_use`. `FsErrorCode::ALL` matches `fs-error-codes.json`.

**Rust integration test:** `tests/service.rs` (§5), plus over-limit read (sparse file) and write (`too_large`), a read-only file, Save As over a planted link, and the sanitized suggested name.

**Vitest, `packages/platform/src/tauri/fs.test.ts`** (`invoke` injected as a `vi.fn`):

- Cancel gives `null` for open and Save As, and no `fs_write` call is made; a lazy `data` function is never called on cancel, is called after the dialog and before `fs_write`, and its rejection passes through with nothing written.
- Save As calls `fs_save_dialog`, then `fs_write` with the `Uint8Array` as the body and the grant-id header. It returns a handle with the right `name`, and a second `saveFile(handle)` skips the dialog.
- A `readFile` `ArrayBuffer` result becomes a `Uint8Array`.
- A Rust `{ code: 'no_space' }` rejection becomes `PlatformFsError` with `code === 'no_space'`. A failed `fs_write` during Save As rejects and returns no handle.
- A foreign handle object gives `not_granted` with no `invoke` (and no `data` call).
- Every `PlatformFsErrorCode` survives the rebuild; non-object rejections (string, number, `null`, `undefined`, `Error`) become `io`.

Also a test for the web stub (`unsupported`) and a `PlatformFsError` shape test.

CI's Rust job is in PR #140 and isn't merged. Until it is, the engineer runs `cargo fmt --check`, `cargo clippy --workspace --all-targets -- -D warnings` and `cargo test -p bp-fs` locally and pastes the output into the PR. (The app crate needs webkit2gtk to build on Linux; `bp-fs` doesn't.) PR #140 should run `cargo test --workspace` so `bp-fs` is covered once both land.

## Consequences and risks

- **The `lib.rs` wrappers and the real dialogs are untested** until the tauri-driver follow-up (#145), so they are kept thin on purpose: no logic beyond argument conversion; request parsing lives in `bp-fs`.
- **Memory:** a save holds the file bytes in JS and once more in Rust (up to 2 × 1 GiB at the limit). Streaming writes would need a chunked IPC protocol; that is deferred until the #55 save benchmark shows a need.
- **Windows:** retrying the rename handles short-lived locks only. A target held open by another app without `FILE_SHARE_DELETE` fails with `in_use`, and the original is kept. A read-only target is refused up front with `permission_denied`, the same as on Unix. ACLs and alternate data streams on the original are not carried over to the new file (accepted; same as most editors).
- **`window.alert`/`window.confirm` stop working in the desktop webview.** `tauri_plugin_dialog::init()` injects a script that routes them to its `message` command, which no capability allows. Nothing calls them today; prompts are DOM dialogs in `ui` instead ([ADR 0014](0014-web-fs-document-session.md)).
- **postMessage IPC fallback:** if the `ipc:` custom protocol stops working, every save fails with `io` (`raw IPC unavailable …`) rather than sending the document as JSON (§3).
- **Network and cloud-synced folders** may not honour fsync or atomic rename. BP still never truncates the original in place, which is the best we can do there.
- **A crash between steps 3 and 5** can leave a hidden `.~bp-*.tmp` file. Cleaning these up at startup belongs with crash recovery (#9).
