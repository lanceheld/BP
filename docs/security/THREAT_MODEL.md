# BP threat model

Maintained by the Security persona (issue #63). This file records what BP protects, who it protects it from, where the
trust boundaries are, and which risks are accepted on purpose. It grows one area at a time: each section names the ADRs
and issues it is based on, and the open findings that still apply to it.

Status: started with the recent files store (#198 item 6, PR #201). The `.bp` load pipeline section is still to be
written (#85); until then, the open findings for it are #81 to #84.

## 1. Assets

- **The user's files:** documents they open and save, and every other file their account can read or write. A bug that
  lets a page or a document reach a file the user didn't choose is the worst case for a local-only app.
- **The user's work in progress:** unsaved edits and their recovery copies (ADR 0021).
- **What BP knows about the user's disk:** the names and folders of files they opened recently (§4). Not secret, but
  private, and it shouldn't leave the machine.
- **The integrity of the app:** its code, its updates (#57) and the machine it runs on.

## 2. Adversaries

| Adversary                       | What they can do                                                                                                                                                                                                                                    |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Author of a hostile file**    | Gets the user to open a `.bp` (or, later, an imported file) they made. Controls every byte of it. The main attack surface.                                                                                                                          |
| **Hijacked page**               | Code running in BP's webview with BP's permissions, after a bug in the page (an injection through a document, a compromised dependency, later a plugin, #53). On desktop it can call every Tauri command the capability allows, with any arguments. |
| **Same-origin code on the web** | Anything else served from the web build's origin, or a browser extension with access to it. Can read and write the origin's IndexedDB.                                                                                                              |
| **Local user or malware**       | Can already read and write the user's files. Out of scope, except that BP must not make things worse (for example, by following a link planted in a folder the user opens, ADR 0013 §2, or by writing app data where other accounts can read it).   |

## 3. Trust boundaries

| Boundary                     | Rule                                                                                                                                                                                                                     | Based on       |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------- |
| Document bytes → `io`        | Untrusted: size-limited and validated before anything is built from them.                                                                                                                                                | ADR 0012, #85  |
| Page → Rust (Tauri IPC)      | The page is treated as possibly hijacked. It never names a path: files are reached by grant ids that only native dialogs shown in Rust (and the recent files store, §4) create. Every argument is bounded and validated. | ADR 0013, 0018 |
| Rust → page                  | Replies are validated in `@bp/platform` like any other untrusted record before the UI uses them.                                                                                                                         | ADR 0021, 0022 |
| App data on disk → Rust      | Stored files (recovery copies, `recent.txt`) are untrusted input: read with a size cap, parsed strictly, a bad record skipped.                                                                                           | ADR 0021, 0022 |
| Browser storage → page (web) | IndexedDB records are untrusted: validated on read, a bad record deleted.                                                                                                                                                | ADR 0021, 0022 |
| Capability and CSP           | Least privilege in `apps/desktop/src-tauri/capabilities/default.json` (no `core:default`, `fs:*` or `dialog:*`); CSP in `tauri.conf.json` with `script-src 'self' 'wasm-unsafe-eval'` and no remote origins.             | ADR 0013, #156 |

## 4. Recent files (ADR 0022)

File → Open Recent lists up to ten files and reopens one with a click. The web build and the desktop build keep the list
in different places, with different risks.

### 4.1 Web build: file handles in IndexedDB

- **What is stored:** database `bp-recent`, store `files`, records `{ id, v, name, openedAt, handle }`, where `handle` is
  a `FileSystemFileHandle` (Chromium only). No paths: the browser doesn't give them out.
- **Reopening asks the browser.** `open` calls `queryPermission` and then `requestPermission({ mode: 'read' })`, which
  needs a user activation and may show the browser's prompt. A stored handle gives no access by itself; write access is
  asked for separately on Save (ADR 0014 §5).
- **Records are untrusted** (same-origin code can write them): each one is validated on read (version, id pattern,
  finite time, name of at most 255 units through `cleanRecoveredName`, a handle with the expected methods) and deleted
  if it fails. Structured clone can't store functions, so only a real `FileSystemFileHandle` passes the handle check.
- **Privacy:** file names sit in the origin's storage next to the recovery copies, until Clear Recent or the user clears
  site data.
- **Open:** #198 item 1 (`getAll()` with no count lets same-origin code make every list slow; impact is that origin only)
  and item 2 (an optional `instanceof FileSystemFileHandle` check).

### 4.2 Desktop build: `recent.txt` and the `recent_*` commands

**The store.** `bp_fs::RecentStore`, file `app_local_data_dir()/recent.txt` (local, not roaming). One header line
`bp-recent 1`, then one line per entry: id, time, the extensions the granting dialog accepted, and the absolute path,
percent-encoded. The folder is created `0700` on Unix. The file is read and written only if it is a regular file, not
a link (a planted link can't redirect the write or the read), read with `read_limited` at 64 KiB and written with
`write_atomic`.

**Parsing is strict** (the file is untrusted input; another program or a damaged disk may have written it). A line is
skipped, never an error, unless: the id is `^[0-9a-f-]{1,64}$`; the time is 1 to 16 digits and at most 8.64e15; there
are 1 to 16 extensions of 1 to 16 ASCII letters and digits; every `%` is followed by two hex digits; there is no raw
control byte; the decoded bytes are UTF-8; and the decoded path is absolute, has a file name, is at most 4,096 bytes and
has **no control character, NUL included**. So no malformed or NUL-carrying path ever reaches `fs::metadata` or
`File::open`. Later duplicates of an id or a path are skipped, and at most ten entries are kept. Table tests,
deterministic fuzzing of random lines and damaged files, and a round trip of random paths cover it
(`crates/bp-fs/src/recent.rs`).

**The five commands** (all in the capability, `allow-recent-*`):

| Command         | Page sends  | Rule                                                                                                                                           |
| --------------- | ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `recent_list`   | nothing     | Returns `{ id, name, location, openedAt }`. The extensions stay in Rust.                                                                       |
| `recent_add`    | a grant id  | Copies the path and extensions of a grant that already exists in this session. An unknown grant is `not_granted`. The page never sends a path. |
| `recent_open`   | an entry id | A malformed or unknown id is `not_found`. Otherwise checks the path (below) and creates a **new read and write grant**.                        |
| `recent_remove` | an entry id | Removes it. Never touches the file it names.                                                                                                   |
| `recent_clear`  | nothing     | Empties the list.                                                                                                                              |

**Why the page can't name a path.** `Grants::insert` is crate-private: only the native dialogs and `RecentStore::open`
create grants, and `RecentStore::open` only uses paths that `recent_add` copied from a dialog's grant. So the set of
paths a page can ever reach is exactly the set the user picked in a native dialog, in this session or an earlier one.

**ADR 0013 §2's checks still apply to a reopened file.** The stored entry keeps the extensions its dialog accepted, and
the new grant carries them, so `fs_write` refuses a symlink whose real target has none of them, as for any dialog
grant. `recent_open` also checks before granting: the path must be a regular file now (else `not_found`), and if it has
become a link to a file with none of the extensions, it is `permission_denied`. A grant with no valid extension is
**not recorded at all**, because an empty list turns the symlink check off (#147); the store can't be used to keep such
a grant across sessions.

**Accepted risk: reopening without a prompt.** `recent_open` gives the page read **and** write grants, with no user
gesture and no prompt, to up to ten files the user picked in a native dialog in **earlier** sessions. Before the store,
a hijacked page could reach only files picked in the current session. Accepted because:

- this is how desktop apps' Open Recent behaves (it asks nothing), and asking each time would make the feature useless;
- the page sends only an entry id, never a path; the paths are those a native dialog granted; and the list holds at most
  ten;
- a reopened grant goes through the same checks as a dialog's (extension-bound symlink check on write, size limit on
  read and write);
- the web build still asks again through the browser's `requestPermission`.

Related: a hijacked page can also call `recent_add` with any grant of the current session, so it can turn a file the
user picked once into one it can reopen in later sessions. That stays inside the same bound (files the user picked in a
dialog, at most ten). Clear Recent revokes all of it; removing an entry revokes that one.

**Clicks on the macOS bar open the row they showed** (#198 item 4). Open Recent rows have position ids, and the list
can change while a new bar is on its way to the OS. `native-menu.ts` resolves a click on `file.openRecent.<n>` only if
position `n` is the same entry in the last list Rust confirmed and in every list sent since; otherwise the click opens
nothing. `show` resolves only once Rust has the nodes: a failed `menu_update` resends the whole bar with `menu_set`,
and if that fails too the native bar stops answering and the page falls back to the hamburger menu (ADR 0018 §3 and
§7). At worst a click opens nothing, never a different file.

**Labels and `location`.** Names and folders come from disk. Labels are cleaned (`visibleText`, as `displayName`:
invisible and bidi characters removed) and bounded: a name of at most 80 characters plus a folder suffix of at most 60,
under the 200 characters Rust's menu accepts, so a long path can't break the bar. `createTauriRecent` validates every
DTO from Rust (id pattern, a time a `Date` holds, a name of at most 255 units through `cleanRecoveredName`, a location
of at most 4,096 units) and drops bad ones and duplicate ids.

**Privacy.** `recent.txt` holds full paths in the user's local app data folder, readable only by the user on Unix (the
folder is `0700`). The paths never leave the machine. The errors the commands return carry the OS error text, not the entry's path (the
page gets the path anyway, from the grant `recent_open` returns).

**Two app instances** share the file: each change re-reads it under a lock before writing, and the last write wins. A
lost update costs one entry, never a corrupt file (the write is atomic).

## 5. Open findings by area

| Area             | Issues                  |
| ---------------- | ----------------------- |
| `.bp` loading    | #81, #82, #83, #84, #85 |
| Desktop file IPC | #147                    |
| Recent files     | #198 items 1 and 2      |
| Recovery         | #190, #192              |
| Native menu bar  | #166                    |
| Renderer         | #101, #111, #115, #118  |
| Process and CI   | #68, #94, #186          |
