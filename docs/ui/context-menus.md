# Canvas context menu, issue #11 slice 11d

Look and interaction spec for the right-click menu on the canvas. Data and rendering are the same as the hamburger: [app-menu.md](app-menu.md) (panel, rows, states, pointer and keyboard model, ARIA, dismissal) and [ADR 0017](../adr/0017-menu-spec.md) (`resolveMenu`). **This file lists only the differences**; where it is silent, app-menu.md applies unchanged, including its tokens. Written in our own words.

We have no XD captures and no public source for XD's context menus (the PM's comment in #11 says so). **Item lists, order and the selection rules are recollection or judgment**, listed for Lance in section 11. The keyboard keys (Shift+F10, ContextMenu) are platform conventions.

## 1. Scope

- Canvas only. Layers (#24) and assets (#35) menus follow their panels and reuse this component.
- One in-app panel on every platform, **including the macOS desktop app** (no native popup): the tree is data we already resolve, and a native popup could not show our disabled-but-planned rows or run the same `runCommand` path. Key labels use the OS's labels (`⌘⇧S` on a Mac, `Ctrl+Shift+S` elsewhere), the same `formatKeys` call.
- Only existing command ids. Unbuilt items show disabled, as in the hamburger.

## 2. The two trees

Separators are the groups below; `resolveMenu` removes doubled and edge ones. Submenu parents are rows with an arrow, as in app-menu.md section 2.

**Something selected**

1. Cut, Copy, Paste, Paste Appearance, Duplicate, Delete
2. Group, Ungroup, Mask with Shape, Path ▸ (Add, Subtract, Intersect, Exclude Overlap)
3. Arrange ▸ (Bring to Front, Bring Forward, Send Backward, Send to Back)
4. Make Component, Make Repeat Grid
5. Lock, Hide
6. Copy as SVG, Copy CSS Properties
7. Export Selected…

**Nothing selected**

1. Paste, Select All
2. Show/Hide Layout Grid, Show/Hide Square Grid, Guides ▸ (the five guide commands as in View)
3. Zoom ▸ (Zoom In, Zoom Out, Zoom to Fit, 100%, 200%)

- Same labels, keys and enable rules as the menu bar. Lock and Hide show only the verb that applies (app-menu 12). Planned items keep their dimmed slashed label until built.
- "Selected" means the editor selection is non-empty **after** the right-click selection rule (section 4). The tree is chosen when the menu opens and **does not switch** while it is open (a later selection change updates rows in place, as app-menu 6, but never swaps the tree).
- Paste with nothing on the clipboard is disabled, not hidden. Select All is enabled whenever a document is open. Both are planned items, so today they are disabled, and so are the grid and guide items. Since #14 slice 14a the Zoom submenu works, with the View menu's enable rules ([canvas-navigation.md](canvas-navigation.md) section 2).
- Align and Distribute are **not** in the context tree (judgment: they are bar-oriented, and the list stays short). Flag in section 11.

## 3. When it opens

| Platform       | Trigger                                                                                                                                                                                                                             |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Windows, Linux | On `contextmenu`: on button **release** on Windows, on **press** on Linux (Chromium, seen in ADR 0019). On Linux the button is then released over the open menu, and that runs nothing                                              |
| macOS          | Right button, or Ctrl+primary-click: the system reports it on button **press**, with `contextmenu` and `ctrlKey` set. Treat both identically: select-first, then open. The Ctrl+click must not start a drag or a selection          |
| Keyboard       | Shift+F10 or the ContextMenu key, when focus is in the canvas area (`main`), or on `body`, where it is after loading; not in a text entry. Opens for the **current selection** with no selection change, at the anchor in section 5 |
| Touch          | A long press (about 500ms, system value if exposed) on the canvas fires `contextmenu` on most browsers; treat it the same, select-first included. No custom timer unless a browser doesn't send the event                           |

Implementation rule: open from the `contextmenu` event, not from `pointerdown` or `mouseup`, so each OS's own timing is respected. Select-first runs on that same event (the right-button `pointerdown` does not select or start a gesture; section 4). `preventDefault` on the event suppresses the browser's menu.

## 4. Select-first rule

On the right-click (or long press) at point P, before the menu shows:

| Target at P                                                                       | Selection becomes                                                                                                                                                                                  |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An object that is **in** the current selection                                    | Unchanged (the whole selection stays, so group actions work)                                                                                                                                       |
| An object that is not selected                                                    | Just that object: the **top-level object** under the pointer inside its artboard (a group, not a member of it), like XD's first click on a group                                                   |
| A member of a group, already reached by an earlier double-click or deep selection | That member only if it is the selection's current scope; otherwise the group (`pickNode` in `canvas/pick.ts` decides: inside the focused group, the next node below it on the hit's path)          |
| Artboard background (inside the artboard, no object)                              | The artboard                                                                                                                                                                                       |
| Artboard title                                                                    | The artboard                                                                                                                                                                                       |
| Empty canvas (outside every artboard, no object)                                  | Cleared (empty selection tree)                                                                                                                                                                     |
| A **locked** object                                                               | Passed through, as ADR 0004 says: what is under it is the target. The only working item today is Delete, which ignores locks. #25 builds Lock and decides this for left- and right-clicks together |
| A hidden object                                                                   | Not hit-testable, so it is never the target                                                                                                                                                        |

- The right-button press and drag never moves, marquees or pans. Right-drag does nothing in this slice.
- The selection must be **visible**: this slice makes the canvas draw the editor's selection (as ADR 0008 draws it, handles included; the handles do nothing until #18). Without it Delete and Cut act on something invisible.
- Left-click selection, marquee, modifiers (Shift-click to add) and dragging handles stay in #18. A modifier held on right-click (Shift, Mod) is ignored: it does not add to the selection.

## 5. Placement

- The panel's top-left corner is at the pointer (keyboard: section below). Same surface, width, row and scroll rules as app-menu.md section 2; z-index `--bp-z-popover`.
- **Flip at edges**, the usual rule: if the panel would pass the right viewport edge by more than 0, its **right** edge goes at the pointer; if it would pass the bottom, its **bottom** edge goes at the pointer. Then clamp inside `--bp-space-3` of every edge. If the panel is taller than the viewport after that, top at `--bp-space-3` and it scrolls (max height as app-menu 2).
- Submenus follow app-menu 2, which already flips left and shifts up.
- **Keyboard anchor:** the selection's bounding box centre, clamped to the visible canvas area; with no selection, the canvas area's centre. Not the focus ring.
- **Long press:** the same as a pointer, but the panel is placed so the finger does not cover the first row: top-left at the touch point shifted down by 16px if there is room (judgment).
- The menu closes on window resize (app-menu 4), so it never re-lays out live. Scrolling or zooming the canvas (wheel, pinch) while open closes it first.

## 6. Focus, before and after

- **Open by pointer:** focus goes to the panel (`tabindex=-1`), no row highlighted; the first Down goes to the first row (app-menu 4). **Open by keyboard:** the first row is focused at once.
- **Close without activating** (Escape, outside click, blur): focus goes to `main`, for pointer and keyboard alike (blur moves nothing, as in app-menu 4). The dismissing pointerdown is consumed (app-menu 4), so a click on the canvas to dismiss does not select anything. The following click does.
- **Activate:** as app-menu 5, focus goes to `main` first, then `runCommand`, then unmount. A dialog opened by the command remembers `main`.
- The selection a right-click made **stays** after dismiss (it is a real selection change, undoable by nothing; selection is not history).
- Right-click while a menu is open:
  - **On the canvas, this menu open:** the first press is consumed and closes it, with no selection change (same as any outside click). The user right-clicks again to reopen. (A pointerdown with the right button counts as outside.)
  - **Hamburger open:** same, close only. **Right-click on the hamburger's own panels:** the browser's menu is suppressed there (our menu, not text), nothing else happens.
  - **This menu open, right-click on its own rows:** no browser menu, no activation (only the primary button activates).

## 7. The browser's own menu

- `contextmenu` is `preventDefault`-ed **only** inside the canvas area (the element that hosts the canvas and artboard titles, plus the open panel). The web build inside a browser therefore shows ours there and the browser's elsewhere.
- Text fields, the Home screen, panels, dialogs, the app bar and the layers and assets lists keep the browser's/OS's menu (they edit text, need Copy/Paste/Spell-check, or have no menu yet). When #24 and #35 add theirs, they take over their own areas.
- In the desktop (Tauri) build the webview's default menu (Reload, Inspect) is never wanted on the canvas, so ours replaces it there. Elsewhere in the desktop app it is unchanged in this slice; a follow-up issue decides.

## 8. Dialogs and commands in flight

- A modal `<dialog>` makes the page inert, so no context menu opens while one shows. If a dialog opens while the menu is open, close it without moving focus (app-menu 7).
- While a file command runs (`busy`), the menu still opens. Rows follow `isEnabled`, the same as in the hamburger (ADR 0017): file commands read disabled, and Delete stays enabled. Right-click selection still happens (selecting is not a command).
- Every row calls `runCommand`, never the command directly.

## 9. ARIA and test ids

Same roles as app-menu 5, with these differences:

- Panel: `role="menu"`, `aria-label="Canvas"` (`Canvas, selection` is **not** used; the label doesn't change between trees), `data-testid="context-menu-panel-root"`, submenus `context-menu-panel-<submenu id>`.
- Rows: `data-testid="context-menu-item-<command id>"` (submenu rows: `context-menu-item-<submenu id>`). Prefix differs from the hamburger so tests don't collide.
- The canvas area (`main`) gets `aria-keyshortcuts="Shift+F10 ContextMenu"` (space-separated alternatives: the Menu key opens it too) so screen readers can announce the keys (judgment). No `aria-haspopup`: it is not meant for a `main` landmark.
- Screen readers: opening announces `Canvas` and "menu"; each row announces label, "menu item" and "dimmed" when disabled. The selection summary is not announced by the menu; the canvas's own live region (#18) does that.
- Contrast and states: app-menu 3.

## 10. Tests and acceptance checks

**Unit (Vitest, jsdom)**

- The two trees: the exact id lists of section 2 in order, and every id exists in `app-commands`.
- Select-first: each row of section 4 (selected, unselected, group member, artboard background, title, empty canvas, locked), with the Mac Ctrl+click variant and a modifier-held right-click.
- Placement: flip right, flip bottom, clamp, taller than viewport.
- Right-button `pointerdown` starts no gesture. `contextmenu` is prevented on the canvas and not on an `input` or the app bar.
- Keyboard: Shift+F10 and ContextMenu open it with the first row focused and no selection change; ignored when focus is in a text field.
- Close paths and focus return, dismiss click consumed, open-while-open, tree does not switch while open, no editor subscription while closed.

**E2E (Playwright, web build; Windows and Mac variants via `?os=`)**

1. Insert an artboard (`__bpTest.document.dispatch('node.insert', ...)`), clear selection, right-click empty canvas: `context-menu-panel-root` is visible with `role=menu`; it has `context-menu-item-edit.paste` and `context-menu-item-edit.selectAll`, and not `context-menu-item-edit.delete`; the selection is empty.
2. Right-click the artboard: it becomes the selection and its outline is visible (screenshot of the canvas, `context-menu-selection.png`); the panel has `edit.delete` enabled and `object.group`.
3. Click `edit.delete`: the artboard is gone, the menu is closed, `main` has focus.
4. Right-click a selected object with a second object also selected: both stay selected.
5. Escape closes it and focus returns to `main`; a right-click near the bottom-right corner puts the panel fully inside the viewport (all four edges within the window).
6. Right-click with the hamburger open: it closes and no context menu appears (one press), the second right-click opens it.
7. A right-click on a text input outside the canvas (the Home screen, if present), or on a text input inside `main`, is not prevented (`defaultPrevented` false), and neither key opens the menu with focus in that input.
8. Mac: `ctrlKey` click opens it and selects first; Shift+F10 opens it with the first row focused.

Screenshot baselines go into the opt-in `e2e/baselines.spec.ts` (shell-layout 12.4), light theme: `context-menu-object-windows.png` and `context-menu-empty-windows.png`, 1440x900, clipped to the panel.

## 11. For Lance to check in XD (#56)

Sourced: nothing in this file. Everything below is recollection or judgment.

- Item list, order and separators of both trees (the PM's list is itself recollection). Is Align or Distribute in XD's right-click menu? Is Select All and a Zoom submenu there with nothing selected, or only Paste?
- Right-click on an unselected object: does it select first (we say yes) and select the top-level group (we say yes)? Does Shift or Mod on right-click add to the selection?
- Right-click on an artboard title and on the artboard background: selects the artboard (we say yes, so Delete right after it removes the whole artboard; Undo restores it).
- Windows opens on release, macOS and Linux on press (platform convention), Ctrl+click on a Mac opening the same menu.
- Menu appears at the pointer's top-left, flipping at the edges (convention), and for keyboard at the selection's centre.
- Whether XD's menu is a native popup on macOS (we use our panel on every OS by decision).
- Can a locked object be selected with a right-click (today: no, the click reaches what is under it)? Group members, hidden objects.
- Right-drag doing nothing, touch long-press opening it, our `aria-label` of Canvas.
- The dismissing click is swallowed (same decision as the hamburger).
