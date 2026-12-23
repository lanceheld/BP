# Home screen (issue #13)

Look and interaction spec for the start screen: artboard presets, a custom size, and (second slice) recent files and Open from computer. It sits in the shell of [shell-layout.md](shell-layout.md); dialogs are those of [document-dialogs.md](document-dialogs.md). User-facing name is **Blank Page**. Components use `var(--bp-*)` tokens only. No new icons.

| Slice   | Contents                                                              | Sections                        |
| ------- | --------------------------------------------------------------------- | ------------------------------- |
| **13a** | The screen, preset tiles, Custom size, launch, File > New from Home   | 1 to 8, 10 to 12 (except 13b)   |
| **13b** | Recent files list and Open from computer, added below the 13a content | 9, and rows marked 13b in 10-12 |

There are no cloud-document tabs, Learn page, sharing or deleted-files views: the product is local only (#50).

## 0. Sources

We have no XD reference captures. Each XD claim is marked **public source**, **recollection** or **judgment**.

- **Public source:** Adobe's [Workspace basics](https://helpx.adobe.com/xd/help/workspace-basics.html) page says the Home screen has artboard presets (iPhone, Web and social media sizes among them), a custom artboard size, and file tabs including Recent files. Adobe's [artboards page](https://helpx.adobe.com/xd/help/get-started-with-artboards-in-XD.html) says there are iPhone, iPad and Web presets and a custom size. Adobe's [shortcut list](https://helpx.adobe.com/xd/help/keyboard-shortcuts.html) has New (Cmd/Ctrl+N) and no Home entry. Read through page summaries; none of them gives preset pixel sizes.
- **Everything else** is recollection or judgment, including all sizes below.

## 1. What it is

Home is a full-width view inside the app window, not a dialog, tab or second window. A document always exists behind it (at launch, the blank `Untitled` one).

- It covers everything **below the app bar**: toolbar, left panel, canvas and inspector. Those stay mounted and laid out (so the canvas keeps its size, section 7) but are `inert` and fully hidden under Home. Background `--bp-color-chrome`, `z-index: var(--bp-z-panel)`.
- The app bar stays. Only the app menu button (Windows, Linux, web) remains in it; the mode tabs, document name, zoom and preview buttons are `visibility: hidden`. The window and tab title don't change.
- While Home is open, no canvas pointer navigation, context menu or panel resizing happens.

## 2. When it shows and closes

**Opens**

- **At launch** (desktop start, web load or reload).
- From **File > New from Home…** (section 6).

It does not reopen on its own after Close or after the last artboard is deleted.

**At launch with a recovery copy** ([recovery-prompt.md](recovery-prompt.md); this replaces "the normal shell renders first" in its section 1):

- Home renders at once, inert while the check runs, and the restore dialog opens over it. No flash of the empty workspace.
- **Restore:** Home closes, the restored document shows, focus on the canvas.
- **Discard**, an unreadable copy, or no copy: Home stays, focus on the first preset tile.

**At launch with a file** (double-clicked in the OS, "Open with"): there is no such path in the app today. When one is added, Home must not show, including when the open fails (the error dialog then sits over the blank workspace).

**Closes**

| Action                                                               | Result                                                 |
| -------------------------------------------------------------------- | ------------------------------------------------------ |
| A preset tile or Create, once the new document is installed          | New document (section 7)                               |
| File > New (Cmd/Ctrl+N), once it succeeds                            | Blank document, as today                               |
| A successful Open or Open Recent (menu, shortcut, or 13b's controls) | That file                                              |
| `Esc`, or the close button                                           | Back to the document behind, unchanged; focus `<main>` |

A cancelled picker, a Cancel in the unsaved-changes dialog, a failed save or a failed open leaves Home open. Home fills the window, so there is no click-outside dismissal. File > Close keeps its existing behavior and doesn't change whether Home shows.

**E2E and dev override:** `?home=0` starts without Home, honored only in dev and `e2e` builds (like `?os=`). Existing tests add it to their `goto` calls; Home tests omit it.

## 3. Layout

Measured at 1440x900 (Home area 1440 x 860).

```
                      New document                                   [x]

   +----------+  +----------+  +----------+  +----------+  +----------+
   |   [ ]    |  |   [ ]    |  |  [    ]  |  |   [  ]   |  | Custom   |
   |  iPhone  |  | Android  |  | Web 1920 |  |   iPad   |  | W [1280] |
   | 375×812  |  | 360×640  |  |1920×1080 |  | 768×1024 |  | H [800 ] |
   +----------+  +----------+  +----------+  +----------+  | [Create] |
                                                           +----------+
   (13b: Open from computer, Recent)
```

- **Content column:** centered, `max-width: var(--bp-size-home-content-max)` (880px), with `--bp-space-7` (32px) of padding on every side **outside** that width (with `border-box`, don't subtract it: the five tiles need 864px). The column is left-aligned inside. The whole Home area scrolls vertically (`overflow: auto`); at 960x600 the tile row fits without horizontal scroll.
- **Heading:** `<h1>` `New document`, `--bp-font-size-home-title` / `--bp-line-height-home-title` (24/32), `--bp-font-weight-semibold`, `--bp-color-text-primary`, margin below `--bp-space-6`.
- **Close button:** top right of the Home area, `--bp-space-5` from both edges, `--bp-size-control-height` square, `<Icon id="close" size="sm">`, `aria-label` and `title` `Close Home`, the icon button states of icons.md 1.3.
- **Tile row:** flex, `gap: var(--bp-space-5)` (16px), `flex-wrap: wrap`, `align-items: flex-start`. Five items, each `--bp-size-home-tile-width` (160px) by `--bp-size-home-tile-height` (176px).

**Preset tile** (a `<button>`): fill `--bp-color-chrome-raised`, 1px `--bp-color-separator` border, radius `--bp-radius-md`, padding `--bp-space-5`, contents centered in a column:

1. A preview box `--bp-size-home-preview` (96px) square, holding an empty rectangle with the preset's aspect ratio, longer side 96px, centered (iPhone about 44x96, Android 54x96, Web 96x54, iPad 72x96). Fill `--bp-color-chrome`, 1px `--bp-color-border-control`, `aria-hidden`. Drawn in CSS: no icons or device artwork.
2. Gap `--bp-space-4`, then the label, 14/20 semibold, `--bp-color-text-primary`.
3. The size, 12/16, `--bp-color-text-secondary`, with U+00D7: `375 × 812`.

| State         | Look                                                                    |
| ------------- | ----------------------------------------------------------------------- |
| Hover         | fill `--bp-color-chrome-hover`, border `--bp-color-border-control`      |
| Pressed       | fill `--bp-color-chrome-pressed`                                        |
| Focus-visible | `outline: var(--bp-focus-ring)`, offset `--bp-focus-ring-offset`        |
| Busy          | `aria-disabled="true"`, text `--bp-color-text-disabled`, clicks ignored |

No animation when Home opens or closes.

## 4. Presets

| Id        | Label      | Width x height (px) | Artboard name     | Basis for the size                                           |
| --------- | ---------- | ------------------- | ----------------- | ------------------------------------------------------------ |
| `iphone`  | `iPhone`   | 375 x 812           | `iPhone – 1`      | recollection (XD's iPhone X-class preset); BP's node default |
| `android` | `Android`  | 360 x 640           | `Android – 1`     | recollection ("Android Mobile")                              |
| `web1920` | `Web 1920` | 1920 x 1080         | `Web 1920 – 1`    | recollection                                                 |
| `ipad`    | `iPad`     | 768 x 1024          | `iPad – 1`        | recollection                                                 |
| `custom`  | `Custom`   | typed               | `Custom Size – 1` | recollection (XD's naming)                                   |

- Names use U+2013 with a space on each side. Naming after the preset is recollection.
- One size per tile: no device dropdowns (recollection: XD's tiles let you pick a variant). Adding variants is a later change.
- Presets live in one data list so sizes can be corrected in one place.

## 5. Custom size

The fifth item is a card (same width, fill, border and radius as a tile; not itself clickable), a `<form noValidate>` with `aria-labelledby` its `Custom` title:

- Title `Custom`, 14/20 semibold, centered.
- Two rows, `W` and `H`: a 12px `--bp-color-text-secondary` letter label and an input, height `--bp-size-control-height`, radius `--bp-radius-sm`, 1px `--bp-color-border-control`, fill `--bp-color-chrome-raised`. Rows and button are `--bp-space-3` apart.
- `Create` button (`type="submit"`), full card width, `--bp-size-control-height`, primary style of document-dialogs.md section 1. Always enabled unless busy.

**Fields**

- Unit: document pixels (no unit suffix or unit picker).
- Inputs are `type="text"`, `inputmode="numeric"`, `autocomplete="off"`; accessible names `Width` and `Height` (the visible `W`/`H` letters are `aria-hidden`).
- Defaults: width `1280`, height `800`, restored each time Home opens. Not remembered (judgment).
- Allowed: whole numbers **1 to 16384** (judgment; the file format has no maximum). Leading and trailing spaces are ignored. Signs, decimals, separators, units and exponents are invalid.
- Focusing a field selects its whole value.

**Validation**

- Runs on submit (`Create`, or `Enter` in either field) and when a changed field loses focus. Typing clears a field's error as soon as the value is valid; typing never adds one.
- A failed submit creates nothing and focuses the first invalid field, value selected. Values are never clamped or rewritten.
- An invalid field has a `--bp-color-danger` border, `aria-invalid="true"` and `aria-describedby` its error.
- Errors sit **below the card** (so tiles don't grow), width of the card, 12/16 `--bp-color-danger`, width first. Each is in a `role="alert"` element that is always in the DOM.

| Case                   | Width                                | Height                                |
| ---------------------- | ------------------------------------ | ------------------------------------- |
| Empty                  | `Enter a width.`                     | `Enter a height.`                     |
| Not digits only        | `Width must be a whole number.`      | `Height must be a whole number.`      |
| Below 1 or above 16384 | `Width must be between 1 and 16384.` | `Height must be between 1 and 16384.` |

**Keys:** `Enter` submits. `Escape` in a field whose value or error differs from the default state restores the default, clears the error and keeps focus; a second `Escape` closes Home. `Enter` and `Escape` during IME composition are ignored. Text editing keys (undo, select all) stay the field's own.

## 6. Menu and shortcuts

- New command `file.newFromHome`, label `New from Home…`, in File directly after `New`, on every OS and in the macOS menu bar. Disabled while Home is open, while busy and under a dialog.
- **No shortcut** (judgment). **File > New stays as it is:** Cmd/Ctrl+N creates a blank document at once, with no Home.
- Update `menu-spec.ts`, `app-commands.ts`, `pm-parity.test.ts`, `mac-menu.fixture.json`. No keymap entry.
- **For #157:** (a) recollection says XD's Cmd/Ctrl+N may open Home instead of creating a blank document; (b) no public source shows a `New from Home` item or its shortcut in XD.

**While Home is open**, the only enabled commands are `file.new`, `file.open`, Open Recent and Clear Recent, `file.close`, `app.exit`, and app and Help items once built. All document commands (save, save as, revert, import, export, edit, object, view, preview, panels) are disabled, in menus and by shortcut, because the document isn't visible. `Esc` returns to it. Bound browser keys (Cmd/Ctrl+S and so on) are still prevented.

## 7. Creating the document

1. Choosing a tile or a valid Create runs the same flow as File > New: if the document behind is edited, the unsaved-changes dialog (`before: 'new'`, same text). Cancel or a failed save leaves Home open, focus back on the control used.
2. The new document has one page with **one artboard** at x = 0, y = 0, the chosen size and name, other properties at the model defaults (white fill, clip on).
3. It is a fresh document, not an edit: name `Untitled`, **not edited**, empty undo history, no file. So Undo can't remove the artboard and closing it doesn't prompt.
4. Home closes; the artboard is not selected; focus on the canvas `<main>`.
5. **View:** the artboard is centered and zoomed as Zoom to Fit does (40px padding), **but never above 100%** (`min(fit, 1)`). At 1440x900 an iPhone or iPad shows below 100% and a Web 1920 artboard at about 56%; a 10 x 10 one stays at 100%, centered. Apply it after the view reset that New performs.

Held or repeated keys and double clicks create one document.

## 8. Keyboard and accessibility

- Home is `<section aria-labelledby>` the heading (a region named `New document`), `data-testid="home-screen"`.
- **Focus on open:** the `iPhone` tile, at launch and from the menu.
- **Tab order** (DOM = visual): app menu button (if present), Close Home, preset group (one stop), Width, Height, Create, then 13b's controls. No focus trap: Home isn't modal.
- **Preset group:** `role="group"` `aria-label="Artboard presets"`, roving tabindex over the four tiles. Left/Up previous, Right/Down next, both wrapping; Home and End first and last. `Enter` or `Space` creates. The group remembers its tile while Home is open.
- **Tile names:** `aria-label` `iPhone, 375 by 812` (and so on).
- `Esc` closes Home from anywhere on it (but see section 5). A dialog or open menu takes `Esc` first.
- Held `Enter`/`Space` on a tile or button is ignored (`event.repeat`), as in the dialogs.
- Contrast: all text uses token pairs already checked in document-dialogs.md section 11; `--bp-color-text-secondary` on the hover and pressed fills stays above 4.5:1. Errors are words, not color alone.

## 9. Recent files and Open from computer (13b)

Below the tile row, `--bp-space-7` gap.

**Open from computer:** a secondary button (dialog style, 32px), label `Open from computer…`. Runs `file.open` with no `await` before it (the picker needs the click). Same prompts and errors as File > Open. Success closes Home.

**Recent**, `--bp-space-6` below: `<h2>` `Recent`, 14/20 semibold, then a `<ul aria-labelledby>` it, the same entries and order as File > Open Recent (up to 10; [open-recent.md](open-recent.md)).

- A list, not thumbnails: there are no stored previews (recollection: XD shows a thumbnail grid).
- Each row is one full-width `<button>`, at least 40px high (`--bp-size-home-recent-row`), padding `0 var(--bp-space-4)`, 1px `--bp-color-separator` below; hover, pressed and focus as tiles (offset `--bp-focus-ring-offset-inset`).
- Left: the name (with `.bp`, `shortDisplayName`, in `<bdi>`), 14/20. On desktop a second 12/16 secondary line with the folder, cleaned as for the menu tooltip, one line with ellipsis. Right: `openedAt` as `Intl.DateTimeFormat(undefined, { dateStyle: 'medium' })`, 12/16 secondary. `title` = full path (desktop).
- **Keys:** one tab stop; Up/Down (no wrap), Home, End move; `Enter`/`Space` opens. Accessible name is the row's text.
- **Choosing:** the flow of open-recent.md section 5. Home closes on success. The current document's own entry just closes Home.
- **Failures:** its section 5.1 unchanged (same dialog, same removal rule); Home stays. If the row is removed, focus moves to the row that took its place, else the previous row, else `Open from computer…`.
- **Empty:** a secondary line `No recent files.` in place of the list. Where the browser can't reopen files (`supported` false): `This browser can't reopen files. Use Open instead.` (`RECENT.unsupportedHint`).
- No Clear or per-row remove here; Clear Recent stays in the menu. Before the list has loaded, show neither rows nor the empty line.

## 10. Tokens, icons and strings

**New tokens** (add to `tokens.css` and the shell-layout.md table):

| Token                         | Value | Slice |
| ----------------------------- | ----- | ----- |
| `--bp-size-home-content-max`  | 880px | 13a   |
| `--bp-size-home-tile-width`   | 160px | 13a   |
| `--bp-size-home-tile-height`  | 176px | 13a   |
| `--bp-size-home-preview`      | 96px  | 13a   |
| `--bp-font-size-home-title`   | 24px  | 13a   |
| `--bp-line-height-home-title` | 32px  | 13a   |
| `--bp-size-home-recent-row`   | 40px  | 13b   |

The preview rectangle's width and height are computed from the preset and the preview token; that is the only computed size. **Icons:** none new (`close` exists).

**Strings** (hard-coded English until #54): `New document`, `Close Home`, `Artboard presets`, the labels and names of section 4, `{label}, {w} by {h}`, `Custom`, `W`, `H`, `Width`, `Height`, `Create`, the six errors, `New from Home…`; 13b: `Open from computer…`, `Recent`, `No recent files.`

## 11. Test ids and tests

Test ids: `home-screen`, `home-close`, `home-preset-{id}`, `home-custom`, `home-custom-width`, `home-custom-height`, `home-custom-create`, `home-custom-width-error`, `home-custom-height-error`; 13b: `home-open`, `home-recent`, `home-recent-{n}` (0 newest), `home-recent-empty`.

**E2E (web), 13a**

- Home shows on load with `iPhone` focused; `?home=0` skips it.
- Each preset: one artboard with the name, size and position of section 4; `edited` false; Undo disabled; zoom as section 7.
- Custom: a valid size via `Enter` and via `Create`; `0`, `16385`, empty, `1.5`, `abc` show their messages and create nothing; `1` and `16384` work; the two-step `Escape`.
- File > New from Home over an edited document: tile shows `unsaved-dialog`; Cancel keeps Home and the document; Don't save creates.
- `Escape` and Close return to the unchanged document; Save is disabled while Home is open.
- Recovery: Discard leaves Home; Restore closes it.
- Arrow keys move among tiles.

**E2E, 13b:** Open from computer opens a file and closes Home; a recent row opens it after a reload; a missing file removes its row; the empty and unsupported lines.

## 12. Lance to check against XD

- The presets XD's Home offers, their pixel sizes and labels, and whether each tile has a device dropdown.
- Whether Cmd/Ctrl+N opens Home or a blank document, and whether the File menu has a way back to Home (label, shortcut).
- Whether Home shows at every launch, what `Esc` and its close control do, and whether it is a separate window.
- Custom size: default values, limits, and what an invalid value does.
- New artboard: its name, position, initial zoom, and whether it is selected.
- Whether a new preset document counts as unsaved when closed.
- 13b: thumbnails or list, what each recent entry shows, and the wording of "Open from computer".
