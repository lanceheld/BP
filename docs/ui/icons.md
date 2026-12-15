# Icon set spec (issue #10, slice 10c)

Original SVG icons for tools, panels, commands and common UI glyphs. Written in our own words. User-facing name is **Blank Page**. Icons are stored as a typed registry of SVG nodes in `packages/ui/src/icons/icons.ts` (one entry per id below, rendered by `<Icon id>`); a unit test ties the registry to the id tables in section 2 (36 icons).

## 1. Drawing rules

| Rule            | Value                                                                                                                                                                                                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Canvas          | `viewBox="0 0 24 24"`, no `width`/`height` attributes (size comes from CSS).                                                                                                                                                                                                         |
| Live area       | 20x20 centered (2px padding on every side). Nothing but optical overshoot (max 1px) goes into the padding.                                                                                                                                                                           |
| Stroke          | 1.5px, `stroke-linecap="round"`, `stroke-linejoin="round"`, `fill="none"` by default.                                                                                                                                                                                                |
| Color           | `currentColor` for every stroke and fill. No hex, `rgb()`, named colors, gradients, opacity tricks, `<style>` or `class` in the registry. The accent only ever comes from the button's `color`.                                                                                      |
| Filled shapes   | Allowed only where the metaphor needs mass (play triangle, pen nib, small dots in `more`). Fill is `currentColor`; keep the 1.5px stroke on the same shape so the weight matches outline neighbors.                                                                                  |
| Outline vs fill | Tools, panels and commands are outline. Selected/pressed state is shown by the button (fill and indicator, see 1.3), never by swapping to a filled icon variant.                                                                                                                     |
| Pixel snapping  | Put stroke centerlines on whole or half coordinates (never quarters) and keep shape corners on whole coordinates, so the 20px render lands on the pixel grid as closely as a 1.5px stroke allows. Prefer 90 and 45 degree angles. Check every icon at 20px and 16px before sign-off. |
| Optical size    | Square shapes about 16x16 inside the live area, circles about 17 diameter, so they look equal in weight.                                                                                                                                                                             |
| Source          | Hand-drawn paths only (no tracing, no icon libraries). One `<svg>` rendered per icon, no `<title>` (labels come from the button), no ids, no transforms, plain `<path>`/`<rect>`/`<circle>`/`<line>`.                                                                                |

### 1.1 Render sizes

Icons are drawn once at 24 and scaled by CSS; there are no separate hand-tuned small versions yet.

| Size | Token                      | Use                                                          | Notes                                                                                                                                              |
| ---- | -------------------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| 20px | `--bp-size-icon` (20px)    | Tool buttons, panel toggles, app-bar buttons (default)       | Stroke renders at 1.25px, acceptable. Centered in the 32px visual box (tools, toggles) or 28px control (app bar).                                  |
| 16px | `--bp-size-icon-sm` (16px) | Inline glyphs: chevrons, close, add, more, lock, eye, search | Stroke renders at 1px. Glyphs in this group should stay simple (three strokes or fewer; `trash` is the exception), tested at 16px before sign-off. |
| 24px | `--bp-size-icon-lg` (24px) | Empty states and dialogs only                                | Native size, 1.5px stroke.                                                                                                                         |

Always render at a whole pixel size and place the icon at a whole pixel position (flex centering in an even-sized box) to avoid blurry strokes.

### 1.2 Element

An `<Icon id>` React component renders the inline SVG with `aria-hidden="true"`, `focusable="false"`, a size class (`bp-icon-sm`, `bp-icon-md` or `bp-icon-lg`, which set width and height from the size tokens) and `display: block`. No `fill`/`stroke` props: color is inherited.

### 1.3 States

10c reuses the existing button state styles from shell-layout. The full table below is the target and is completed with the tools slice (#15). Colors come from existing tokens, set on the button; the icon inherits them via `currentColor`.

| State                                            | Icon color                                                                                           | Button background                                                                       |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Default                                          | `--bp-color-text-secondary`                                                                          | transparent                                                                             |
| Hover                                            | `--bp-color-text-primary`                                                                            | `--bp-color-chrome-hover`                                                               |
| Pressed (`:active`)                              | `--bp-color-text-primary`                                                                            | `--bp-color-chrome-pressed`                                                             |
| Active / selected (`aria-pressed`, current tool) | `--bp-color-text-primary` (tools may use `--bp-color-accent-text`; Lance to confirm in side-by-side) | `--bp-color-chrome-raised` plus the 2px `--bp-color-accent` indicator for panel toggles |
| Disabled / inert                                 | `--bp-color-text-disabled`                                                                           | transparent, no hover fill                                                              |
| Focus-visible                                    | unchanged                                                                                            | ring `--bp-focus-ring`, offset per shell-layout section 6                               |
| On accent fill                                   | `--bp-color-text-on-accent`                                                                          | `--bp-color-accent`, hover `--bp-color-accent-hover`                                    |

Non-text contrast: icons that carry meaning need 3:1 against their background. `text-secondary` on `chrome` passes. `text-disabled` is exempt (disabled).

## 2. Inventory

"In shell" means the current shell already renders a placeholder for it; the engineer wires the icon now. All others are for later slices; draw them all in 10c so the set is complete. Descriptions are generic metaphors for original drawings.

### 2.1 Tools (toolbar, #15; 20px)

| id               | Accessible label | Drawing                                                                                                                                                                                                 | In shell |
| ---------------- | ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| `tool-select`    | Select           | Plain arrow cursor pointing up-left: a rounded triangular outline with a short tail.                                                                                                                    | no       |
| `tool-rectangle` | Rectangle        | Rounded-corner square outline (16x12 box, 2px radius).                                                                                                                                                  | no       |
| `tool-ellipse`   | Ellipse          | Circle outline, 16px diameter.                                                                                                                                                                          | no       |
| `tool-polygon`   | Polygon          | Regular hexagon outline (point-up).                                                                                                                                                                     | no       |
| `tool-line`      | Line             | Single diagonal stroke from bottom-left to top-right with a small square end cap at each end.                                                                                                           | no       |
| `tool-pen`       | Pen              | A fountain-pen nib seen from the side, point down-left, with a small circle at the slit.                                                                                                                | no       |
| `tool-text`      | Text             | Capital T: top bar and a stem with short serifs at the foot.                                                                                                                                            | no       |
| `tool-artboard`  | Artboard         | Rounded rectangle with a short crop tick extending past two opposite corners (as built: top-left and bottom-right).                                                                                     | no       |
| `tool-zoom`      | Zoom             | Magnifying glass: circle outline with a short handle to the bottom-right, a small plus inside.                                                                                                          | no       |
| `tool-hand`      | Hand             | Open palm: four rounded fingers and a thumb as a single outline (as built: plus three short finger-gap strokes, so it exceeds the 3-stroke guideline reserved for 16px glyphs; it is a 20px tool icon). | no       |

### 2.2 Panels (left toolbar toggles; 20px)

| id              | Accessible label | Drawing                                                                                                  | In shell                                                                       |
| --------------- | ---------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `panel-assets`  | Assets           | Two overlapping rounded squares (a small stack of tiles) with a small circle in the front one.           | yes: replaces the `A` glyph in `panel-toggle-assets` (`PANEL_GLYPHS.assets`)   |
| `panel-layers`  | Layers           | A rhombus with two chevron lines stacked below it (a stack of sheets).                                   | yes: replaces the `L` glyph in `panel-toggle-layers` (`PANEL_GLYPHS.layers`)   |
| `panel-plugins` | Plugins          | A rounded square with a small square tab protruding from the top and from the right (a connector block). | yes: replaces the `P` glyph in `panel-toggle-plugins` (`PANEL_GLYPHS.plugins`) |

The panel buttons keep their names, `title` and test ids; only the aria-hidden glyph changes.

### 2.3 App bar and commands (20px)

| id                   | Accessible label  | Drawing                                                                       | In shell                                                                                 |
| -------------------- | ----------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `cmd-preview`        | Preview           | Right-pointing triangle with rounded corners, filled.                         | yes: replaces `<span class="bp-shape-play">` in `preview-button` (Workspace.tsx)         |
| `cmd-preview-device` | Preview on device | Tall rounded rectangle (phone) with a short line near the bottom edge.        | yes: replaces `<span class="bp-shape-phone">` in `mobile-preview-button` (Workspace.tsx) |
| `cmd-menu`           | Menu              | Three equal horizontal lines (hamburger) for the Windows top-left menu (#11). | yes: `app-menu-button` (Workspace.tsx)                                                   |
| `cmd-share`          | Share             | Three small circles joined by two lines in a triangle (node graph).           | no                                                                                       |
| `cmd-export`         | Export            | Open-top tray (U shape) with an arrow rising out of it.                       | no                                                                                       |
| `cmd-undo`           | Undo              | Curved arrow turning back to the left.                                        | no                                                                                       |
| `cmd-redo`           | Redo              | Mirror of `cmd-undo`.                                                         | no                                                                                       |
| `cmd-grid`           | Layout grid       | Square with a 3x3 line grid inside.                                           | no                                                                                       |

### 2.4 Common UI glyphs (16px)

| id              | Accessible label (when standalone) | Drawing                                                                          | In shell                                                                       |
| --------------- | ---------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| `chevron-down`  | Expand                             | V shape, 8px wide, 4px tall.                                                     | yes: replaces `<span class="bp-zoom-caret">` in `zoom-readout` (Workspace.tsx) |
| `chevron-up`    | Collapse                           | Inverted V.                                                                      | no                                                                             |
| `chevron-right` | Expand                             | Right-pointing `>`.                                                              | yes: submenu arrow in the in-app menu (`AppMenu.tsx`)                          |
| `chevron-left`  | Collapse                           | Left-pointing `<`.                                                               | no                                                                             |
| `close`         | Close                              | Two crossing diagonal strokes, 10px square.                                      | no                                                                             |
| `add`           | Add                                | Plus: one horizontal and one vertical stroke, 10px.                              | no                                                                             |
| `remove`        | Remove                             | Single horizontal stroke, 10px.                                                  | no                                                                             |
| `more`          | More                               | Three small filled dots in a row (horizontal ellipsis).                          | no                                                                             |
| `lock`          | Lock                               | Padlock: rounded body with an arched shackle, closed.                            | no                                                                             |
| `unlock`        | Unlock                             | `lock` with the shackle open on one side.                                        | no                                                                             |
| `eye`           | Show                               | Almond-shaped outline with a circle in the middle.                               | no                                                                             |
| `eye-off`       | Hide                               | `eye` crossed by a diagonal stroke.                                              | no                                                                             |
| `search`        | Search                             | Circle outline with a short diagonal handle (smaller than `tool-zoom`, no plus). | no                                                                             |
| `check`         | Selected                           | Short tick: down-right then up-right.                                            | no                                                                             |
| `trash`         | Delete                             | Bin with a lid line and a small handle on top, two vertical lines in the body.   | no                                                                             |

16px glyphs are the 24px drawings scaled in CSS; keep them to three strokes or fewer (except `trash`) so they stay legible at 1px stroke weight. `Show`/`Hide` and `Lock`/`Unlock` are standalone defaults; in context the owning button uses the action label (for example `Hide layer`, see section 3).

### 2.5 Summary of what the shell uses now

| Icon id              | Replaces                            | Where                                  |
| -------------------- | ----------------------------------- | -------------------------------------- |
| `cmd-preview`        | `.bp-shape-play` span               | `preview-button`, Workspace.tsx        |
| `cmd-preview-device` | `.bp-shape-phone` span              | `mobile-preview-button`, Workspace.tsx |
| `cmd-menu`           | (new, Windows/Linux only)           | `app-menu-button`, Workspace.tsx       |
| `chevron-down`       | `.bp-zoom-caret` span               | `zoom-readout`, Workspace.tsx          |
| `panel-assets`       | letter `A` (`PANEL_GLYPHS.assets`)  | `panel-toggle-assets`, Workspace.tsx   |
| `panel-layers`       | letter `L` (`PANEL_GLYPHS.layers`)  | `panel-toggle-layers`, Workspace.tsx   |
| `panel-plugins`      | letter `P` (`PANEL_GLYPHS.plugins`) | `panel-toggle-plugins`, Workspace.tsx  |

The now-unused CSS rules (`.bp-shape-play`, `.bp-shape-phone`, `.bp-zoom-caret`, `.bp-panel-toggle-visual` letter styling) are removed in the same PR. Mode tabs stay text only.

## 3. Accessibility

- Icons are decorative: `aria-hidden="true"`, `focusable="false"`, no `<title>`, not in the tab order.
- Meaning comes from the owning control: every icon-only button has an accessible name (`aria-label`) and a `title` tooltip (sentence case, matches the label column; add the shortcut once the keymap exists). The label column above is the default name; context may refine it (for example `Zoom, 100%`).
- State is exposed with ARIA on the button (`aria-pressed`, `aria-disabled`, `aria-expanded`), never by the icon alone. `eye`/`eye-off` and `lock`/`unlock` buttons keep one stable name and use `aria-pressed`, or switch the label to the action (`Hide layer`) consistently.
- Color is never the only state cue (selected tools also get the raised fill, see 1.3).
- Hit targets stay 28px (app bar) and 40px (tools, toggles) regardless of icon size.
- Tests: a unit test that every id in the inventory has a registry entry, uses only `currentColor` (no hex or `rgb`), has `viewBox="0 0 24 24"`, and that `<Icon>` output is `aria-hidden`.

## 4. Clean-room statement (#2)

Every icon is drawn from scratch for BP from the generic metaphor described here (arrow, rectangle, circle, hexagon, magnifier and so on). No icon is extracted, traced, converted or redrawn from XD, from any other product's icon files, or from a third-party icon library. Descriptions in this document describe common shapes only and must not be read as instructions to imitate a particular product's artwork. If a drawing ends up looking identical to a known product's icon, redraw it. The XD name and marks do not appear in the files, file names or metadata.
