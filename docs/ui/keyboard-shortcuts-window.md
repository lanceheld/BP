# Keyboard Shortcuts window (issue #12, slice 12d)

Look and interaction spec for the window that `help.shortcuts` opens (Help > `Keyboard Shortcuts…`). It is a local, read-only reference built from the keymap ([ADR 0020](../adr/0020-keymap.md)). XD's Help item opens an online page instead (recollection), so there is no XD window to match: the design below is ours. It reuses the frame and behavior of [document-dialogs.md](document-dialogs.md) section 1. User-facing name is **Blank Page**. Components use `var(--bp-*)` tokens only.

## 1. Opening and closing

- `help.shortcuts` becomes a built command, enabled unless a dialog is open (the general `isEnabled` rule) or a file command is running (`busy`). A running command may need the dialog slot for a prompt or an error, so the window must not take it then.
- It works from the hamburger and the macOS menu bar. It has no key (none is in the keymap).
- It uses the existing dialog slot: a new request kind (`shortcuts`) in the dialog controller, rendered by `DocumentDialogs`. It therefore gets the same rules as every dialog: commands are disabled, native menu items are disabled, an in-app menu closes, and the toast timer pauses.
- **Already open:** nothing happens and nothing stacks. The page is inert, the native item is disabled, and `runCommand` returns false.
- **Close** with the `Close` button or Esc. A backdrop click does nothing, as in the other dialogs.
- **Window close (desktop):** a close request while this window is open first dismisses it, then runs the normal Close flow, including the unsaved-changes prompt. Without this, `closeRequested` returns early because a dialog is open, and the title-bar close button looks dead. This window holds no decision, so dismissing it loses nothing. Other dialogs keep their current behavior.
- **Return focus:** as document-dialogs section 1.1. Focus goes back to the element that had it, or to the canvas area `main` if that element is gone. From the hamburger, that is the menu button (keyboard) or `main` (pointer), per [app-menu.md](app-menu.md) section 5.

## 2. Frame and layout

The shared frame of document-dialogs section 1 (native `<dialog>` with `showModal()`, backdrop, radius, shadow, fade, reduced motion, header and footer padding), with these differences:

| Property | Value                                                                                                           |
| -------- | --------------------------------------------------------------------------------------------------------------- |
| Width    | new token `--bp-size-shortcuts-dialog-width: 480px`, same `max-width` as other dialogs                          |
| Height   | content height up to the frame's `max-height` (552px at the 960x600 minimum). Only the body scrolls, vertically |
| Title    | `Keyboard Shortcuts`, `<h2>`, the frame's title style                                                           |
| Footer   | one primary `Close` button, right-aligned on every OS. No X button                                              |

The body is one column of groups. Each group is a heading and a table with two columns.

- **Group heading:** `<h3>`, panel-heading type (`--bp-font-size-panel-heading`, `--bp-line-height-panel-heading`, weight 600, `--bp-letter-spacing-panel-heading`), `--bp-color-text-secondary`. Padding `--bp-space-4` above (none above the first) and `--bp-space-2` below. A 1px `--bp-color-separator` line under it. Not sticky.
- **Row:** minimum height `--bp-size-menu-row-height` (28px), body type 14/20, no hover, pressed or selected state. Nothing in a row is clickable, and the cursor stays the default.
- **Command column:** flexible, `--bp-color-text-primary`, left-aligned, wraps if needed (no ellipsis).
- **Shortcut column:** right-aligned, `--bp-color-text-secondary`, `white-space: nowrap`, at least `--bp-size-menu-shortcut-gap` (24px) from the label. Use `<kbd>` with the inherited font and no key-cap box, so it reads like a menu shortcut.
- Contrast on the white surface: primary 14.0:1, secondary 6.9:1.

## 3. Content

Generated at render time from `bindings(os)` and `APP_COMMANDS`. No second list of keys and no hand-typed shortcut.

- **Platform:** `currentOs()`, so `?os=` works and a browser on a Mac shows Mac labels. Windows and Linux share one keymap.
- **Rows:** one per command that has a primary binding on this OS. Commands without one are omitted, and so are empty groups. Keys that are not in the keymap (system keys such as Cmd+Q, the Alt+F4 hint, pointer modifiers, Space to pan) are not listed.
- **Shortcut:** `formatKeys(shortcutFor(id, os), os)`, the menus' formatter. Primary key only, as in menus.
- **Groups**, by command id prefix, in this order: `Tools` (`tool.`), `File`, `Edit`, `Object`, `View` (includes modes, zoom, guides and panels), `Window`, `Help` (only Windows and Linux have a bound Help command, F1). A bound prefix with no heading must fail a test.
- **Order in a group:** the order of `APP_COMMANDS`.
- **Labels** are stable: they never depend on the document, selection or open panel.
  - Start from the command's menu label and drop a trailing `…`.
  - A command in a submenu of a top-level menu (from `MENU_BAR`) is prefixed with the submenu's name: `Align: Left`, `Path: Add`, `Export: Batch`, `Distribute: Horizontally`, `Scroll Group: Horizontal`.
  - Overrides for labels that depend on state or are unclear alone: `Undo`, `Redo`, `Show / Hide Layers Panel`, `Show / Hide Assets Panel`, `Zoom to 100%`, `Zoom to 200%`.
- **Planned commands** that have a key are listed, because menus show their keys too. After the label, on the same line when it fits, add `Not yet available` in small type (12/16), `--bp-color-text-secondary`. Don't use the disabled gray: this is text to read, not a disabled control. The marker goes away by itself when the command is built.

## 4. Search field

**Left out.** The list is about 80 rows under clear headings, and filtering would add an input, an empty state, a result announcement and key rules of its own. A browser's find still works where the browser offers it (Mod+F is not bound). Add it later if Lance or QA finds scanning too slow.

## 5. Keyboard and accessibility

- `role="dialog"` (not `alertdialog`: nothing needs a decision), `aria-labelledby` the title. `showModal()` supplies modality and the focus trap.
- The scrolling body is `tabindex="0"`, `role="region"`, `aria-label="Shortcut list"`, and it has **initial focus**, so arrows, Page Up and Down, Home, End and Space scroll at once. Tab moves to `Close`, and Tab again returns to the body.
- Focus ring on the body: `var(--bp-focus-ring)` with `--bp-focus-ring-offset-inset`, `:focus-visible`. `Close` uses the dialog button styles, and the frame's held-key guard (a repeated Enter or Space never presses it).
- Each group is a `<table aria-labelledby>` its `<h3>`, with a visually hidden header row (`Command`, `Shortcut`). The label cell is `<th scope="row">`.
- Screen readers may skip or misread symbols such as `⇧⌘` and `'`. The visible shortcut is `aria-hidden`, and a visually hidden span spells it out: `Command Shift S` (mac), `Control Shift S` (others), with `Option` or `Alt`, and names for punctuation and arrows (`Left Bracket`, `Quote`, `Up Arrow`).

**Bound keys while it is open** follow the slice 12c rule ([app-menu.md](app-menu.md) section 9), with no exception for this window:

- Mod, Ctrl and Alt chords, Delete, Backspace and F1 to F12 are prevented and run nothing. File keys are prevented too.
- Cut, Copy and Paste are left alone, so selected text in the list can be copied.
- Menu keys (the bare tool letters now; Escape and the arrows once bound) are left to the dialog. So Esc closes it and the arrows scroll it, and no tool changes.

## 6. Test ids and strings

Test ids: `shortcuts-dialog`, `shortcuts-list` (the scrolling body), `shortcuts-group-<prefix>`, `shortcuts-row-<command id>`, `shortcuts-close`.

Strings for the catalog (#54), hard-coded English for now: the title, `Close`, `Shortcut list`, `Command`, `Shortcut`, `Not yet available`, the group headings, the label overrides, the `{submenu}: {label}` pattern (a whole message with placeholders) and the spoken key names.

## 7. Tests

**Unit and component (Vitest)**

- For `mac` and `windows`: the rows are exactly the commands with a primary binding. Each shows `formatKeys(shortcutFor(id, os), os)`. No unbound command and no empty group appears, and every bound prefix has a heading.
- Labels: unique within a group, no trailing `…`, the submenu prefixes and overrides of section 3, and the same whatever the document, selection or open panel.
- `Not yet available` appears on planned rows only.
- Spoken form: a table covering each modifier on both OSes, punctuation and arrows.
- Command: built. Disabled while `busy` and while any dialog is open. Running it twice opens one dialog.
- Dialog: role and name; the list has initial focus; Esc and `Close` dismiss it; a close request with it open dismisses it and then closes (prompting first if edited).
- `mac-menu.fixture.json` and the menu tests show the item enabled.

**E2E (Playwright, web build, `?os=mac` and `?os=windows`, three browsers)**

1. Open from Help in the hamburger. The dialog is named `Keyboard Shortcuts` and the list has focus. `shortcuts-row-file.save` shows `⌘S` or `Ctrl+S`. `help.docs` is listed only on Windows. `help.shortcuts` itself has no row.
2. Press PageDown: the list scrolls. Tab goes to `Close`, and Tab again back to the list.
3. With it open, Mod+R and Mod+0 log `blocked`, and `V` changes nothing.
4. Esc closes it. Reopen from the keyboard and close with Enter on `Close`: focus is on `app-menu-button`.
5. At 960x600 the dialog fits in the window, the footer is visible and only the body scrolls.

## 8. Lance to check

- Whether an in-app window is wanted as is, since XD opens a web page.
- Listing planned commands with `Not yet available`, rather than hiding them.
- The group order and the lack of a search field.
- In the web build, the browser keeps some listed keys for itself (for example Mod+N, Mod+W, Ctrl+Tab). The window doesn't say so.
