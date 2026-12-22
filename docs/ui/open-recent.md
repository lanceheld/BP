# File > Open Recent (issue #9, slice 9c)

What the user sees in the Open Recent submenu and after choosing a row. The panel, rows, states and keys are those of [app-menu.md](app-menu.md); the unsaved-changes and error dialogs are those of [document-dialogs.md](document-dialogs.md). Storage and platform access are ADR 0022's. User-facing name is **Blank Page**. No new tokens, CSS or icons. The Home screen list is #13.

We have no XD reference captures. Each XD claim below is marked:

- **Public source:** a [feature-request page on Adobe XD's UserVoice forum](https://adobexd.uservoice.com/forums/353007-adobe-xd-feature-requests/suggestions/39950800-remove-document-from-recently-used-list) says the whole list is cleared with File > Open Recent > **Clear Menu**, and that single entries can't be removed. Read through a page summary, not checked in XD, and it doesn't say which OS (Clear Menu is the usual macOS wording).
- **Recollection** or **judgment:** everything else. Section 10 lists what Lance should check.

## 1. Submenu contents

`File > Open Recent ▸`, between `Open…` and the separator, as in `MENU_BAR`.

With entries:

```
Checkout.bp
Landing page.bp
────────────
Clear Recent
```

Empty:

```
No Recent Files     (disabled)
────────────
Clear Recent        (disabled)
```

- The `Open Recent` row itself is always enabled and always opens, also when empty.
- **Order:** most recently used first.
- **Cap:** 10. The oldest drops off (judgment; 10 is the usual system default).
- **Clear label:** `Clear Menu` in the macOS structure (desktop macOS), `Clear Recent` everywhere else, including a browser on a Mac. The command id stays `file.clearRecent`, with a per-group label `{ mac: 'Clear Menu', other: 'Clear Recent' }`. Update `mac-menu.fixture.json`.
- No numbers, icons, check marks or shortcuts on any row. No per-entry remove button.

### 1.1 What gets listed

| Event                                                        | List                             |
| ------------------------------------------------------------ | -------------------------------- |
| Successful Open, or Open Recent                              | Add the file, or move it to top  |
| Successful Save or Save As to a file                         | Add the file, or move it to top  |
| Failed or cancelled Open or Save                             | No change                        |
| New, Close, Revert, restoring a recovery copy                | No change                        |
| Download-mode save, or open through the browser's file input | No change (it can't be reopened) |
| Clicking an entry that fails as in section 5 ("removed")     | Remove that entry                |

One file has one entry, however it was reached (same path on desktop, same file handle target on web). Save As adds the new file and keeps the old one. The list survives a restart or reload.

## 2. Labels and tooltips

- **Label:** the file name **with** `.bp`, as the app bar shows it, passed through `displayName()` and the 80-character middle shortening (document-dialogs.md section 6). File names are untrusted. Panel rows that still don't fit clip as in app-menu 6.
- **Same name twice (desktop):** every entry that shares its label with another gets its parent folder: `Checkout.bp — Mobile` (space, U+2014, space). If the parents match too, add folders from the right until they differ: `Checkout.bp — App/Mobile` (`\` on Windows). Folder names are cleaned like file names, and a long suffix is shortened so the label stays within the 200 characters the native menu accepts. Entries with a unique name show no folder.
- **Same name twice (web):** there are no paths, so the rows read the same and are told apart by order. No invented counter.
- **Tooltip (desktop):** every entry row has `title` = the full path, cleaned of control and bidi characters, not shortened, set whether or not the label is clipped.
- **Tooltip (web):** only the usual clipped-label `title` (the row's label, so a name over 80 characters shows in its shortened form).

## 3. Item ids, test ids, ARIA

| Row                     | Item id                | Test id                              |
| ----------------------- | ---------------------- | ------------------------------------ |
| `Open Recent` (parent)  | `file.openRecent`      | `app-menu-item-file.openRecent`      |
| Submenu panel           |                        | `app-menu-panel-file.openRecent`     |
| Entry, 0 is most recent | `file.openRecent.<n>`  | `app-menu-item-file.openRecent.<n>`  |
| `No Recent Files`       | `file.openRecent.none` | `app-menu-item-file.openRecent.none` |
| Clear                   | `file.clearRecent`     | `app-menu-item-file.clearRecent`     |

- Entries are `role="menuitem"` like any leaf. Names are text nodes inside `<bdi>` or a plain text node, never `innerHTML`.
- The panel's `aria-label` is `Open Recent`.
- A click must open the file whose label was on the row clicked. Ids are positions, so an id is resolved against the same list that produced the labels.
- **The rows don't change while the menu is open** (another tab changing the list shows at the next opening), so nothing moves under the pointer.
- The list is already in memory when the menu opens. Loading it on click would use up the user activation the browser needs for its permission prompt.

## 4. Keyboard and pointer

As app-menu sections 4 and 5, with no additions:

- Right Arrow, Enter or Space on `Open Recent` opens the submenu with focus on the first row (the most recent file, or `No Recent Files`).
- Up, Down, Home, End move and wrap. Left Arrow or Escape returns to `Open Recent`.
- Typeahead matches the start of the label (the file name).
- `No Recent Files` and a disabled Clear row are focusable and do nothing.
- No keyboard shortcuts, and no way to delete one entry from the menu.

While a file command is running, entries and Clear are disabled. While a dialog is open, the usual rule applies.

## 5. Choosing an entry

The menu closes, focus moves as for any command (app-menu 5), and then:

1. **The current document's own entry:** nothing happens. No prompt, no reload (recollection: XD brings an already open document forward). Revert to Saved is the way to reload.
2. **Web only, access:** if the browser no longer has permission, it shows its own prompt, straight from the click. It comes first, like the picker in File > Open. Dismissing or refusing that prompt cancels silently: no dialog, and **the entry stays**.
3. **Unsaved changes:** the same dialog and rules as File > Open (document-dialogs.md section 2, `before: 'open'`). The existing line `Blank Page will then open the file you chose.` stays. Cancel changes nothing, including the list order.
4. **Read and open:** as File > Open. The app bar and title show the name, the file is attached (Save writes to it), and the entry moves to the top. There is no success message.

A Save chosen in step 3 that fails aborts the open, as in File > Open. An entry is never removed because a save failed.

### 5.1 Failures

The existing error dialog (document-dialogs.md section 4): title `Can't open the file`, message from the Open column of sections 5.1 and 5.2, then `Your current document wasn't changed.`, one `OK` button.

| Failure                                                                                 | Entry   |
| --------------------------------------------------------------------------------------- | ------- |
| `not_found` (moved, renamed, deleted, drive absent)                                     | Removed |
| `permission_denied`, `not_granted`                                                      | Removed |
| Anything else (`in_use`, `io`, `too_large`, any format error including `newer_version`) | Kept    |

**Exception (accepted for #194):** a `permission_denied` thrown by the browser's permission request itself (on the web, a request made without a user activation) keeps the entry, and the dialog has no `It has been removed from Open Recent.` line. That is the app's failure, not the file's (ADR 0022 section 4).

When the entry is removed, the dialog gets a third paragraph, test id `error-dialog-recent`:

`It has been removed from Open Recent.`

So a missing file reads:

> **Can't open the file**
> This file couldn't be found. It may have been moved or deleted.
> Your current document wasn't changed.
> It has been removed from Open Recent.

The entry is removed when the dialog opens, not when OK is pressed. String key: `ERROR_RECENT_REMOVED`. On screen, apostrophes are curly.

## 6. Clear Recent

- Empties the list at once. No confirmation (no file is touched) and no message.
- The menu closes; focus follows app-menu 5.
- The open document is unaffected, and its next successful save lists it again.
- Disabled when the list is empty.

## 7. Web

- Reopening needs the File System Access API (Chromium desktop browsers on HTTPS or localhost). Such a browser behaves as above, without paths.
- Elsewhere (Firefox, Safari) nothing is ever listed, so the submenu shows the empty state. The disabled `No Recent Files` row has `title` = `This browser can't reopen files. Use Open instead.` (`RECENT.unsupportedHint`). No dialog, toast or banner.

## 8. Desktop and the native menu bar

- The macOS menu bar shows the same rows, order, labels, separator and disabled states as section 1, with `Clear Menu`. No tooltips there (the menu API has none).
- The bar must be rebuilt or updated when the list changes, including at launch. A change in the number of rows rebuilds the bar (ADR 0022 section 6).
- While the bar is catching up with a changed list, a click on a row whose entry may differ from the label shown does nothing (ADR 0022, As built 9c-2).
- A `&` in a file name must show as `&`. Tauri's menu text reads it as a mnemonic marker, so Rust escapes it (not checked on a Mac).
- The Windows and Linux in-app menu is the panel above, with paths.
- Files opened on desktop are not added to the OS's own recent lists (Dock, Jump List) in this slice.

## 9. Tests

**Unit and render (Vitest):** order, move to top, cap of 10, no duplicates; the table in 1.1; labels (shortening, cleaning, same-name folders including equal parents); `title` with a path; empty state rows and hint; `Clear Menu` only in the macOS structure; each row of 5.1 (removed or kept, third paragraph); refused permission is silent and keeps the entry; choosing the current document does nothing; rows frozen while open; keys of section 4.

**E2E (Playwright, web build), "File > Open Recent lists and opens recent files".** `?os=windows`, with the `pickers` helper of `e2e/support/pickers.ts` (OPFS handles; in each project where that helper works, verify WebKit and Firefox). "Open the submenu" means click `app-menu-button`, then `app-menu-item-file`, then `app-menu-item-file.openRecent`.

Setup: add artboard `Alpha`, Save (writes `Untitled.bp`), copy its bytes in OPFS to `alpha.bp`; add artboard `Beta`, Save, copy to `beta.bp`. Choose `app-menu-item-file.clearRecent`, run `file.new`, open `alpha.bp`, then `beta.bp` through File > Open.

1. Open the submenu: the panel has `aria-label="Open Recent"`; `file.openRecent.0` has the text `beta.bp`, `.1` is `alpha.bp`, `.2` doesn't exist; Clear is enabled and reads `Clear Recent`.
2. Click `.1`: the menu closes; `doc-title` is `alpha.bp`; the artboards are `['Alpha']`; `state().edited` is false. Reopen: `.0` is `alpha.bp`, `.1` is `beta.bp`.
3. Reload, reopen: the same two rows in the same order.
4. Unsaved changes: add an artboard, click `.1` (`beta.bp`): `unsaved-dialog` shows. `unsaved-cancel`: document unchanged, order unchanged. Again, `unsaved-discard`: artboards are `['Alpha', 'Beta']`.
5. Current document: with `beta.bp` open and edited, click `file.openRecent.0`: no dialog, the edit is still there.
6. Missing file: remove `alpha.bp` from OPFS, discard the edit with `file.revert` and `revert-confirm`, click `alpha.bp`'s row: `error-dialog-title` is `Can’t open the file`, `error-dialog-message` says it couldn't be found, `error-dialog-recent` is `It has been removed from Open Recent.`. OK; reopen: only `beta.bp`.
7. Clear: click `app-menu-item-file.clearRecent`; reopen: `file.openRecent.none` reads `No Recent Files` with `aria-disabled="true"`, Clear has `aria-disabled="true"`, no `.0`. Reload: still empty.

**E2E, empty state** (all three browsers, `downloads` helper): in a fresh context the submenu shows the two disabled rows and the hint `title`; clicking either leaves the menu open. After a download-mode Save it is still empty.

**E2E, keyboard:** from a focused `app-menu-item-file.openRecent`, Right Arrow focuses `.0`; Left Arrow returns to the parent.

## 10. Lance to check against XD

- Is it `Clear Menu` on macOS, and what is it on Windows? Does XD's Windows menu have Open Recent at all?
- How many files XD lists.
- Extension shown or hidden; how two files with one name are told apart; any full path or tooltip.
- What an empty list looks like (we add `No Recent Files`; XD may show only a disabled clear row).
- What XD does for a missing file: message, and whether the entry stays.
- We remove an entry on `permission_denied`. If that loses files that are only temporarily unreadable (network or cloud-synced folders), keep it instead.
- Whether choosing the document that is already open does anything.

## 11. As built (9c-2)

Differences from, and details added to, the sections above. Not checked on macOS or Windows.

- **Folder suffix:** every row in a group of equal labels gets the same number of folders (the fewest that makes them all differ). Folders with nothing visible are left out. The suffix is at most 60 characters and loses its end.
- **Long names:** in the in-app menu the panel's CSS clipping can hide the suffix (and the native bar has no clipping). The desktop path `title` still tells the rows apart for pointer users.
- **Reserved characters (differs from section 2):** desktop labels and path titles are cleaned like recovered names, so `< > : " | ? * \` in a file name are dropped there, and a name without `.bp` gains it. The app bar shows such a name unchanged. To be fixed in a follow-up.
