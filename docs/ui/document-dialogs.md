# Document dialogs, app-bar name and edited marker (issue #8, slice 8d)

Look, wording and interaction spec for the dialogs and indicators around New, Open, Save, Save As, Revert and Close. Written in our own words for issue #8 slice 8d. The behavior behind it is [ADR 0014](../adr/0014-web-fs-document-session.md); the shell it sits in is [shell-layout.md](shell-layout.md). User-facing name is **Blank Page**; the text below never says "BP". Components use `var(--bp-*)` tokens only.

We have no XD reference captures. Nothing here claims to match XD; "Lance to check" items are listed in section 14.

Strings are hard-coded English for now and move to the catalog with i18n (#54). Apostrophes and quotes in the strings below are written straight (`'`) for easy copying; what the user sees uses curly quotes (`’`, `“ ”`) everywhere.

## 1. Shared dialog frame

- A native `<dialog>` opened with `showModal()` (ADR 0015 section 2), centered in the window (not in the canvas area). The browser draws the backdrop: `dialog::backdrop { background: var(--bp-color-backdrop) }`, covering the whole window including the app bar. There is no custom backdrop element and no `z-index` (the top layer sits above everything, including the toast). Custom properties reach `::backdrop` through the dialog in current browsers (Chrome 122, Firefox 120, Safari 17.4, MDN data, unchecked); engineer to verify the backdrop color shows in the three e2e browsers.
- Dialog box: reset the UA styles (`border: 0; padding: 0`), width `--bp-size-dialog-width` (400px), `max-width: calc(100vw - 2 * var(--bp-space-5))`, `max-height: calc(100vh - 2 * var(--bp-space-6))`, background `--bp-color-chrome-raised`, radius `--bp-radius-lg`, shadow `--bp-shadow-dialog`, `box-sizing: border-box`.
- Layout: header, body, footer.
  - Header: padding 24px 24px 8px (`--bp-space-6`, `--bp-space-3`). Title is an `<h2>`, 14px semibold (`--bp-font-size-body`, `--bp-font-weight-semibold`), line height 20px, `--bp-color-text-primary`. No close (X) button and no icon: the choice is in the footer, and a second way out would be a second Cancel.
  - Body: padding 0 24px 16px. 14/20 regular, `--bp-color-text-primary`; secondary lines 12/16 `--bp-color-text-secondary`. Paragraphs 8px apart. `overflow-y: auto`, so a long message scrolls and the header and footer stay put. `overflow-wrap: anywhere` so an unbroken file name wraps.
  - Footer: padding 8px 24px 24px, flex, gap 8px (`--bp-space-3`), `flex-wrap: wrap`. Button order is in sections 2 and 3.
- Buttons: height `--bp-size-dialog-button-height` (32px), min-width `--bp-size-dialog-button-min-width` (80px), horizontal padding 16px, radius `--bp-radius-md`, 14px semibold, one line. Three kinds:

| Kind                | Rest                                                                                                                                   | Hover                          | Pressed                          | Used for                            |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | -------------------------------- | ----------------------------------- |
| Primary             | fill `--bp-color-accent`, text `--bp-color-text-on-accent`                                                                             | fill `--bp-color-accent-hover` | fill `--bp-color-accent-hover`   | the default, safe choice (Save, OK) |
| Secondary           | fill `--bp-color-chrome-raised`, 1px `--bp-color-border-control` border, text `--bp-color-text-primary`                                | fill `--bp-color-chrome-hover` | fill `--bp-color-chrome-pressed` | Cancel                              |
| Destructive         | secondary shape with 1px `--bp-color-danger` border and text `--bp-color-danger`, used where the destructive choice is not the default | fill `--bp-color-chrome-hover` | fill `--bp-color-chrome-pressed` | Don't save                          |
| Destructive, filled | fill `--bp-color-danger`, text `--bp-color-text-on-accent`                                                                             | fill `--bp-color-danger-hover` | fill `--bp-color-danger-hover`   | Revert                              |

- Focus ring on every button: `outline: var(--bp-focus-ring)` with `outline-offset: var(--bp-focus-ring-offset)`, `:focus-visible` only. Initial focus counts as keyboard focus, so the ring shows on the initially focused button when the dialog opens from the keyboard and when it opens from a pointer click too (set it with `focus({ focusVisible: true })` or an explicit `data-initial-focus` rule, because a programmatic focus after a mouse click would otherwise hide it).
- The destructive choice is never told apart by color alone: its label says what it does ("Don't save", "Revert") and the body says what is lost.
- Entry: the dialog and its `::backdrop` fade in over `--bp-duration-fade` (120ms), opacity only. No exit animation: the prompt promise must resolve inside the click or key handler (ADR 0014 section 3, ADR 0015 section 2), and the dialog closes right after. `prefers-reduced-motion: reduce`: no fade.

### 1.1 Behavior shared by all three dialogs

- **Roles:** `role="alertdialog"` on the `<dialog>` (`aria-modal` is implied by `showModal()`), `aria-labelledby` the title's id, `aria-describedby` the id of a wrapper around the body paragraphs. An alert dialog is right here: each asks for an immediate decision or reports a failure, so screen readers read the title and body when it opens.
- **Modality:** `showModal()` makes the rest of the page inert (no `inert` attribute needed). Shortcuts and commands do nothing while it is open (ADR 0015 section 3: `run` returns at once).
- **Focus trap:** the browser keeps focus inside the dialog; Tab and Shift+Tab cycle through its buttons. Browsers may let Tab step out to their own interface (address bar) from a modal dialog; that is the platform's behavior and is accepted. No sentinel elements.
- **Initial focus:** the safe default button, named in each section, marked with `autofocus` so it is focused when `showModal()` runs (not after the fade).
- **Return focus:** `showModal()`/`close()` return focus to the element that had it before the dialog opened. If that element is gone or hidden when the dialog closes (a menu that has closed, or a document replaced), focus goes to the canvas area `main` (it is `tabindex="0"`). The Open picker comes first (section 7), so the element is the one focused when the prompt opens.
- **Esc:** the native `cancel` event, with `preventDefault()` and then the same answer as the Cancel button (or OK for the error dialog). It works wherever focus is inside the dialog.
- **Enter and Space:** activate the focused button (native button behavior). There is no extra "default button" binding on Enter, so Enter is always what the focus ring shows. Because initial focus is on the default button, a bare Enter picks it.
- **Key repeat:** a held Enter or Space never answers a dialog. A repeated keydown (`event.repeat`) on a dialog button is ignored, and the Space release counts only if the press started in the dialog. So the Enter that ran New (still held when the prompt opens) cannot press the focused Save. The same rule holds in the menu: a held Enter or Space on a row or on the menu button does nothing (one command per key press).
- **Backdrop click:** does nothing (a native modal dialog doesn't close on it; don't add a handler). A stray click must not lose work or cancel a choice.
- **Pointer:** buttons resolve on `click`. The prompt promise resolves inside that handler.
- **One at a time:** the dialog controller allows one request at a time (ADR 0015 section 2), and the session refuses a second operation while busy, so two dialogs never stack. The error dialog opens after the prompt that preceded it has closed.

## 2. Unsaved-changes dialog (before New, Open, Close)

Shown when the session calls `prompts.unsavedChanges({ name, before })` with an edited document. The name is `displayName(state.name)` (section 6).

**Title:** `Save your changes?`

**Body**, three parts:

1. `“<bdi>{name}</bdi>” has changes that haven't been saved. If you don't save them, they will be lost.`
2. What happens next, by `before`:
   - `new`: `Blank Page will then create a new document.`
   - `open`: `Blank Page will then open the file you chose.`
   - `close`, on the web: `Blank Page will then close this document.` (the tab stays open and shows a blank document)
   - `close`, on the desktop (`platform.kind` is `tauri`): `Blank Page will then close.` The window closes and the app ends with it (ADR 0016 section 3).
3. Download mode only (section 8: when `savesByDownload` is true for the document's handle): a 12/16 secondary line, `Your browser can't save over files, so Blank Page downloads a copy instead.`

An untitled document uses the name `Untitled`: `“Untitled” has changes that haven't been saved...`. Pressing Save on it shows the Save dialog (Save As). The button label depends only on download mode (section 8), not on whether the document has a file.

**Buttons and result:**

| Button     | Label                                     | Kind                                | Result      |
| ---------- | ----------------------------------------- | ----------------------------------- | ----------- |
| Save       | `Save` (download mode: `Download a copy`) | Primary                             | `'save'`    |
| Don't save | `Don't save`                              | Destructive (outlined, danger text) | `'discard'` |
| Cancel     | `Cancel`                                  | Secondary                           | `'cancel'`  |

**Button order.** DOM order equals visual order, so Tab order follows what the user sees.

- **macOS:** `Don't save` at the left edge (footer `justify-content: space-between`, with `Don't save` alone on the left), then on the right `Cancel`, `Save` (Save last, rightmost). Tab order: Don't save, Cancel, Save.
- **Windows and Linux:** right-aligned, `Save`, `Don't save`, `Cancel` (left to right). Tab order: Save, Don't save, Cancel. Linux follows Windows because the desktop build is one codebase and the web build can't know the desktop's convention; Lance to check.
- Platform from `currentOs()` (so `?os=` works in dev and e2e).

**Default and focus:** Save is the default and has initial focus (Enter saves). Esc = Cancel. Cancel always leaves the document, history, handle and edited state as they were.

**Download mode:** the Save button reads `Download a copy` so the user is never told something was saved when it was handed to the browser as a download (#149 S6). It runs the same session Save.

## 3. Revert confirmation

Shown when the session calls `prompts.confirmRevert({ name })`. Revert is available only when the document has a file and is edited.

**Title:** `Revert to the last saved version?`

**Body:**

1. `This discards all changes you've made to “<bdi>{name}</bdi>” since it was last saved.`
2. `It also clears the undo history, and it can't be undone.` (14/20 regular; "can't be undone" is not bold, because the title and the red button already carry the weight and bold body text reads as shouting.)

**Buttons:**

| Button | Label    | Kind                | Result  |
| ------ | -------- | ------------------- | ------- |
| Revert | `Revert` | Destructive, filled | `true`  |
| Cancel | `Cancel` | Secondary           | `false` |

- **Default and focus:** Cancel has initial focus, so a bare Enter keeps the work. This is the opposite of the unsaved-changes dialog, on purpose: the safe action is the one that discards nothing, and Revert is irreversible. Esc = Cancel.
- **Order:** macOS: `Cancel`, `Revert` (right-aligned, Revert rightmost). Windows and Linux: `Revert`, `Cancel`. Tab order follows the visual order; initial focus is on Cancel in both.
- In download mode the text is the same: the last saved version is the last downloaded copy held in memory.

## 4. Error dialog

Shown after a session result `failed`, for open, save and revert. A cancelled operation shows nothing. A `refused` result shows nothing (the commands are disabled while busy; a refused call from a shortcut is silently ignored).

**Layout:** the shared frame, one button.

- **Title** by operation: `Can't open the file`, `Can't save the file`, `Can't revert the file`.
- **Body:** paragraph 1 is the message from the tables in section 5 (one or two sentences, sentence case, ends with a period); paragraph 2 is the work-state line from section 5.3 (14/20, regular). The dialog does not name the file: the session's results carry no file name, and ADR 0015 section 4 keeps them that way, so the wording above is the only wording (the dialog request's optional `name` stays unused).
- **Unexpected internal error** (a bug, not a `failed` result; ADR 0015 section 4), the same for every command. It claims nothing about the file, because nothing is known about it:
  - Title: `Something went wrong`
  - Paragraph 1: `Blank Page ran into a problem and couldn't finish. Try again.`
  - Paragraph 2: `If you have unsaved changes, they may not have been saved. If you can still see your work, use Save As to keep a copy before you continue.`
- **Button:** one primary `OK`, initial focus. Enter, Space and Esc all close it. Return focus per section 1.1.
- No technical details, error codes or stack in the dialog. The code and `detail` are logged (never `cause`, ADR 0014 "Deferred", ADR 0015 section 4).

### 4.1 Native dialog: the window can't ask (desktop)

Closing the desktop window shows the unsaved-changes dialog (section 2, `before: 'close'`). If the page doesn't answer within 5 seconds, because it hangs or a save is stuck, the app shows a dialog of the operating system instead ([ADR 0016](../adr/0016-window-close.md) section 1). Its text lives in Rust (`CLOSE_*` in `apps/desktop/src-tauri/src/lib.rs`), not in `strings.ts`.

- **Title:** `Blank Page isn’t responding`
- **Message:** `Blank Page is busy or isn’t responding. You can keep waiting, or close it now and lose any changes that haven’t been saved.`
- **Buttons, in this order:** `Keep waiting` (default), `Close without saving`, `Cancel`. Only `Close without saving` closes the window, and only an exact match on its label counts. `Keep waiting` and `Cancel` are equivalent: both keep the window. Esc and closing the dialog also keep it. The next close attempt asks again.
- **Why three buttons:** with two, Linux reports a dismissed dialog like the second button, so the destructive action can't be second. A harmless first button (the default: Return on Linux focuses it) and a harmless third (what dismissal maps to) make both Return and Esc safe. The system decides the look.

On macOS, the app menu's Quit item is labeled `Quit Blank Page` (Cmd+Q). It closes the window, so an edited document gets the unsaved-changes dialog first (ADR 0016 section 5). The label is in Rust, like the dialog text above.

## 5. Error messages

Wording rules: plain, no blame, say what happened, then what can be done; sentence case; end with a period; "Blank Page", never "BP"; no "zip", "entry", "manifest", "schema".

### 5.1 Format errors (`BpFormatErrorCode`)

Opening and reverting both read a file, so they share one text (a revert says "this file" too). Saving can only fail with the codes `writeBp` throws (`missing_resource`, `unsupported_resource`, `too_large`); any other format code during a save is a bug and falls back to the generic save message (`io`, section 5.2). The opening texts for the format codes are the Tech Writer's suggestions from the PR #142 review, unchanged.

| Code                      | Open and revert                                                                                     | Save                                                                                                         |
| ------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `not_a_bp_file`           | This isn't a Blank Page file.                                                                       | (not thrown on save; generic)                                                                                |
| `corrupt`                 | This file is damaged and can't be opened.                                                           | (generic)                                                                                                    |
| `newer_version`           | This file was made with a newer version of Blank Page. Update Blank Page to open it.                | (generic)                                                                                                    |
| `too_large`               | This file is too large to open.                                                                     | This document is too large to save. Remove some large images, videos or other items and try again.           |
| `unexpected_entry`        | This file has unexpected contents and can't be opened. It may have been changed by another program. | (generic)                                                                                                    |
| `duplicate_entry`         | This file has unexpected contents and can't be opened. It may have been changed by another program. | (generic)                                                                                                    |
| `unsupported_compression` | This file uses a format that Blank Page can't read.                                                 | (generic)                                                                                                    |
| `missing_resource`        | This file is missing an image, video, animation or font that it needs.                              | This document refers to an image, video, animation or font that Blank Page can't find, so it can't be saved. |
| `unsupported_resource`    | This file contains an image, video, animation or font in a format that Blank Page can't read.       | This document contains an image, video, animation or font in a format that Blank Page can't save.            |
| `resource_mismatch`       | This file contains an image, video, animation or font that is damaged.                              | (generic)                                                                                                    |
| `invalid_document`        | This file is damaged and can't be opened.                                                           | (generic)                                                                                                    |

For a revert, "can't be opened" is still the right verb for the user: Blank Page reopens the file.

### 5.2 Platform errors (`PlatformFsErrorCode`)

"(generic)" for save means: `Something went wrong while saving the file. Try again, or use Save As to choose another location.`

| Code                | Open                                                                                                         | Save and Save As                                                                                                                                                      | Revert                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `not_granted`       | Blank Page can't get access to this file. Try choosing it again.                                             | Blank Page no longer has access to this file. Use Save As to choose where to save.                                                                                    | Blank Page no longer has access to this file. Use Save As to save your changes somewhere else.                              |
| `not_found`         | This file couldn't be found. It may have been moved or deleted.                                              | The place you're saving to couldn't be found. It may have been moved or deleted. Use Save As to choose another location.                                              | This file couldn't be found. It may have been moved or deleted. Use Save As to save your changes somewhere else.            |
| `permission_denied` | Blank Page doesn't have permission to open this file.                                                        | Blank Page doesn't have permission to save to this file. If your browser asked for permission, choose Allow and try again, or use Save As to choose another location. | Blank Page doesn't have permission to read this file.                                                                       |
| `no_space`          | Something went wrong while opening the file. Try again, or choose another file. (not expected; generic open) | There isn't enough space to save this file. Free up some space or choose another location, then try again.                                                            | Something went wrong while reading the file. Try again. (not expected; generic revert)                                      |
| `in_use`            | This file is in use by another program. Close it there and try again.                                        | This file is in use by another program, so Blank Page can't save to it. Close it there and try again, or use Save As.                                                 | This file is in use by another program. Close it there and try again.                                                       |
| `too_large`         | This file is too large to open.                                                                              | This document is too large to save. Remove some large images, videos or other items and try again.                                                                    | This file is too large to open.                                                                                             |
| `unsupported`       | Blank Page can't open files on this system.                                                                  | Blank Page can't save files on this system.                                                                                                                           | Blank Page can't read files on this system.                                                                                 |
| `io`                | Something went wrong while opening the file. Try again, or choose another file.                              | Something went wrong while saving the file. Try again, or use Save As to choose another location.                                                                     | Something went wrong while reading the file. Try again. If the file was changed since you opened it, open it again instead. |

Notes:

- `permission_denied` on the web also covers a missing user activation (the browser refused to show the picker). The Save text's "try again" covers it: a second click has an activation.
- `in_use` is the web lock error and the desktop sharing violation. The text doesn't say "locked".
- A save that fails inside the Open prompt (`during: 'save'`) uses the Save column and the title `Can't save the file`, plus the extra line in section 5.3.

### 5.3 Work-state line (paragraph 2)

Always say what state the user's work is in. The session guarantees it (ADR 0014 section 4).

| Situation                                                                                      | Line                                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Open fails (pick, read or parse)                                                               | `Your current document wasn't changed.`                                                                                                                              |
| Save fails inside the Open, New or Close prompt (`during: 'save'`), except in the next row     | `Your changes are still in Blank Page and haven't been saved. Nothing was opened, created or closed.`                                                                |
| The same, for an untitled document on the web with File System Access (the save was a Save As) | `Your changes are still in Blank Page and haven't been saved. Nothing was opened, created or closed. If you chose an existing file to replace, it may now be empty.` |
| Save fails to an existing file (desktop, or web with a file handle; atomic write)              | `Your changes are still in Blank Page and haven't been saved. The file on disk wasn't changed.`                                                                      |
| Save As fails, desktop                                                                         | `Your changes are still in Blank Page and haven't been saved.`                                                                                                       |
| Save As fails, web with File System Access                                                     | `Your changes are still in Blank Page and haven't been saved. If you chose an existing file to replace, it may now be empty.`                                        |
| Save fails in download mode                                                                    | `Your changes are still in Blank Page and haven't been saved.` (no file claim; the download didn't happen)                                                           |
| Revert fails                                                                                   | `Your document wasn't changed. Your unsaved changes and undo history are still there.`                                                                               |

After a failed Save As the document keeps showing the edited marker (ADR 0014 section 4), which is consistent with these lines.

## 6. File names are untrusted (#149 S2)

Every place a file name appears (app bar, dialogs, toast, error dialog, tab title) uses a **display name**, computed once from `state.name` and never written back to the handle.

1. Replace line breaks and tabs (including U+2028 and U+2029), and the braille blank U+2800, which looks like a space, with a space. Remove control characters (`\p{Cc}`), default-ignorable characters (`\p{DI}`, which covers the bidi controls, zero-width characters, U+2060 and U+FEFF) and U+FFF9 to U+FFFB, but keep U+200C, U+200D, U+FE0E and U+FE0F (needed by Persian, Indic scripts and emoji). The exact pattern is in ADR 0015 section 5; `displayName()` lives in `ui` (`display-name.ts`) and is deliberately separate from the web adapter's `sanitizeName`, which also drops characters that are legal in file names.
2. Collapse runs of spaces to one, trim. Empty result, or one with only spaces, joiners and variation selectors, becomes `Untitled`.
3. For dialogs and toasts only, shorten a name longer than 80 characters (counted in code points) to the first 50, `…`, the last 29, so the extension survives; the app bar truncates with CSS instead (section 9).

In HTML the name is always rendered inside `<bdi>`, as text (React text node, never `innerHTML`), so right-to-left text can't reorder the characters around it. Quotes and the edited marker sit outside the `<bdi>`. The tab title uses the same display name but can't contain markup. With the bidi controls gone, a name can't force a direction, but a name that starts with a right-to-left letter (Hebrew, Arabic) can still make the browser draw the title right to left, with ` - Blank Page` and the marker in other places than usual. That is accepted: U+2068 and U+2069 around the name would prevent it in text that supports them, but we can't check how each browser's tabs and each system's window titles draw them.

## 7. Open: pick first, then ask

ADR 0014 section 4 picks the file before asking about unsaved changes. **Confirmed.** Reasons:

- Browsers allow the file picker only right after a click or key press. Asking first would use that up, and the picker after the prompt would fail (`SecurityError`), which would be a worse experience than any ordering preference.
- Cancelling the picker costs no prompt, so the user who changes their mind loses nothing.
- The question is concrete: the body says `Blank Page will then open the file you chose.`, and Cancel there simply abandons the pick.
- The cost, that a user who answers Cancel has picked a file for nothing, is small and the same file is one click away.

The prompt can't name the picked file (the prompt info has only the document's name, ADR 0015 section 4), so the generic sentence is the only one. This order is forced by the browser, so it is not a place to match XD.

## 8. Download mode: a save is a copy (#149 S6)

**Detect:** `fs.savesByDownload(handle)` (ADR 0015 section 5), asked about the document's current handle (`null` when untitled) before the prompt is shown. True means "download mode" for that save; false (File System Access, desktop) is "in place" mode.

In download mode the page can hand a file to the browser but can't tell whether the user kept it (a sandboxed frame without `allow-downloads` drops it silently). So the UI never says "saved":

1. **Unsaved-changes prompt:** the Save button reads `Download a copy` and a secondary line explains it (section 2).
2. **After every successful save, a toast** (section 8.1): `Downloaded a copy of “<bdi>{name}</bdi>”.`
3. **The first save in a session** adds a second sentence to the same toast: `Your browser saves files as downloads. Look in your Downloads folder.` (It does not claim the file is there.)
4. The edited marker clears after the download is handed over, because the session marks it saved (ADR 0014 section 5). No other "Saved" text appears anywhere in the UI, in any mode.
5. Menu item names stay `Save` and `Save As`, because they are commands, not claims. Lance to decide whether download mode should rename them (`Download a copy`); we recommend leaving them.

### 8.1 Toast (status message)

One slot, bottom center of the window, `position: fixed`, bottom `--bp-space-5` (16px) from the window edge, `z-index: var(--bp-z-toast)`. It never takes focus and has no buttons.

- Surface `--bp-color-toast`, text `--bp-color-text-on-toast` (14.0:1), 14/20, padding 8px 16px, radius `--bp-radius-md`, shadow `--bp-shadow-toast`, `max-width: var(--bp-size-toast-max-width)` (480px) and `max-width: calc(100vw - 2 * var(--bp-space-5))`, text wraps.
- `role="status"` on a persistent live region (`aria-live="polite"`, `aria-atomic="true"`), present in the DOM before the first message so the first one is announced. Never `alert`.
- Visible for 5 seconds (first save of a session: 8 seconds). Pausing: while the pointer is over it the timer pauses. A click dismisses it. A new message replaces the old one (no stacking). No fade out under `prefers-reduced-motion: reduce`; otherwise fade out over `--bp-duration-fade`. It fades in with the same duration.
- A dialog in the top layer covers it, so its timer stops while a dialog is open and starts again in full when the dialog closes; otherwise the message could expire unseen. A toast due while a dialog is open stays in the DOM and shows as soon as the dialog closes; a save started from a prompt finishes after the prompt closes, so it is the usual case.
- It is not used for File System Access or desktop saves: the edited marker disappearing is the confirmation, and a toast on every Cmd+S would be noise. It is the "unobtrusive on every save" surface for download mode only.

## 9. App-bar document name and edited marker

Changes the center zone of the app bar (shell-layout.md section 2.2).

**Structure.** The existing `data-testid="doc-title"` element becomes `<span role="group" aria-label="Document name" class="bp-doc-title" data-edited="true|false">` (the `role="group"` makes the label valid and stops it hiding the contents from screen readers; `aria-label` on a plain span is not allowed). Inside, in this order:

```
<bdi class="bp-doc-stem">Landing page v3 final</bdi><bdi class="bp-doc-ext">.bp</bdi><span class="bp-doc-marker" aria-hidden="true"></span><span class="bp-visually-hidden">, edited</span>
```

- The name is split at its last extension: a final `.` plus up to 8 characters without spaces, only when something precedes the dot. `Landing.bp` is stem `Landing`, ext `.bp`. `Untitled` has no extension. No extension: the whole name is the stem. (Case is kept: `LANDING.BP`.)
- The marker span and the hidden ", edited" text exist only when edited. A clean document's text content is exactly the display name (`Untitled`), so the existing assertions hold.
- `title` attribute: the full display name, plus ` (edited)` when edited, so a truncated name can be read on hover.

**Layout.** `display: inline-flex; align-items: center; max-width: var(--bp-size-doc-title-max-width)` (40vw, 384px at the 960px minimum window); font 14/20 regular (`--bp-font-size-app-bar`), `--bp-color-text-primary`. The stem is `min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis`; extension, marker and nothing else are `flex: none`. So a long name shortens in the middle of the title (`Landing page v3 fi….bp •`) and the extension and marker stay visible. The title is centered by the existing `1fr auto 1fr` grid.

**Marker.**

- macOS: a filled circle, `--bp-size-edited-dot` (6px), `border-radius: var(--bp-radius-round)`, fill `--bp-color-text-secondary` (6.3:1 on chrome, over the 3:1 needed for a graphic), `margin-inline-start: var(--bp-space-3)` (8px), vertically centered. Placed after the name and extension.
- Windows and Linux: a text asterisk `*`, 14/20, `--bp-color-text-secondary`, `margin-inline-start: var(--bp-space-2)` (4px), after the name and extension. (An asterisk is a plain character; `aria-hidden` and the hidden text cover assistive tech.)
- Hover: none (the title is not interactive). No animation when it appears or goes (a state change, not an event).
- Accessible text: the marker is `aria-hidden`; screen readers read `Landing.bp, edited` (the hidden `, edited`). It is not announced as a live change on every keystroke; the app bar is not a live region.

**Test hooks:** `data-testid="doc-title"` stays on the group; the marker is `data-testid="doc-edited-marker"`; `data-edited` is `true` or `false` (always present).

**Browser tab and desktop window title** (`document.title`, and the native window title on desktop):

| State               | Title                                      |
| ------------------- | ------------------------------------------ |
| clean, untitled     | `Blank Page` (the smoke test expects this) |
| clean, with a file  | `{name} - Blank Page`                      |
| edited, untitled    | `{marker} Untitled - Blank Page`           |
| edited, with a file | `{marker} {name} - Blank Page`             |

`{marker}` is `•` (U+2022) on macOS and `*` on Windows and Linux, at the start, because tabs cut off the end of a long title and the marker would be lost there. `{name}` is the display name (section 6). A clean untitled document keeps the plain app name; a clean `Untitled` with no file is the only case where the name is dropped.

## 10. Busy state

What the user sees while an operation runs:

- **Prompts and OS pickers** are their own feedback; the page shows nothing extra.
- **Commands:** while the session is `busy`, File menu items (New, Open, Save, Save As, Revert, Close) are `aria-disabled="true"` and the shortcuts are ignored. They are disabled, not hidden, with the standard disabled treatment (`--bp-color-text-disabled`). Editing the canvas stays possible: the session handles edits made during a save (ADR 0014 section 4).
- **No busy indicator in this slice.** The "Opening…", "Saving…" and "Reverting…" status pill is deferred to #81 (ADR 0015 section 5): until parsing and zipping move off the UI thread they block it, so a pill would appear late or not at all. The `--bp-size-busy-spinner` token was removed; the pill's design (delay, minimum display time, reduced motion) is to be specified again with #81.
- Consequence to accept: while a very large file is read or written, the page is frozen without feedback, and the OS picker or the browser's download UI is the only sign of activity.
- The cursor stays the normal cursor. The `progress` cursor is not used: the canvas keeps working.
- `beforeunload` while `edited` or `busy` is the browser's own prompt (not styled by us, no text of ours is shown).

## 11. Contrast (WCAG AA, computed)

Computed with the WCAG relative-luminance formula from the token values.

| Pair                                                                     | Ratio  | Needs                                      | Pass                                                                  |
| ------------------------------------------------------------------------ | ------ | ------------------------------------------ | --------------------------------------------------------------------- |
| text-primary `#2c2c2c` on dialog white                                   | 14.0:1 | 4.5                                        | yes                                                                   |
| text-secondary `#5a5a5a` on dialog white                                 | 6.9:1  | 4.5                                        | yes                                                                   |
| text-on-accent white on accent `#1473e6` (primary button, 14px semibold) | 4.5:1  | 4.5                                        | yes (just; the existing shell rule applies: semibold, 14px or larger) |
| white on accent-hover `#0d66d0`                                          | 5.5:1  | 4.5                                        | yes                                                                   |
| danger `#b81f27` text on dialog white                                    | 6.4:1  | 4.5                                        | yes                                                                   |
| danger text on hover fill `#e8e8e8`                                      | 5.3:1  | 4.5                                        | yes                                                                   |
| danger text on pressed fill `#dcdcdc`                                    | 4.7:1  | 4.5                                        | yes                                                                   |
| white on danger fill `#b81f27` (Revert)                                  | 6.4:1  | 4.5                                        | yes                                                                   |
| white on danger-hover `#9e1a21`                                          | 8.0:1  | 4.5                                        | yes                                                                   |
| danger `#b81f27` on chrome `#f5f5f5`                                     | 5.9:1  | 4.5                                        | yes (not used on chrome in this spec; recorded for later)             |
| border-control `#8a8a8a` on dialog white (secondary button border)       | 3.5:1  | 3 (UI)                                     | yes                                                                   |
| danger border on dialog white                                            | 6.4:1  | 3 (UI)                                     | yes                                                                   |
| focus ring accent `#1473e6` on dialog white                              | 4.5:1  | 3 (UI)                                     | yes                                                                   |
| toast text white on toast `#2c2c2c`                                      | 14.0:1 | 4.5                                        | yes                                                                   |
| edited dot or asterisk, text-secondary on chrome                         | 6.3:1  | 3 (graphic) and 4.5 (the asterisk is text) | yes                                                                   |
| dialog white against backdrop (backdrop 45% black over white)            | 3.4:1  | 3 (UI edge)                                | yes                                                                   |
| dialog white against backdrop over chrome `#f5f5f5`                      | 3.6:1  | 3 (UI edge)                                | yes                                                                   |

Known weak spot: accent text on the `#e8e8e8` hover fill is 4.48:1 (just under 4.5), so no accent-colored text sits on a hover fill here. The primary button's hover keeps its own accent fill.

## 12. Minimum window size, motion

- At the 960x600 minimum the dialog is still 400px wide (`max-width` only matters in a narrower browser window), max height 552px. A message that is long, or a 200% zoom, scrolls inside the body; the footer buttons stay visible; narrow footers wrap with order kept. Below 960px the web page scrolls (shell-layout.md section 4) but the dialog and toast are `position: fixed` and stay in the viewport.
- The toast max width is 480px and it is never wider than the viewport minus 32px.
- App-bar title at 960px: max 384px, stem ellipsis as in section 9. The side columns of the `1fr auto 1fr` grid are each (960 - 16 - title) / 2, so with a 384px title each side has 280px; the left zone (menu button plus three tabs) needs roughly 300px on Windows and Linux, so a very long name there may push the grid wider than the window. Engineer: give the title `min-width: 0` and let the stem shrink first; **verify at 960px with a 100-character name on Windows and Linux** (unverified here, no browser run).
- Reduced motion: dialogs and the toast have no animation (sections 1 and 8.1). Nothing in this spec moves except those two.

## 13. Test ids and strings to catalog

Test ids: `unsaved-dialog`, `unsaved-save`, `unsaved-discard`, `unsaved-cancel`; `revert-dialog`, `revert-confirm`, `revert-cancel`; `error-dialog`, `error-dialog-ok`, `error-dialog-title`, `error-dialog-message`, `error-dialog-state`; `toast` (the live region), `doc-title`, `doc-edited-marker`. The dialogs use the roles above, so tests can also use `getByRole('alertdialog')` and button names.

Strings for the catalog (#54): every quoted string in sections 2 to 5 and 8 (section 4.1's are in Rust), the title format in section 9, `Document name`, and the desktop line `Blank Page will then close.` (`UNSAVED.next.closeWindow`, shown when `platform.kind` is `tauri`; section 2).

## 14. Needs Lance to check against XD

- Button order on macOS and on Linux (we use the macOS and Windows platform conventions; XD's own dialog layout is unverified).
- Whether XD's unsaved-changes dialog names the file in the title or body, and its exact verbs ("Don't save" versus another label).
- Edited-marker placement (after the name, before or after the extension) and glyph on each OS, and whether the name in the app bar shows the extension at all.
- Tab and window title format.
- Dialog width (400px), button height (32px), backdrop darkness, radius.
- Whether Revert is in XD's File menu, its label, and whether XD asks to confirm.
- Linux: whether the asterisk or the dot is right.

## 15. Settled with the Architect (ADR 0015)

- Native `<dialog>` with `showModal()` and `::backdrop`; no `inert` attribute, no backdrop element.
- No `fileName` or `target` on results or prompts; the generic wording is final.
- `PlatformFs.savesByDownload(handle)` is the download flag (needs Security review and an ARCHITECTURE.md update, per ADR 0015).
- `displayName()` in `ui`, not shared with `sanitizeName`.
- The native window title is a copy of `document.title` (ADR 0016 section 6).
- The busy pill waits for #81.

Still for the Engineer: `Workspace` needs an `edited` prop and the doc-title structure in section 9 (the existing unit test that expects `aria-label="Document name"` keeps passing); a `.bp-visually-hidden` utility class in `styles.css` (the UI/UX persona's scope is the theme tokens); check the `::backdrop` token and the 960px long-name layout noted above.
