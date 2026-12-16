# In-app menu (hamburger), issue #11 slice 11b

Look and interaction spec for the menu behind the app-bar button on Windows, Linux and the web build. The data is [ADR 0017](../adr/0017-menu-spec.md) (`resolveMenu`); the button and app bar are [shell-layout.md](shell-layout.md) section 12; the toast is [document-dialogs.md](document-dialogs.md) section 8.1. User-facing name is **Blank Page**. Components use `var(--bp-*)` tokens only. Written in our own words.

We have no XD reference captures and found no public source for XD's hamburger panel. **Everything below about how XD's menu looks or times its submenus is recollection or judgment, not a source we read**, and is listed for Lance in section 14. The keyboard model follows the WAI-ARIA Authoring Practices menu-button and menu patterns (a public source). Sizes are ours, measured against the existing tokens, to be checked in #56.

## 1. Where the button is

| Build                                   | Button                                                        | Tree it opens                                                                                                                                                                |
| --------------------------------------- | ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Desktop on Windows or Linux             | Shown (shell-layout 12.2: 40x40 at x=8, before the mode tabs) | `resolveMenu` for that OS                                                                                                                                                    |
| Web on Windows, Linux, unknown (mobile) | Shown, same place                                             | same, without Exit (section 11)                                                                                                                                              |
| Desktop on macOS                        | **Not rendered.** The native menu bar (11c) is the menu       | none in the page                                                                                                                                                             |
| **Web on macOS** (a browser has no bar) | **Shown**, same place and look                                | The "other" structure (File, Edit, Object, Plugins, View, Window, Help; About and Preferences in their non-Mac places; no Exit, no `system` rows), with Mac key labels (⌘⇧S) |

- This amends shell-layout 12.1: the button is hidden only for **desktop on macOS**, not for every `os === 'mac'`. Update 12.1 and the `?os=mac` E2E in 12.3 to match (the web build under `?os=mac` now shows the button; the tabs then start at x=56). The ADR 0017 sketch needs one small addition for this: `resolveMenu` takes the structure group and the key OS separately (and a `desktop` flag, section 11) instead of one `os`.
- The renderer needs to know desktop from web: derive it from the adapter (`Platform.kind === 'tauri'`; no new adapter flag), and do not sniff the user agent for Tauri.
- Button states are those of 12.2. While the menu is open the button fill is `--bp-color-chrome-pressed` and the icon `--bp-color-text-primary`, with `aria-expanded="true"`. Drop `aria-disabled` and the inert behavior from 10d. `title="Menu"` stays.

## 2. Panel layout

All panels (root and submenus) are the same component. Fixed position, rendered at the end of `<body>` (so no ancestor clips it), `z-index: var(--bp-z-popover)`.

| Property         | Value                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Surface          | `--bp-color-chrome-raised`, 1px `--bp-color-separator` border, radius `--bp-radius-md`, shadow `--bp-shadow-menu`                                                                                                                                                                                                                                                                                                                                                               |
| Padding          | `--bp-space-2` (4px) top and bottom, 0 sides                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Width            | Fits content, between `--bp-size-menu-min-width` (220px) and `--bp-size-menu-max-width` (360px), and never wider than `100vw - 2 * var(--bp-space-3)`                                                                                                                                                                                                                                                                                                                           |
| Max height       | `100vh - top - var(--bp-space-3)`; taller content scrolls (`overflow-y: auto`, no scroll buttons). The Object menu does not fit at the 600px minimum height                                                                                                                                                                                                                                                                                                                     |
| Root position    | Left edge on the button's left edge (x=8), top edge at `--bp-size-app-bar-height` (40px), directly under the bar with no gap                                                                                                                                                                                                                                                                                                                                                    |
| Submenu position | Left edge on the parent panel's right edge, overlapping it by `--bp-space-1` (2px); top so that its first row is level with the parent row (`row top - 4px`). Flip to the parent's left edge when it would pass the right viewport edge. If neither side fits (narrow web window), place it at the parent's left edge plus `--bp-space-5`, overlapping the parent. Shift up so its bottom stays `--bp-space-3` above the window bottom, never above `--bp-space-3` from the top |
| Light and dark   | Light only, like the rest of the shell. Dark is a color-token override later, so nothing here may hard-code a color                                                                                                                                                                                                                                                                                                                                                             |

The root panel's rows are the top-level submenus in tree order: File, Edit, Object, Plugins, View, Window, Help (no "Blank Page" app submenu: it is macOS only). Every row in it has a submenu arrow; nothing in the root is a leaf. Nesting is unlimited (File > Export > ...).

New tokens (to add to `tokens.css`): `--bp-size-menu-min-width: 220px`, `--bp-size-menu-max-width: 360px`, `--bp-size-menu-row-height: 28px`, `--bp-size-menu-side-padding: 12px`, `--bp-size-menu-check-column: 20px`, `--bp-size-menu-shortcut-gap: 24px`, `--bp-duration-menu-open-delay: 150ms` (read by script as well).

## 3. Row anatomy

Row height `--bp-size-menu-row-height` (28px = `--bp-size-control-height`). Layout is a grid, left to right, padding `0 --bp-size-menu-side-padding`:

1. **Check column**, `--bp-size-menu-check-column` wide (20px). Present in a panel only if one of its items is checkable (`checked !== null`); then all rows in that panel keep the column, empty when unchecked. 11b has no checkable item built, so no panel has it yet. Checked shows the `check` icon (icons.md, 16px, `currentColor`).
2. **Label**, 14/20 regular (`--bp-font-size-body`), `--bp-color-text-primary`, one line, `text-overflow: ellipsis`. It is the flexible column.
3. **Shortcut**, `--bp-size-menu-shortcut-gap` (24px) after the label's widest row, right-aligned, 14/20, `--bp-color-text-secondary` (5.0:1 or better on every row state: 6.9:1 rest, 5.6:1 hover, 5.0:1 pressed, computed). Never truncated or wrapped: it keeps its width and the label gives way. Shown as `formatKeys(keys, keyOs)`: `Ctrl+Shift+S` on Windows and Linux, `⇧⌘S` on a Mac browser. Items without keys show nothing. Exit's `Alt+F4` is the same style (section 11).
4. **Submenu arrow**, `chevron-right` at 16px, `--bp-color-text-secondary`, in a 16px column after the shortcut column (submenu rows have no shortcut). Present only on submenu rows; other rows leave the column empty so shortcuts line up in a panel.

Row states:

| State                                                   | Fill                         | Text                                               | Notes                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------- | ---------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Rest                                                    | none                         | primary                                            |                                                                                                                                                                                                                                                                                                   |
| Active (pointer hover or keyboard focus, one at a time) | `--bp-color-chrome-hover`    | primary                                            | **Hover moves keyboard focus to the row**, so there is one highlight and no ring on top of it                                                                                                                                                                                                     |
| Pressed (`:active`)                                     | `--bp-color-chrome-pressed`  | primary                                            | Leaf rows only                                                                                                                                                                                                                                                                                    |
| Parent of an open submenu                               | `--bp-color-chrome-hover`    | primary                                            | Stays highlighted while its submenu is open and the pointer is elsewhere in that submenu                                                                                                                                                                                                          |
| Disabled                                                | none, even under the pointer | `--bp-color-text-disabled`, shortcut and arrow too | `aria-disabled="true"`. Still focusable by arrow keys, and the Active fill does show for keyboard focus so the user sees where they are (text stays disabled gray); a click does nothing and does **not** close the menu. A disabled submenu parent still opens (its children are shown disabled) |

The Active fill is only about 1.2:1 against the white surface, below the 3:1 a focus indicator needs, so **the keyboard-focused row also gets the inset ring** (`outline: var(--bp-focus-ring)` with `outline-offset: var(--bp-focus-ring-offset-inset)`, `:focus-visible` only). Pointer hover shows the fill alone (focus moved by hover is not `:focus-visible`). Lance may drop the ring if XD shows none.

**Separator:** a 1px line `--bp-color-separator`, `margin: --bp-space-2 0` (4px above and below), full panel width. `role="separator"`. Never focusable. `resolveMenu` already removes doubled and edge separators.

## 4. Opening and closing, pointer

- **A click or a key press cancels a pending hover.** The 150ms open and close timers (and the safe-triangle grace) are cleared by a click on a submenu row, by any arrow, Home, End or typeahead move, and when the menu closes; only the pointer moving onto another row starts a new one.
- **Open:** click the button. A second click on it closes. Pointer-open puts focus on the root panel itself (`tabindex="-1"`, no row highlighted); the first Down Arrow goes to the first row.
- **Hover a row** in a panel: that row becomes Active at once. If it is a submenu row, its submenu opens after `--bp-duration-menu-open-delay` (**150ms**, judgment: long enough that moving across rows doesn't flicker, short enough to feel direct). **Click** on a submenu row opens it at once and keeps it open (a click never closes a submenu). Touch has no hover: a tap opens the submenu.
- **Moving between rows** while a submenu is open: moving onto a sibling row closes the open submenu and starts the new row's 150ms timer. **Pointer travel:** when the pointer leaves a submenu-parent row heading toward its open submenu (the safe triangle: the cone between the last pointer position and the submenu's near top and bottom corners), keep the submenu open and ignore rows crossed, for up to 300ms after the last move inside the cone. Leaving the cone, or stopping for 300ms, switches as above. Moving onto a leaf row that is not in the cone closes any open sibling submenu after 150ms.
- **Moving into the submenu** highlights the row under the pointer; the parent row stays highlighted (section 3).
- **Leaving all panels** with the pointer leaves the menu open and clears the Active row (leaf rows only); open submenus stay open.
- **Activate:** a click (pointerup on the row where pointerdown started) on an enabled leaf runs the command and closes the whole menu. Mouse-down-drag-release across rows also activates the row under the pointer on release, and releasing on a separator, disabled row or outside does nothing (menu stays open).
- **Close without activating** (no focus change, no command): pointerdown outside every panel and outside the button; Escape (section 5); the window losing focus (`blur`); the window being resized; a modal dialog opening; the page being hidden. The pointerdown that dismisses is **consumed** (`preventDefault` and `stopPropagation` in the capture phase, then close), so clicking the canvas to dismiss does not also change the selection, start a drag or deselect. A click on a different app-bar control only closes the menu; the user clicks again. This matches how native menus swallow the dismissing click (recollection of Windows behavior, not of XD).
- No open or close animation (a menu that appears at once feels like a menu; the fade token is for dialogs). `prefers-reduced-motion` needs no special case.

## 5. Keyboard and ARIA

**Roles** (WAI-ARIA Authoring Practices, menu button and menu):

| Element                            | Markup                                                                                                                                                                                                                                         |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Button                             | existing `<button aria-label="Menu" aria-haspopup="menu" aria-expanded="true\|false" aria-controls="<root panel id>" data-testid="app-menu-button">`                                                                                           |
| Panel                              | `role="menu"`, `aria-orientation="vertical"`, `aria-label` = the parent row's label (`Menu` for the root), `tabindex="-1"`; `data-testid="app-menu-panel-root"` or `app-menu-panel-<submenu id>`                                               |
| Leaf row                           | `role="menuitem"`, `tabindex="-1"` (only the active one is `0`), `aria-disabled="true"` when disabled, `aria-keyshortcuts` with the ARIA form (`Control+Shift+S`, `Meta+Shift+S` on a Mac browser), `data-testid="app-menu-item-<command id>"` |
| Checkable row (later)              | `role="menuitemcheckbox"` and `aria-checked` (`menuitemradio` for a group; none exist yet)                                                                                                                                                     |
| Submenu row                        | `role="menuitem"`, `aria-haspopup="menu"`, `aria-expanded`, `aria-controls` the submenu; `data-testid="app-menu-item-<submenu id>"`                                                                                                            |
| Separator                          | `role="separator"`                                                                                                                                                                                                                             |
| Visual shortcut, check mark, arrow | `aria-hidden="true"` (the name is the label; the shortcut is in `aria-keyshortcuts`)                                                                                                                                                           |

**Keys**, with focus in a panel (roving focus: arrows move DOM focus):

| Key                                     | Action                                                                                                                                                                                                                                                           |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| On the button: Enter, Space, Down Arrow | Open, focus the first row of the root                                                                                                                                                                                                                            |
| On the button: Up Arrow                 | Open, focus the last row                                                                                                                                                                                                                                         |
| Down / Up Arrow                         | Next / previous row, wrapping. Disabled rows are included, separators are not                                                                                                                                                                                    |
| Home / End                              | First / last row                                                                                                                                                                                                                                                 |
| Right Arrow                             | On a submenu row: open its submenu and focus its first row. Elsewhere: nothing (the root is a vertical list, not a bar)                                                                                                                                          |
| Left Arrow                              | In a submenu: close it, focus its parent row. In the root: nothing                                                                                                                                                                                               |
| Enter, Space                            | Enabled leaf: activate. Submenu row: open and focus its first row. Disabled row: nothing, menu stays open                                                                                                                                                        |
| Escape                                  | Close the innermost open submenu, focus its parent row. In the root: close the menu and focus the button                                                                                                                                                         |
| Tab, Shift+Tab                          | Close the whole menu, focus the button, and let the browser carry on (not prevented), so focus moves to the selected mode tab or backward off the bar                                                                                                            |
| A printable character                   | Typeahead in the current panel: case-insensitive prefix match of the label, starting after the focused row and wrapping; characters typed within 500ms extend the prefix. Ignored with Ctrl, Alt or Meta held                                                    |
| F10 anywhere in the page                | Open the menu with the first row focused (a Windows habit). Not asserted in Firefox and WebKit E2E, where the browser may use F10 itself; drop it if it conflicts. A bare Alt does **not** open the menu: Alt is a canvas modifier and the mode shortcuts use it |

- Every key listed is handled with `preventDefault` so the page does not scroll.
- While the menu is open, **page shortcuts do nothing** (the file listener and the Undo, Redo, Delete listener of section 9 check "menu open" first; a matched Ctrl+S still has its browser default prevented, as today). The menu has the keyboard.
- Screen readers announce the row's label, "menu item", "has submenu" and "dimmed/unavailable" from the roles above; opening announces the panel's `aria-label`.

**Focus return**

- Escape, Tab, or closing with the button: focus goes to `app-menu-button`.
- Activating a row: focus is moved first, then the command runs, then the menu unmounts. Where focus goes: to the element that held it when the menu opened if the menu was opened from the keyboard (the button), else the canvas area `main` (tabindex 0). Moving focus **before** `runCommand` means a dialog that the command opens remembers an element that still exists (document-dialogs 1.1), and a file picker still gets the click's user activation (`runCommand` is called synchronously in the same handler, ADR 0017).
- Dismissing by an outside click, blur or resize: no focus change (the user chose elsewhere); if focus was inside the panel it goes to the button.

## 6. State, live labels and truncation

- `readCommandState` is read when the menu opens, and the menu subscribes to the editor **only while open** (ADR 0017 section 2). Rows are matched by id, so a state change updates `label`, `enabled` and `checked` in place without moving focus or resetting submenu timers. A drag cannot be running while a menu is open, but a notification still costs one field-by-field comparison and no render when nothing changed.
- **Undo and Redo labels:** `Undo` or `Undo <label>`, `Redo` or `Redo <label>`, as resolved by `resolveMenu` (for example `Undo Move`). Disabled when nothing to undo (label stays `Undo`).
- **Long labels:** the label cell is clipped with an ellipsis by CSS only, so the DOM text, and therefore the accessible name and typeahead, is always the full text. When a row is clipped, set `title` to the full label on pointer enter and on focus (measure `scrollWidth > clientWidth` then; no measuring while closed). The shortcut column never gives up width. At the 360px maximum a label of about 30 characters fits beside `Ctrl+Shift+S`.
- Busy: file commands read disabled while the session is busy (`isEnabled`); the menu stays openable.

## 7. Dialogs and the canvas

- **Dialogs:** a modal `<dialog>` makes the page inert, so the button cannot be opened while one is showing. If one opens while the menu is open (a command that prompts, or any other source), close the menu without moving focus. Every command is disabled while `dialogOpen` (existing `isEnabled`); the menu does not need its own check but must call `runCommand`, never the command directly.
- **Selection:** opening, navigating and closing the menu never touches the editor's selection, the canvas focus ring state or any gesture. Commands read the selection when activated (`runCommand` re-reads state), so an item that acts on the selection acts on what is selected at that moment. The consumed dismiss click (section 4) is what prevents a dismiss from deselecting. The canvas receives no pointer events from menu rows (panels are outside it).
- After Undo, Redo or Delete from the menu, focus goes to the canvas area (section 5), so Delete and Mod+Z keys work straight away.
- Do not render the menu inside the canvas area or the app bar's stacking context; it is above them (`--bp-z-popover` is above the app bar's `--bp-z-app-bar`) and below dialogs and toasts.

## 8. Small windows

- Minimum desktop window 960x600 (shell-layout 4). Root: 220px wide at x=8, fits. A submenu adds up to 360px: 8 + 220 - 2 + 360 = 586 < 960, so no flip at the minimum. A third level fits too.
- The 600px height is the tight limit: a panel's max height is `100vh - top - 8px` (at the root: 552px), so Object and Edit scroll and are keyboard-scrolled by focus (`scrollIntoView({ block: 'nearest' })` on the focused row). Wheel scrolling over the panel scrolls the panel and does not zoom the canvas.
- Web below 960px or at 200% zoom: the page scrolls, but panels are `position: fixed` and clamp to the visible viewport using the flip rules of section 2. The root never exceeds `100vw - 16px`. A label is clipped before the panel overflows.
- The menu closes on window resize (section 4), so it never has to re-layout live.

## 9. Keys that the menu shows (Undo, Redo, Delete)

Issue #12 owns the general keymap. 11b rule: **an enabled item never shows a shortcut that does nothing.** Planned items are disabled, and show their keys dimmed, which is honest. So 11b wires exactly the built commands' keys that are not wired yet, through the same table (`shortcutFor`) and the same capture-phase listener the file shortcuts use (generalize it from `FileCommandId` to built `AppCommandId`):

- `edit.undo` (Mod+Z), `edit.redo` (Mod+Shift+Z), `edit.delete` (Delete on Windows and Linux, Backspace on macOS).
- **Not** wired: a second key for the same command (Ctrl+Y for Redo, Backspace for Delete on Windows). Those belong to #12 and are not shown.
- Skipped when: focus is in a text field (`input`, `textarea`, `select`, `[contenteditable]`, `role="textbox"`), so the browser's own undo keeps working; a dialog is open; the menu is open. The key goes through `runCommand`, so disabled means nothing happens; a handled key calls `preventDefault`.
- If #12 has landed first, 11b skips this section and keeps the rule.

## 10. Delete when refused (decision for #156, with #138)

`node.delete` refuses `inside_instance` and `master_in_use` (BP is stricter than XD there, ADR 0011, #138 undecided). Decision: **Delete stays enabled whenever something is selected, and a refusal shows a status message** on the existing toast (document-dialogs 8.1), not a disabled item. Reasons: a disabled item without a reason looks like a bug, and enabling it from the selection needs a per-node check in `CommandState` that ADR 0017 wants to avoid; the same message serves the Delete key.

- Messages: `inside_instance` -> `Can’t delete this layer because it is part of a component instance.` `master_in_use` -> `Can’t delete this main component because instances of it still exist.` Any other refusal: `Couldn’t delete the selection.` The selection and document are unchanged on refusal.
- `edit.delete` `run` reports the refusal to the same toast slot the download message uses (one slot; the newer message replaces the older). Role `status`, no focus, 5 seconds like the others.
- If Lance resolves #138 toward XD's behavior, the message and the refusal go away together.

## 11. Exit, web and desktop, and Alt+F4

- **Web:** a browser page cannot close its own tab reliably and must not try. **Exit is not in the menu on the web** (omitted, with its leading separator, not disabled). It is a structure difference by host, not by state, so it is a `host: 'desktop'` filter on the entry (ADR 0017 addition, with the `desktop` flag from section 1), and the separator tidy already handles the ends.
- **Desktop (Windows, Linux):** Exit runs the same flow as Close: ask about unsaved changes (the existing prompt), then close the window. `Platform.window.close` (#153, ADR 0016) makes `file.close` close the window on desktop, so **the two commands do the same thing on desktop**. `app.exit` is built: `run` calls `runtime.run('file.close')`, and it is enabled whenever Close is (not while a file command runs or a dialog is open). On the web it is not in the menu, and `file.close` only clears the document.
- **Alt+F4 hint:** shown on Exit, desktop Windows and Linux only, as a display-only shortcut cell (style of section 3). It is a constant next to the menu renderer (`DISPLAY_ONLY_HINTS: { 'app.exit': 'Alt+F4' }`), **never in `SHORTCUTS`**, never bound by a listener (the window manager handles the key; Alt+F4 arrives as a window close request, which #153's close guard already handles). It is hidden on a Mac browser (Exit is not there anyway). Linux window managers differ; most desktops use Alt+F4 (recollection), and the hint is a convention label.
- Quit on macOS is native (11c) and not in this menu.

## 12. Labels that show two states

- A **planned** item may keep its "A / B" label while it is disabled (`Lock / Unlock`, `Hide / Show`, `Show / Hide Layout Grid`, `Hide / Show All Guides`). The order is not random, and the Writer's "mixed order" is the rule: **first the action that applies in a new document's default state** (objects start unlocked and visible so Lock and Hide come first; grids start hidden so Show comes first; guides start visible; panels start closed). Keep the existing order and write that rule in the code comment.
- A **built** item shows only the verb the click will perform, never a slash: `Lock` when the selection is unlocked, `Unlock` when locked, and the default verb (`Lock`) when disabled for lack of a selection. For a mixed selection, the default verb.
- Test (Vitest, `menu-spec`): no enabled item's resolved label contains `/`, over the states in the existing `isEnabled` table. This also stops a built item from keeping its planned label by accident.

## 13. Tests

**Unit and render (Vitest, jsdom):** roles and attributes of section 5; roving tabindex; every key row in the table (Down wraps, Home, End, Right, Left, Enter, Space, Escape, Tab, typeahead with the 500ms buffer, ignored with Ctrl); hover timer with fake timers (150ms open, sibling switch, the safe-triangle grace of 300ms); the dismiss pointerdown is consumed and the selection is unchanged; focus return for Escape, Tab and activation (button vs `main`); the menu closes on dialog open, blur and resize; no editor subscription while closed; Undo label updates in place while open; clipped label gets `title`; Exit absent on web and present on desktop with `Alt+F4` and not in `SHORTCUTS`; the Mac-browser tree and key labels; the Undo, Redo and Delete listener (skipped in text fields, dialogs and with the menu open; one run per key press); Delete refusal shows each message; no enabled label contains `/`.

**E2E (Playwright, web build; the two from #11).** Both use `?os=windows`; run in the three browsers; helpers as in `e2e/document.spec.ts` (`__bpTest.document`).

1. **Each top-level menu opens (screenshot).** For each of File, Edit, Object, Plugins, View, Window, Help:
   - Click `app-menu-button`: `aria-expanded` is `true`; `app-menu-panel-root` is visible with `role=menu`; it has exactly seven `menuitem` rows labelled, in order, File, Edit, Object, Plugins, View, Window, Help; none is "Blank Page"; its left edge is at x=8 and its top edge at y=40 (+-1).
   - Hover the row (or click it): the submenu `app-menu-panel-<id>` becomes visible within 1s with `role=menu`, `aria-label` equal to the row label, and the parent row `aria-expanded=true`. Its first row's top is level with the parent row's top (+-5px). Take a screenshot of the window clipped to the two panels: `menu-<id>-windows.png` at 1440x900. The screenshots are in the opt-in `e2e/baselines.spec.ts`, not in the CI test (baselines per shell-layout 12.4, light theme; the Undo row is unlabeled `Undo` in a fresh document).
   - File shows `New`, `Open…`, `Open Recent`, `Close`, `Save`, `Save As…`, `Revert to Saved` in that order, and **no Exit** (web build, section 11: assert absence); Help shows `About Blank Page` last.
   - Escape closes the submenu (focus on the parent row), a second Escape closes the menu and focus is on `app-menu-button`; `aria-expanded` is `false`.
   - Also once with `?os=mac`: the button is present (web), the root has the same seven rows, and `app-menu-item-edit.undo` shows `⌘Z`; with `?os=windows` it shows `Ctrl+Z`.
2. **Items enable and disable with selection state.** Fresh document: open Edit: `app-menu-item-edit.undo`, `edit.redo` and `edit.delete` have `aria-disabled=true`; `app-menu-item-edit.cut` (planned) is `aria-disabled=true` too. Close. Insert an artboard through `__bpTest.document.dispatch('node.insert', ...)` (it selects the new node). Open Edit again: `edit.undo` is enabled and its text starts with `Undo ` and is longer than `Undo`; `edit.delete` is enabled; `edit.redo` is still disabled; `file.save` is enabled; `file.revert` is disabled (no file). Click `edit.undo`: the menu closes, focus is on `main`; the document has no artboard (`__bpTest.document.json()`); reopen Edit: `edit.undo` is disabled, `edit.redo` is enabled and starts with `Redo `. Click `edit.redo`, then with the node selected click `edit.delete`: the artboard is gone and nothing is selected. Finally with the menu open press Mod+S: no save started (`state().busy` is null) and the menu is still open. A click on a disabled row (`edit.cut`) does nothing and the menu stays open; the keyboard variant: Down to `edit.cut`, Enter does nothing.
3. Not asserted here but in unit tests: dismiss click does not deselect (needs a canvas selection); Delete refusal messages (needs an instance fixture).

## 14. Lance to check against XD

- Panel width, 28px row, 12px side padding, the 150ms open delay, the safe-triangle grace, whether XD's panel overlaps the app bar or sits under it, and whether the root lists the menus as submenu rows (recollection) or shows them side by side.
- Whether keyboard focus on a row needs more than the fill (section 3).
- Whether the dismiss click on the canvas should pass through (we swallow it).
- That the web build on a Mac shows the menu (a decision, not an XD fact), and F10.
- Whether the Object menu's submenu parents (Path, Arrange, Align, Distribute, Scroll Group) should look disabled when their children all are (no selection). The spec leaves a parent in full text so it opens; Scroll Group is the odd one, since all its siblings are disabled.
- Whether Windows and Linux Exit shows `Alt+F4` (XD's list gives it for Close and Quit, #157).
