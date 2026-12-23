# Recovery prompt (issue #9, slices 9a and 9b)

Look, wording and interaction spec for the dialog that offers to restore unsaved work at launch. It builds on [document-dialogs.md](document-dialogs.md): the same `DialogFrame`, button kinds, tokens, focus ring, fade, reduced motion and `<bdi>` name handling. Only the differences are listed here. No new tokens, CSS or icons. User-facing name is **Blank Page**.

XD offers to recover documents after a crash. We have no XD reference captures, so layout and wording here are our own; open points are in section 8.

## 1. When it appears

- At launch (starting the desktop app, or loading or reloading the web page), when a recovery copy holds unsaved work that no running window or tab owns. This covers a crash, a forced quit and a reload that dropped unsaved changes.
- **Web and desktop** behave the same. On desktop, recovery copies are `.bp` files in the app's local data folder (ADR 0021, 9b).
- The normal shell renders first, with the blank `Untitled` document; the dialog opens **over** it with the standard backdrop. No splash screen or separate window. With the Home screen (#13), Home is what the dialog opens over: see [home-screen.md](home-screen.md) section 2.
- The blank document takes no edits until the check has finished and the prompt is answered. Autosave must not overwrite or delete the offered copy before then.
- One dialog per launch. If there are several copies (web tabs), offer the newest and leave the others for later launches.
- No copy: nothing is shown.
- A copy exists only while there is unsaved work. Delete it after a successful save, and when the user chooses `Don't save` in the unsaved-changes dialog. Otherwise work the user dropped on purpose is offered again.

## 2. Content

**Title:** `Restore your unsaved work?`

**Body:**

1. `“<bdi>{name}</bdi>” had unsaved changes when Blank Page last closed or reloaded. A recovery copy was made {when}.`
2. `If you discard it, the recovery copy is deleted for good. Files you saved aren't changed.`

`{name}` is `shortDisplayName` of the snapshot's document name (`Untitled` if never saved). The copy is untrusted input, like a file name from disk.

`{when}` is computed once, when the dialog opens, from the time of the last successful snapshot write:

| Age of the copy                   | `{when}`                               |
| --------------------------------- | -------------------------------------- |
| under 1 minute (or in the future) | `less than a minute ago`               |
| 1 to 59 minutes                   | `1 minute ago` / `{count} minutes ago` |
| older, same calendar day          | `today at {time}`                      |
| previous calendar day             | `yesterday at {time}`                  |
| earlier                           | `on {date} at {time}`                  |

`{time}` is `Intl.DateTimeFormat(undefined, { timeStyle: 'short' })`; `{date}` uses `{ dateStyle: 'medium' }`. Wrap `{when}` in `<time datetime="<ISO 8601>">`.

## 3. Buttons and keyboard

| Button  | Label     | Kind                                | Result                   |
| ------- | --------- | ----------------------------------- | ------------------------ |
| Restore | `Restore` | Primary, initial focus              | open the recovery copy   |
| Discard | `Discard` | Destructive (outlined, danger text) | delete the recovery copy |

- **Order** (DOM = visual = Tab order). macOS: `Discard` alone at the left edge, `Restore` at the right. Windows and Linux: right-aligned, `Restore`, `Discard`.
- **Return / Space:** activate the focused button, so a bare Return restores. Held keys are ignored (`DialogFrame` already does this).
- **Esc: same as Restore.** Esc never discards. Restoring loses nothing: the document can still be closed with `Don't save`. A separate "Not now" would leave a copy that the next autosave could overwrite. The browser closing the dialog on its own (`onDismiss`) also restores.
- Backdrop click does nothing. There is no close (X) button and no second confirmation for Discard.
- Shortcuts and menu commands do nothing while the dialog is open.
- Closing the window or quitting while it is open **closes the app and keeps the copy**, so it is offered again. The close button must not look dead.

## 4. After the choice

**Restore**

- The document is replaced by the copy, with its resources. The dialog closes, and focus goes to the canvas `main`.
- App bar and window title show its name with the edited marker (document-dialogs.md section 9). It stays edited until saved.
- Undo history is empty; view resets to 100% with no pan.
- The original file is not re-attached in slice 9a: Save always behaves as Save As with the restored name suggested, and Revert is disabled. Re-attaching the file may come with 9c.
- Restore itself never writes to the user's file. The recovery copy is kept until a save succeeds or the user chooses `Don't save`.
- No success message: the restored content and name are the confirmation.

**Discard**

- The recovery copy is deleted. The dialog closes, the blank `Untitled` document stays (not edited), and focus goes to `main`.

## 5. Unreadable copy

Copies are checked and decoded at launch, before any prompt. A damaged or invalid one is deleted, there is no error dialog, the recovery dialog never appears for it, and the blank document stays. There are two cases:

- The stored record itself is invalid (wrong version, name, time, type or length): it is deleted **silently**, and the next copy is considered.
- The record is sound but its `.bp` content can't be read: it is deleted, and the existing status toast (document-dialogs.md section 8.1, `runtime.showMessage`) says `Blank Page couldn't restore your unsaved work. The recovery copy was damaged and has been removed.`

Also:

- A copy made by a newer version of Blank Page is **not** damaged: keep it, don't overwrite it, show nothing.
- If recovery storage itself can't be read, show nothing and delete nothing.
- If a copy can't be **written** (storage full or unavailable), show the toast `RECOVERY.writeFailed` once per launch or load, never a dialog, and keep trying.
- Log the error code and detail only, never the document's content or `cause`.

## 6. Accessibility

- `role="alertdialog"`, `aria-labelledby` the title, `aria-describedby` the body wrapper (both paragraphs), as in the other dialogs.
- Visible button text is the accessible name; no extra `aria-label`.
- Discard is told apart by its label and the body text, not only by color. Contrast is covered by document-dialogs.md section 11.
- The toast uses the existing `role="status"` live region.

## 7. Test ids and strings

Test ids: `recovery-dialog`, `recovery-restore`, `recovery-discard`, `recovery-time` (the `<time>` element). The unreadable message appears in `toast`.

New entries in `strings.ts` (catalog with #54). On screen, apostrophes and quotes are curly.

| Key                          | English                                                                                                  |
| ---------------------------- | -------------------------------------------------------------------------------------------------------- |
| `RECOVERY.title`             | `Restore your unsaved work?`                                                                             |
| `RECOVERY.body`              | `“{name}” had unsaved changes when Blank Page last closed or reloaded. A recovery copy was made {when}.` |
| `RECOVERY.warning`           | `If you discard it, the recovery copy is deleted for good. Files you saved aren't changed.`              |
| `RECOVERY.restore`           | `Restore`                                                                                                |
| `RECOVERY.discard`           | `Discard`                                                                                                |
| `RECOVERY.unreadable`        | `Blank Page couldn't restore your unsaved work. The recovery copy was damaged and has been removed.`     |
| `RECOVERY.writeFailed`       | `Blank Page can't make recovery copies right now. Save your work to keep it.`                            |
| `RECOVERY.when.underAMinute` | `less than a minute ago`                                                                                 |
| `RECOVERY.when.oneMinute`    | `1 minute ago`                                                                                           |
| `RECOVERY.when.minutes`      | `{count} minutes ago`                                                                                    |
| `RECOVERY.when.today`        | `today at {time}`                                                                                        |
| `RECOVERY.when.yesterday`    | `yesterday at {time}`                                                                                    |
| `RECOVERY.when.earlier`      | `on {date} at {time}`                                                                                    |

E2E: set the clock (Playwright `page.clock`) before asserting the `{when}` text. A reload with unsaved changes first raises the browser's `beforeunload` box, which the test must accept.

## 8. Needs Lance to check against XD

- Whether XD asks at all, or reopens recovered documents on its own.
- Its button labels and order, and whether it names the document and the time.
- Whether XD has a "later" choice that keeps the copy.
