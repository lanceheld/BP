# Workspace shell layout and theme tokens (slice 10a)

Spec for issue #10, slice 10a: theme tokens and the static layout skeleton. Everything here is observation-based and written in our own words; Lance checks it against XD in the side-by-side (#56). User-facing name is **Blank Page**. No icons in 10a (those are 10c); use plain text or empty boxes.

Tokens live in `packages/ui/src/theme/tokens.css` (the table below mirrors it). Components use `var(--bp-*)` only, with no hard-coded colors or sizes.

## 1. Grid at 1440x900

```
+--------------------------------------------------------------+
| app bar: 40px full width                                     |
+----+-------------+-----------------------------+-------------+
|tool|  left panel |         canvas area         |  inspector  |
|48px| 0 (closed)  |  fills the rest             |   240px     |
|    |             |   1152 x 860                |   x 860     |
+----+-------------+-----------------------------+-------------+
```

- App bar: 40px high, full width, top. Bottom 1px separator, drawn inside the 40px (inset shadow, not a border) so the content box is a full 40px.
- Toolbar column: 48px wide, from below the app bar to the window bottom. Right 1px separator, drawn as an inset shadow on the toolbar column wrapper.
- Left panel: closed by default, so it takes 0px and the canvas starts at x=48. Open width: 240px default, min 200px, max 400px (section 11). When closed the element still exists in the DOM (`hidden` attribute and `display: none`) so the landmark test can find it. Left panel has a right 1px separator when open (inside its width, border-box).
- Inspector: 240px wide, from below the app bar to the bottom. Left 1px separator.
- Canvas area: the remaining space (1440 - 48 - 240 = 1152 wide, 900 - 40 = 860 high at default), background `--bp-color-pasteboard`. It hosts the existing canvas component and must not scroll the page.
- Implement with CSS grid on a root `100vw x 100vh` container: rows `var(--bp-size-app-bar-height) 1fr`; columns `toolbar | left-panel | canvas | inspector` as `var(--bp-size-toolbar-width) auto minmax(0, 1fr) var(--bp-size-inspector-width)`. Use `overflow: hidden` on the root.

## 2. App bar (left to right)

Background `--bp-color-chrome`. Three zones in a 3-column grid (`1fr auto 1fr`) so the title is truly centered regardless of side widths. Horizontal padding 8px (`--bp-space-3`).

1. Left zone: mode tabs Design / Prototype / Share (`role="tablist"`). Each tab is a text button, height 40px (full bar height so the active underline sits on the bar's bottom edge), horizontal padding 12px, gap 0, 14px semibold, no icon. States:
   - Inactive: text `--bp-color-text-secondary`.
   - Hover: text `--bp-color-text-primary`, background `--bp-color-chrome-hover`.
   - Active (`aria-selected="true"`): text `--bp-color-text-primary`, 2px underline in `--bp-color-accent` at the bottom of the bar.
   - Pressed: background `--bp-color-chrome-pressed`.
   - Focus-visible: focus ring (section 6), inset so it is not clipped (offset `-2px` on tabs, `-4px` on the selected tab so the underline shows).
   - Design is selected on load. In 10a, clicking a tab, or pressing Left/Right/Home/End on one, selects it (automatic activation, see section 6) and only changes which tab has `aria-selected="true"`. This is UI-only state (React state, not in the document model, not persisted). No mode behavior yet: Prototype and Share change nothing else on screen. Real behavior is later work.
2. Center: document name, a `<span aria-label="Document name">` with default text `Untitled`, 14px regular `--bp-color-text-primary`, centered, single line, ellipsis when truncated, max width 40% of the window (`--bp-size-doc-title-max-width`). Static text in 10a (renaming comes with documents work).
3. Right zone, right-aligned, gap 8px:
   - Zoom readout: the live zoom (`100%` on load), 14px, in a box 76px wide (`--bp-size-zoom-readout-width`) and 28px high, radius `--bp-radius-md`. Since #14 slice 14e the box holds two controls: a text field that shows the zoom and takes a typed percentage, and a caret button (the `chevron-down` icon) that opens the zoom dropdown. Their look, names and behavior are [canvas-navigation.md](canvas-navigation.md) section 6b; the dropdown is section 6. A Workspace rendered without the runtime shows the same box, inert.
   - Preview button: 28x28, radius 4px, shows a play triangle (the `cmd-preview` icon; a plain triangle is a generic shape, not a copied asset). `aria-label="Preview"`. Inert (`aria-disabled="true"`), real behavior in #46. Icon: `cmd-preview` ([icons.md](icons.md)).
   - Mobile preview button: 28x28, same treatment, a simple phone outline (the `cmd-preview-device` icon). `aria-label="Preview on device"`. Inert (`aria-disabled="true"`). Icon: `cmd-preview-device` ([icons.md](icons.md)).
   - Inert states: hover background `--bp-color-chrome-hover` only; no pressed state; no pointer cursor change from default.

- Windows/Linux hamburger variant at top-left: specified in section 12 (10d).

## 3. Empty regions

- Toolbar column: tools empty in 10a (the panel toggles at its bottom arrive in 10b, section 11), background `--bp-color-chrome`, 1px right separator. No placeholder content. Tools arrive with #15. Reserve a flex column with 8px top padding and 4px item gap so tool buttons (40x40 hit targets, 32px visual) can drop in.
- Inspector, nothing selected: background `--bp-color-chrome`. Centered vertically in the upper third (padding-top 48px), horizontally centered, text in `--bp-color-text-secondary`, 12px small, center aligned, max width 200px: title line `No selection` (14px semibold, `--bp-color-text-primary`) and below it `Select an object to see its properties.` Contrast is checked below. No sections, no inputs. Real sections come with #20.
- Left panel: empty and hidden in 10a; 10b adds header and empty state when open (section 11).
- Canvas area: hosts the existing canvas component unchanged. Add `aria-label="Design canvas"` on the `<canvas>` if not already there (#100).

## 4. Minimum window size

- Minimum 960x600 (`--bp-size-min-window-width/height`). Set as the desktop window's minimum in the Tauri config (engineer task, outside the UI persona's files). On the web build, below the minimum the root keeps `min-width: 960px; min-height: 600px` and the page scrolls (browser scrollbars) rather than squashing regions.
- Below 1100px width nothing collapses in 10a; there is no auto-collapse (decided in 10b, section 11).
- The canvas shrinks first: at 960x600 it is 672x560.

## 5. ARIA landmarks and test ids

| Region                    | Element and role                                                       | `data-testid`           |
| ------------------------- | ---------------------------------------------------------------------- | ----------------------- |
| Whole shell               | `<div>` root                                                           | `workspace`             |
| App bar                   | `<header role="banner">`                                               | `app-bar`               |
| Mode tabs container       | `<div role="tablist" aria-label="Mode">`                               | `mode-tabs`             |
| Design tab                | `<button role="tab" aria-selected>`                                    | `mode-tab-design`       |
| Prototype tab             | `<button role="tab" aria-selected>`                                    | `mode-tab-prototype`    |
| Share tab                 | `<button role="tab" aria-selected>`                                    | `mode-tab-share`        |
| Document name             | `<span aria-label="Document name">`                                    | `doc-title`             |
| Zoom readout              | `<div>` box, no role ([canvas-navigation.md](canvas-navigation.md) 6b) | `zoom-readout`          |
| Zoom field                | `<input type="text" aria-label="Zoom">` value `100%`                   | `zoom-readout-input`    |
| Zoom menu button          | `<button aria-label="Zoom menu, 100%">`, the caret                     | `zoom-menu-button`      |
| Windows/Linux menu button | `<button aria-label="Menu" ...>` (not rendered on macOS)               | `app-menu-button`       |
| Preview                   | `<button aria-label="Preview">`                                        | `preview-button`        |
| Mobile preview            | `<button aria-label="Preview on device">`                              | `mobile-preview-button` |
| Toolbar column            | `<div>` wrapper (no role) around the tools and panel toggles           | `toolbar-column`        |
| Toolbar                   | `<div role="toolbar" aria-label="Tools" aria-orientation="vertical">`  | `toolbar`               |
| Left panel                | `<aside aria-label="Panels">` (landmark `complementary`)               | `left-panel`            |
| Canvas area               | `<main aria-label="Canvas">`                                           | `canvas-area`           |
| Inspector                 | `<aside aria-label="Properties">` (landmark `complementary`)           | `inspector`             |
| Inspector empty state     | `<div>` inside inspector                                               | `inspector-empty`       |

The left panel slice (10b) adds more test ids: `panel-toggles`, `panel-toggle-*`, `left-panel-header`, `left-panel-title`, `left-panel-body`, `left-panel-empty` and `left-panel-resizer`. Section 11 is their source.

Notes: a `<nav>` with `role="toolbar"` overrides its role; use `<div role="toolbar">` instead to avoid the conflict (a toolbar is not a navigation landmark). The two `<aside>` elements each have a distinct label so they are distinguishable. There is exactly one `banner` and one `main`. Tabs have `aria-controls` omitted in 10a (no tab panels yet); add it when modes have panels. The hidden left panel is `hidden`, so it is excluded from the accessibility tree while closed, but the test id must still be present in the DOM (`toBeAttached`).

**E2E Layout landmarks test** asserts: each testid above is attached; `app-bar` role banner; `mode-tabs` has three `role=tab`; `mode-tab-design` has `aria-selected=true`; clicking `mode-tab-share` flips selection (share true, design false); `doc-title` has text `Untitled`; `zoom-readout-input` has the value `100%` ([canvas-navigation.md](canvas-navigation.md) section 6b); `inspector-empty` is visible; at 1440x900 the bounding boxes match section 1 (app bar height 40, toolbar width 48, inspector width 240, canvas area 1152x860).

## 6. Keyboard focus and focus ring

Tab order: mode tabs (a single tab stop on the selected tab, roving tabindex) -> zoom field -> zoom menu button ([canvas-navigation.md](canvas-navigation.md) section 6b) -> preview -> mobile preview -> toolbar (empty in 10a, skipped) -> canvas area (tabindex 0 on `main` so the canvas is reachable; the canvas itself later handles keys) -> inspector (no focusable content in 10a, skipped). Left panel is hidden so it is skipped; 10b inserts the panel toggles after the tools and the open panel's resizer before the canvas (section 11).

Tablist keys (WAI-ARIA tabs, automatic activation): Left/Right move to the previous/next tab with wraparound and select it; Home/End go to first/last. Selecting by arrow key moves focus with it.

Focus ring: `outline: var(--bp-focus-ring)` with `outline-offset: var(--bp-focus-ring-offset)`, shown on `:focus-visible` only (keyboard focus, not mouse clicks; the zoom field, a text field, shows it on any focus, [canvas-navigation.md](canvas-navigation.md) section 6b), never removed without replacement. Ring color `--bp-color-focus-ring` is 4.2:1 on chrome and 4.5:1 on white (needs 3:1). For tabs and any control touching a region edge use `outline-offset: -2px` (`--bp-focus-ring-offset-inset`) so it is not clipped. On the selected tab the offset is `-4px` so the ring sits just above the 2px accent underline and both stay visible.

## 7. Font loading

The UI should load Source Sans 3 itself via `@font-face` (already declared at the top of `tokens.css`) pointing at the bundled file `packages/render/assets/fonts/SourceSans3-Regular.ttf.woff2` (the same file the renderer uses, so it is bundled once and works offline; no CDN). The relative URL in `tokens.css` assumes the bundler resolves it from `packages/ui/src/theme/`; if the engineer prefers, import the file from the render package or copy it to `packages/ui/assets` (the UI/UX persona owns that folder; ask there). The file is the Regular instance only; the declared `font-weight: 200 900` range is correct only if it is a variable font. Check the file: if it is static Regular, declare `font-weight: 400` and add a SemiBold file (600) before relying on semibold (tabs, headings); until then the browser will synthesize bold, which is acceptable for 10a but noted as a follow-up. `font-display: swap`. The fallback stack is in `--bp-font-family`.

## 8. Tokens

Light theme only in 10a. Dark would be a second `[data-theme='dark']` block overriding the color tokens only (layout, type, spacing unchanged); not needed until requested. The canvas colors are exported from `packages/render/src/draw/theme.ts`; keep `--bp-color-pasteboard` and `--bp-color-accent` equal to `PASTEBOARD_COLOR` and `SELECTION_COLOR`. Canvas-side retuning (#100) must update both.

### Color

| Token                       | Value     | Use                                 |
| --------------------------- | --------- | ----------------------------------- |
| `--bp-color-chrome`         | `#f5f5f5` | app bar, toolbar, panels, inspector |
| `--bp-color-chrome-raised`  | `#ffffff` | inputs, menus                       |
| `--bp-color-chrome-hover`   | `#e8e8e8` | hover fill                          |
| `--bp-color-chrome-pressed` | `#dcdcdc` | pressed fill                        |
| `--bp-color-pasteboard`     | `#e5e5e5` | canvas area (= renderer)            |
| `--bp-color-separator`      | `#d4d4d4` | 1px region borders                  |
| `--bp-color-border-control` | `#8a8a8a` | control borders                     |
| `--bp-color-text-primary`   | `#2c2c2c` | text                                |
| `--bp-color-text-secondary` | `#5a5a5a` | secondary text                      |
| `--bp-color-text-disabled`  | `#8e8e8e` | disabled text                       |
| `--bp-color-text-on-accent` | `#ffffff` | text on accent fill                 |
| `--bp-color-accent`         | `#1473e6` | fills, underline (= renderer)       |
| `--bp-color-accent-text`    | `#0d66d0` | accent-colored text                 |
| `--bp-color-accent-hover`   | `#0d66d0` | accent fill hover                   |
| `--bp-color-focus-ring`     | `#1473e6` | focus ring                          |

### Type

| Role                     | Size / line height             | Weight |
| ------------------------ | ------------------------------ | ------ |
| App bar (doc name, zoom) | 14 / 20                        | 400    |
| Tab                      | 14 / 20                        | 600    |
| Panel heading            | 12 / 16, letter-spacing 0.02em | 600    |
| Body                     | 14 / 20                        | 400    |
| Small                    | 12 / 16                        | 400    |
| Home heading             | 24 / 32                        | 600    |

### Spacing, radii, sizes, layers

| Group              | Tokens                                                                                                                                                                                                                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Spacing (4px base) | `--bp-space-0..7` = 0, 2, 4, 8, 12, 16, 24, 32 px                                                                                                                                                                                                                                                            |
| Radii              | sm 2px, md 4px, lg 8px, round 9999px                                                                                                                                                                                                                                                                         |
| Layout             | app bar 40px, toolbar 48px, left panel 240px (200-400), inspector 240px, control height 28px, min window 960x600; panel header 40px, panel toggle 40 hit / 32 visual, resizer hit 8px, resize step 8px; Home: content max 880px, tile 160x176px, preview 96px, recent row 40px (`--bp-size-home-recent-row`) |
| Z-index            | canvas 0, panel 10, app bar 20, popover 100, modal 200, toast 300                                                                                                                                                                                                                                            |

## 9. Contrast (WCAG AA, computed)

| Foreground on background                        | Ratio      | Needs  | Pass                                    |
| ----------------------------------------------- | ---------- | ------ | --------------------------------------- |
| text-primary `#2c2c2c` on chrome `#f5f5f5`      | 12.8:1     | 4.5    | yes                                     |
| text-primary on white                           | 14.0:1     | 4.5    | yes                                     |
| text-secondary `#5a5a5a` on chrome              | 6.3:1      | 4.5    | yes                                     |
| text-secondary on white                         | 6.9:1      | 4.5    | yes                                     |
| text-primary on hover `#e8e8e8`                 | about 11:1 | 4.5    | yes                                     |
| accent-text `#0d66d0` on chrome                 | 5.0:1      | 4.5    | yes                                     |
| accent-text on white                            | 5.5:1      | 4.5    | yes                                     |
| text-on-accent white on accent `#1473e6`        | 4.5:1      | 4.5    | yes (just; use 14px semibold or larger) |
| accent `#1473e6` underline/focus ring on chrome | 4.2:1      | 3 (UI) | yes                                     |
| accent focus ring on white                      | 4.5:1      | 3 (UI) | yes                                     |
| border-control `#8a8a8a` on chrome              | 3.2:1      | 3 (UI) | yes                                     |
| border-control on white                         | 3.5:1      | 3 (UI) | yes                                     |
| accent `#1473e6` on pasteboard `#e5e5e5`        | 3.6:1      | 3 (UI) | yes                                     |
| text-disabled `#8e8e8e` on chrome               | 3.0:1      | exempt | n/a                                     |

Do not use plain accent `#1473e6` for small text on chrome (4.2:1); use `--bp-color-accent-text`. Separators are decorative and exempt.

## 10. Deferred

- 10b: left panel, specified in section 11.
- 10c: original SVG icon set (tools, commands, panels), replacing the CSS-drawn play and phone shapes. Spec: [icons.md](icons.md).
- 10d: Windows/Linux hamburger variant and baseline screenshots at 1440x900, specified in section 12.
- 10e: side-by-side comparison and sign-off (#56).
- Strings to catalog when i18n (#54) lands: tab labels (Design, Prototype, Share), `Mode`, `Document name`, `Untitled`, `Zoom`, `Zoom menu, {percent}` (since #14 slice 14e; `{percent}` is formatted as [canvas-navigation.md](canvas-navigation.md) section 3 says, and the field's value is `{percent}` alone), `Menu`, `Preview`, `Preview on device`, `Tools`, `Panels`, `Canvas`, `Properties`, `No selection`, `Select an object to see its properties.`, `Design canvas`. Icon-button labels come from the tables in [icons.md](icons.md) section 2.
- Later: Preview behavior (#46), mode behaviors, document rename, inspector sections (#20), toolbar tools (#15), dark theme.

## Needs Lance to check against XD

- App bar height (40px) and toolbar width (48px).
- Inspector width (240px) and left panel width (240px, min/max).
- Chrome background (`#f5f5f5`), separator color (`#d4d4d4`), hover/pressed fills.
- Active tab treatment (underline vs. filled/bold) and tab spacing.
- Whether the doc name is plain text or has a dropdown affordance in this position.
- Pasteboard gray `#e5e5e5` (already open in #100).
- Text sizes (14/12) and tab weight (600).
- Zoom readout box width and caret style.
- Minimum window size (960x600).
- Hamburger (10d): size, position and spacing next to the tabs, and whether Linux shows it (section 12.6).
- Left panel (10b): toggle order and position, the three shortcuts (section 11.2), active-open treatment, panel header height (40px), double-click reset to 240px, resizer behavior (no snap-to-collapse).
- Panel commands (12b): the View menu wording and the tooltip format with the shortcut (section 11.8.7).

## 11. Left panel (slice 10b)

Supersedes the 10a statements that the left panel is always hidden. Tokens added to `tokens.css`: `--bp-size-panel-toggle-hit: 40px`, `--bp-size-panel-toggle-visual: 32px`, `--bp-size-left-panel-header-height: 40px`, `--bp-size-left-panel-resizer-hit: 8px`, `--bp-size-left-panel-step: 8px`, `--bp-size-panel-toggle-indicator: 2px`. `--bp-size-left-panel-step` (8px, Shift = 32px) is mirrored by the `STEP` and `SHIFT_STEP` constants in `packages/ui/src/shell/leftPanelState.ts`, which do not read the token; change both together. Existing: `--bp-size-left-panel-width/min/max`.

### 11.1 Panel toggle buttons

- Placement: the toolbar column wrapper (no role, 48px wide, full height) has class `bp-toolbar-column` and `data-testid="toolbar-column"`. It holds the existing `role="toolbar"` tools div (`toolbar` testid, `height: 100%`, keeps 8px top padding) and a `<div role="group" aria-label="Panel toggles" data-testid="panel-toggles">`. The group is absolutely positioned at the bottom of the wrapper (`position: absolute; bottom: 0`, padding-bottom 8px, gap 4px, centered) and overlays the full-height tools toolbar. When real tools arrive (#15), the tool stack must not run under the bottom 136px. Toggles are not inside the tools toolbar, so arrow-key roving there is unaffected.
- Order top to bottom: Assets, Layers, Plugins. Ids `assets`, `layers`, `plugins`.
- Each button: 40x40 hit area, 32x32 visual (hit area is the button; the visual is a 32x32 box with `--bp-radius-md` centered inside it via padding), `type="button"`. Accessible names: `Assets`, `Layers`, `Plugins`. The hover tooltip (`title`) is the name, plus the shortcut where the panel has one (section 11.8.5). `data-testid`: `panel-toggle-assets`, `panel-toggle-layers`, `panel-toggle-plugins`.
- Semantics: toggle buttons with `aria-pressed="true|false"` and `aria-controls="left-panel"` (give the aside `id="left-panel"`). Not tabs: the panel can be fully closed (a tablist always has a selected tab), they live in the toolbar column, not beside their panel. Each button is its own tab stop (no roving).
- Temporary glyphs (icons are 10c): a single aria-hidden letter, `A`, `L`, `P`, 14px semibold, centered. 10c replaces the letter with an original SVG (`panel-assets`, `panel-layers`, `panel-plugins`, see [icons.md](icons.md)); the button, names and test ids do not change.
- States (visual box): rest transparent, text `--bp-color-text-secondary`; hover background `--bp-color-chrome-hover`, text primary; pressed (`:active`) background `--bp-color-chrome-pressed`; active-open (`aria-pressed="true"`) background `--bp-color-chrome-raised`, text primary, plus a 2px `--bp-color-accent` indicator bar (a `::before` on the button) on the button's left edge, 32px tall, centered on the button, so it sits 4px in from the toolbar column's edge (the same accent language as the active mode tab; Lance to check the bar position in the side-by-side); focus-visible ring per section 6 with offset `-2px` (inside the 40px hit box so the column does not clip it). Active-open + hover keeps the raised fill. All text pairs pass AA (section 9).

### 11.2 Behavior

- State: `openPanel: 'assets' | 'layers' | 'plugins' | null` and `width` (px). Default `null` and 240.
- Click a closed panel's button: open it (the previous one, if any, closes). Click the open panel's button: close (`null`). Only one panel is open at a time. Closing keeps `width`, and reopening restores it. All three panels share one width.
- Shortcuts: Layers Cmd/Ctrl+Y and Assets Cmd/Ctrl+Shift+Y are in the keymap ([ADR 0020](../adr/0020-keymap.md)), checked against XD's published shortcuts. On Windows, Ctrl+Y is Layers, as in XD, and Redo has no Ctrl+Y (ADR 0020 §3). Slice 12b makes them run the same toggle as a click, and adds the View menu items; section 11.8 is the spec. XD's table lists no Plugins key, so Cmd/Ctrl+Shift+P isn't bound (ADR 0020, Deferred); Plugins is reached by its button and the View menu only.
- Focus: opening or closing by button leaves focus on that button (no focus move into the panel). Switching panels keeps focus on the clicked button. The panel is not focus-trapped. Closing a panel while focus is inside it, by any route (button, shortcut or menu), moves focus to that panel's toggle, so focus never drops to `body`; section 11.8.2 has the full rules (12b).
- Tab order: tools -> Assets -> Layers -> Plugins toggles -> (panel, when open: the resizer; panel content has no focusables in 10b) -> canvas area. The header title is not focusable.

### 11.3 Panel content (10b)

- Open panel: `<aside id="left-panel" aria-label="Panels">` (the 10a label is unchanged). When closed it is `hidden`.
- Header (`data-testid="left-panel-header"`): 40px high, horizontal padding 12px, bottom 1px separator (inset), contains `<h2 data-testid="left-panel-title">` with the panel name (`Assets`, `Layers`, `Plugins`), panel-heading type (12/16, 600, 0.02em), `--bp-color-text-primary`, vertically centered, single line ellipsis.
- Body (`data-testid="left-panel-body"`): fills the rest, `overflow: hidden` in 10b. Empty state `data-testid="left-panel-empty"`: padding-top 24px, centered, small type (12/16), `--bp-color-text-secondary`, text `<Title> will appear here.` (e.g. `Layers will appear here.`). No other content; real panels are later issues.
- Panel box: `position: relative; width: var(--bp-left-panel-current)` (inline custom property set from state); `box-sizing: border-box`; right separator inside the width; `z-index: var(--bp-z-panel)` so the resizer hit area overlaps the canvas.

### 11.4 Resize and collapse

- Splitter: `<div role="separator" aria-orientation="vertical" aria-label="Resize panel" aria-valuenow={width} aria-valuemin="200" aria-valuemax="400" tabIndex={0} data-testid="left-panel-resizer">` as the last child of the panel (so it renders only when open). Absolutely positioned on the right edge, full height, `--bp-size-left-panel-resizer-hit` (8px) wide, centered on the 1px separator (4px inside the panel, 4px over the canvas), transparent, `cursor: col-resize`, `touch-action: none`. Hover and dragging: a 2px accent line over the separator (`--bp-color-accent`); focus-visible: the same 2px line; no outline is drawn (the line is the visible indicator, 4.2:1 on chrome, which meets 3:1 for UI components). While dragging, the resizer has `data-dragging="true"` (which shows the line) and `cursor: col-resize` and `user-select: none` are set on `document.body`; all three are cleared when the drag ends, when the panel closes during the drag (section 11.8.1) or when the component unmounts.
- Pointer: `pointerdown` captures the pointer; width = `clientX - panelLeft` (panel left edge measured at drag start, 48 in practice), rounded to integer, clamped to 200-400, applied live. Dragging past the limits stays clamped; there is no snap-to-collapse (closing is only via the toggle button). `pointerup`/`pointercancel` ends the drag and persists once.
- Keyboard (separator focused): Left/Right change width by 8px (Shift = 32px), Home = 200, End = 400, all clamped; `aria-valuenow` follows. Enter resets to 240.
- Double-click on the splitter: reset to 240 (the default).
- Auto-collapse: none. The canvas shrinks to whatever remains; at the 960px minimum window with the maximum panel it is 960 - 48 - 400 - 240 = 272px wide (still usable). Below 960 the web build scrolls (section 4).
- Grid: the second column stays `auto`; the open panel sets the width through its own inline width, the closed panel is `display: none` (0px). The canvas is `minmax(0, 1fr)`, so it shrinks.

### 11.5 Persistence

- Per-installation UI preference, not part of any document. Storage: `localStorage` key `bp.ui.leftPanel` (works in the web build and the Tauri webview).
- Value: JSON `{"v":1,"open":"layers","width":240}`; `open` is `"assets" | "layers" | "plugins" | null`.
- Read once synchronously on first render (lazy state initializer, no flash of the default). Write on every committed change: toggle click, keyboard step, end of a drag (not on every pointermove).
- Invalid input falls back per field: unparsable JSON, wrong `v`, or non-object returns defaults (`null`, 240); unknown `open` becomes `null`; non-finite or non-numeric `width` becomes 240; out-of-range `width` is clamped to 200-400 (and rounded). Never throws.
- All `localStorage` access (get, set, and `window.localStorage` itself, which can throw under blocked storage) is in try/catch; on failure the UI works with in-memory state only.
- Implement the parse/serialize/clamp and a `togglePanel` reducer as pure functions in `packages/ui/src/shell/leftPanelState.ts` so they unit test without the DOM.

### 11.6 Layout expectations at 1440x900 (E2E)

| State                  | toolbar column | left panel | canvas area | inspector |
| ---------------------- | -------------- | ---------- | ----------- | --------- |
| closed (default)       | 48 x 860       | not shown  | 1152 x 860  | 240 x 860 |
| Layers open at 240     | 48 x 860       | 240 x 860  | 912 x 860   | 240 x 860 |
| Layers open at 400 max | 48 x 860       | 400 x 860  | 752 x 860   | 240 x 860 |

The three toggle buttons are 40x40 each, 4px apart, horizontally centered in the 48px column (x = 4), the last one's bottom edge 8px above the window bottom (y bottom = 892).

### 11.7 Tests

Strings: the 10b UI strings (`Panels`, `Resize panel`, `Panel toggles`, the toggle names and the `<Title> will appear here.` message) are hard-coded English for now. They move to the string catalog when i18n (#54) lands; the empty-state message then needs a parameterized message instead of string concatenation.

E2E (`e2e/left-panel.spec.ts`), **Panel toggle and resize persist across reload**:

1. Fresh storage: `left-panel` attached and not visible, all three toggles `aria-pressed=false`, canvas 1152x860.
2. Click `panel-toggle-layers`: `left-panel` visible, 240 wide, `left-panel-title` text `Layers`, toggle `aria-pressed=true`, canvas 912x860, focus remains on the toggle.
3. Click `panel-toggle-assets`: title `Assets`, assets pressed, layers not pressed (only one open).
4. Click `panel-toggle-assets` again: panel hidden, canvas 1152 wide.
5. Open Layers, drag `left-panel-resizer` +100px: panel width 340 (+/-1), `aria-valuenow` 340; drag far past the edge to the right: 400; far to the left: 200.
6. Keyboard: focus the resizer, ArrowRight, width 208; Home 200; End 400; double-click resets 240.
7. Set width 320, `page.reload()`: Layers still open, width 320, `panel-toggle-layers` pressed, canvas 1440-48-320-240 wide.
8. Close the panel, reload: stays closed; reopen: width is still 320.
9. Corrupt storage (`localStorage.setItem('bp.ui.leftPanel','{nope')` or `{"v":1,"open":"x","width":9999}` before reload): defaults for the first (closed, 240), and closed with width 400 for the second.
10. Tab order: Tab from the last tool/preview area reaches Assets, Layers, Plugins toggles in order, then (panel open) the resizer, then canvas area.

Unit (pure module): parse missing/garbage/wrong version/unknown open/NaN/string width/out-of-range (clamps 100 -> 200, 999 -> 400)/valid round-trip; serialize shape; `togglePanel` (closed to open, open to other, same to closed); `clampWidth` and `stepWidth` (8, shift 32, Home, End); a component test that storage throwing (`getItem`/`setItem` mocked to throw) still renders and toggles.

### 11.8 Panel commands and shortcuts (slice 12b)

Issue #12, slice 12b. `view.panel.layers`, `view.panel.assets` and `view.panel.plugins` stop being planned and become built commands. They are reached three ways: the keymap (Layers `Mod+Y`, Assets `Mod+Shift+Y`, Plugins unbound as ADR 0020 decided), the View menu (the hamburger on Windows, Linux and the web, and the native bar on macOS, ADR 0018), and the toggle buttons, which already work (11.1). Nothing about the panel's look changes.

#### 11.8.1 What a command does

- Each command does exactly what a click on its toggle does (11.2): if that panel is closed it opens (closing any other), and if it is the open panel it closes. One code path for all three routes: the button's `onClick`, the keymap and the menu all call `togglePanel(id)`.
- The width is shared and kept: opening by command uses the stored width; closing keeps it for the next open.
- Persistence is the same as a click: every run writes `bp.ui.leftPanel` once (11.5). After `Mod+Y` from the default state the stored value is `{"v":1,"open":"layers","width":240}`.
- Enabled whenever no dialog is open (the existing `isEnabled` rule). A running file command (`busy`) or the selection doesn't disable them. Disabled means: the key is ignored and the menu row is greyed.
- A held key toggles once: the bindings don't set `repeat`, so a repeat runs nothing (ADR 0020 §1). The panel doesn't flicker while `Mod+Y` is held.
- Closing during a resizer drag (pointer still down, then `Mod+Y`): the panel closes; the width reached so far is kept and saved with the close; `data-dragging`, and `cursor` and `user-select` on `document.body`, are cleared at once. Releasing the pointer afterwards changes nothing. (The resizer unmounts here while `LeftPanel` stays mounted, so its unmount cleanup doesn't cover this case.)

#### 11.8.2 Focus

"Inside the panel" means `#left-panel` contains `document.activeElement`. Today the only focusable element there is the resizer; real panel content (#24 and later) is covered by the same rules.

1. **Closing with focus inside the panel** moves focus to the toggle of the panel that just closed, by every route. The key and the macOS native menu (the page keeps its focus while the native menu is used) are the cases that need it. A click needs it too: WebKit doesn't focus a button on click, so focus would otherwise stay on the resizer and drop to `body` when it unmounts. Focus moves after the panel content is gone (in the same commit, so `body` is never the active element in between). The ring follows the browser's `:focus-visible` rule (section 6); after a key it shows.
2. **Closing with focus elsewhere** (the canvas area, any toggle, the menu button, a text field) leaves focus where it is.
3. **Switching panels** (Layers open, `Mod+Shift+Y`) with focus inside the panel: if the focused element is still in the document afterwards, focus stays on it. The resizer is shared by all three panels and stays mounted, so focus stays on it, and its `aria-valuenow` is unchanged. If the focused element belonged to the old panel's content and is gone, focus moves to the toggle of the panel that is now open (from there, Tab reaches its content). Switching with focus elsewhere leaves focus where it is.
4. **Opening** by key or menu never moves focus into the panel. With the key, focus stays where it was. From the hamburger menu, focus goes where app-menu.md section 5 sends it after any row (the menu button if the menu was opened from the keyboard, otherwise the canvas area), and that is decided before the command runs. So focus is never inside the panel when a hamburger row runs, and rule 1 never fires from it.
5. No live-region announcement: the toggle's `aria-pressed` changes, and that is enough for this slice (the panels have no content yet).

#### 11.8.3 Text fields, dialogs and open menus

ADR 0020 §6 already decides this, and the panel commands follow it with no exception: with focus in text entry (an `input`, a `textarea` or a contenteditable element), with a dialog open, or with an in-app menu open, `Mod+Y` and `Mod+Shift+Y` are neither run nor prevented, so the panel doesn't change and the key reaches the field or the browser (on Windows, Ctrl+Y in a text field is the field's own redo). Only file commands run from text fields. The shell has no text field yet, so E2E injects one, as `e2e/keymap.spec.ts` does for tool keys.

#### 11.8.4 View menu rows

- Rows stay where they are (View: Layers, Assets, Plugins) with keys from `shortcutFor`: `⌘Y` and `⇧⌘Y` on macOS, `Ctrl+Y` and `Ctrl+Shift+Y` elsewhere, none for Plugins.
- Labels follow the existing rule for built two-state items (`resolveMenu`'s comment, app-menu.md section 12, "Labels that show two states"): the verb the click will perform, never a slash. `Hide Layers Panel` when Layers is the open panel, otherwise `Show Layers Panel`; the same for `Assets` and `Plugins`. So with Layers open the rows read `Hide Layers Panel`, `Show Assets Panel`, `Show Plugins Panel`, and choosing `Show Assets Panel` switches.
- No check marks: `checked` stays `null`. That keeps the change minimal: no check column appears in the View panel, and the native bar keeps refusing a non-null `checked` (ADR 0018 §2). The label already says the state.
- The label needs the open panel, so the state that labels read gains it as a primitive (`PanelId | null`), which keeps the field-by-field comparison. The hamburger reads it when it opens; the panel can't change while it is open, because keys don't run with a menu open. The native bar must update the three labels whenever the panel changes, by any route (button, key or menu), not only on editor changes.

#### 11.8.5 Tooltips and `aria-keyshortcuts` on the toggles

The formatter exists (`formatKeys`, `ariaKeyshortcuts` in `commands/shortcuts.ts`), so 12b adds the keys to the two bound toggles now. This takes these three buttons out of ADR 0020's "tooltips with shortcut labels" deferral; the tools' tooltips stay with #15.

| Toggle  | `title` on macOS | `title` on Windows/Linux | `aria-keyshortcuts` (mac / other)  |
| ------- | ---------------- | ------------------------ | ---------------------------------- |
| Assets  | `Assets (⇧⌘Y)`   | `Assets (Ctrl+Shift+Y)`  | `Meta+Shift+Y` / `Control+Shift+Y` |
| Layers  | `Layers (⌘Y)`    | `Layers (Ctrl+Y)`        | `Meta+Y` / `Control+Y`             |
| Plugins | `Plugins`        | `Plugins`                | none (attribute absent)            |

- Built from `shortcutFor(id, os)` with the page's OS (after `?os=`), never typed in: `${name} (${formatKeys(keys, os)})`, and the name alone when there is no key.
- The accessible name stays exactly `Assets`, `Layers`, `Plugins` (`aria-label`). The tooltip then becomes the accessible description, which is acceptable.

Strings: the labels `Show {panel} Panel` and `Hide {panel} Panel` (`panelCommand` in `app-commands.ts`) and the tooltip format `{name} ({keys})` (`toggleHint` in `Workspace.tsx`) are built by joining strings in code, as hard-coded English for now. When i18n (#54) lands they move to the string catalog as whole messages with placeholders (six labels, or two messages with a panel-name parameter, and one tooltip message), not as joined pieces, so a translator can reorder them.

#### 11.8.6 Tests

Unit (Vitest):

- The three commands are built, not planned. Enabled with no dialog, also while `busy`; disabled while a dialog is open, and `runCommand` returns false then.
- Running each calls `togglePanel` with its own id. Labels: `Show <X> Panel` when another or no panel is open, `Hide <X> Panel` when X is open, for all three. `resolveMenu` gives `checked: null` and keys `Mod+Y`, `Mod+Shift+Y`, `null`. `mac-menu.fixture.json` reads `Show ... Panel` for the closed state. The state comparison sees a panel change.
- The native bar sends a label update for the three ids when the panel changes.
- Listener: `Mod+Y` and `Mod+Shift+Y` now log `ran`, not `planned`; with an `input` focused they are neither run nor prevented; a repeat runs nothing.
- `Workspace` component, with the left panel state in place:
  - Focus the resizer, run the Layers command: `panel-toggle-layers` has focus.
  - Focus the canvas area, run it: the canvas area keeps focus.
  - Focus the resizer, run the Assets command with Layers open: the resizer keeps focus.
  - Closing mid-drag clears `body`'s `cursor` and `user-select`.
  - `title` and `aria-keyshortcuts` per the 11.8.5 table for `mac` and `windows`; the accessible names are unchanged.

E2E (`e2e/left-panel.spec.ts`), **Panel commands by key and menu**, for `?os=mac` and `?os=windows`, keys pressed with `pressKeys` from `e2e/support/keys.ts`, fresh storage at the start:

1. Focus `canvas-area`. Press `Mod+Y`: `left-panel` visible, 240 wide, title `Layers`, `panel-toggle-layers` `aria-pressed=true`, canvas 912 wide. Focus is still `canvas-area`. The last keymap log entry is `view.panel.layers` with outcome `ran`. Storage is `{"v":1,"open":"layers","width":240}`.
2. Press `Mod+Shift+Y`: title `Assets`; Assets pressed, Layers not; focus still `canvas-area`.
3. Press `Mod+Shift+Y` again: panel hidden, canvas 1152 wide, storage `open` is `null`, focus still `canvas-area`.
4. Press `Mod+Y`, focus `left-panel-resizer`, press End (width 400). Press `Mod+Shift+Y`: title `Assets`, the resizer still has focus, `aria-valuenow` 400.
5. Press `Mod+Shift+Y`: panel hidden; the active element is `panel-toggle-assets` (not `body`), and it matches `:focus-visible` (the ring shows after a key, 11.8.2 rule 1). Press `Mod+Y`: Layers opens at 400.
6. Focus the resizer, press `Mod+Y`: closed, `panel-toggle-layers` has focus and matches `:focus-visible`. Reload: still closed.
7. Focus `panel-toggle-plugins`, press `Mod+Y` twice: Layers opens, then closes; focus stays on the Plugins toggle both times.
8. Open Layers, focus the resizer, click `panel-toggle-layers`: closed, and `panel-toggle-layers` has focus in Chromium, Firefox and WebKit.
9. Open Layers, press the pointer on the resizer, move to the page x = 48 + 300 (width 300; an absolute x, as the 10b drag test does, since the resizer's measured centre isn't exactly at 288), press `Mod+Y` with the button held: panel hidden; `document.body.style.cursor` and `userSelect` are empty. Release, then press `Mod+Y`: width 300.
10. Inject and focus an `<input>`, press `Mod+Y` and `Mod+Shift+Y`: panel unchanged, keymap log empty, and the keydown's `defaultPrevented` is false (the bubble-phase recorder of `e2e/keymap.spec.ts`).
11. Tooltips: the 11.8.5 table for the page's OS. `getByRole('button', { name: 'Layers', exact: true })` still finds the toggle.

E2E, **View menu toggles panels** (`?os=windows`, hamburger):

12. Open the menu by click, open View: the rows read `Show Layers Panel` (`Ctrl+Y`), `Show Assets Panel` (`Ctrl+Shift+Y`), `Show Plugins Panel` (no key), and none is a `menuitemcheckbox`. Click `Show Layers Panel`: Layers open, the menu closed, focus on `canvas-area`.
13. Reopen View: the rows read `Hide Layers Panel` and `Show Assets Panel`. Click `Show Plugins Panel`: title `Plugins`, Layers not pressed.
14. Open the menu from the keyboard (focus `app-menu-button`, Enter), go to View, then `Hide Plugins Panel`, Enter: panel hidden, focus on `app-menu-button`.

The existing keymap E2E table expects `ran` for the two panel keys. Building a command opens no picker or prompt, so no page of its own is needed.

#### 11.8.7 Lance to verify (against XD)

- **Lance to verify:** XD's View menu wording for the panels, and whether it shows a check mark rather than a Show/Hide verb (unverified; we follow our own two-state rule).
- **Lance to verify:** whether XD's panel button tooltips show the shortcut, and in what form (`Layers (⌘Y)` here is our choice).
- **Lance to verify:** whether XD moves focus when Cmd+Y closes the Layers panel while the panel has focus (recollection is missing; the rule above is ours, for accessibility).
- **Lance to verify (macOS desktop, ADR 0018 checklist):** View > Hide Layers Panel with the resizer focused leaves focus on the Layers toggle, and the item's label flips after Cmd+Y.

## 12. Windows/Linux app bar and baseline screenshots (slice 10d)

Adds the hamburger menu button for non-macOS platforms and the screenshot baselines that feed #56. The menu tree itself is #11 (blocked on the command system #6); in 10d the button is inert. Native window caption buttons (minimize, maximize, close) stay native window decorations on every platform: out of scope, the app bar draws nothing for them.

### 12.1 Which platforms show it

- Shown on Windows and Linux. Hidden on the **desktop app on macOS** while the native menu bar (#11c) is shown, which takes its place; if the bar can't be shown, the button appears (app-menu.md section 1, ADR 0018 §7). The web build on a Mac shows it, because a browser has no native bar (amended by [app-menu.md](app-menu.md) section 1). Unknown platforms (for example mobile browsers) get the Windows/Linux variant, because they have no native menu bar.
- Detection (pure function `detectOs(nav): 'windows' | 'mac' | 'linux'` in `packages/ui/src/shell/platform.ts`, unit tested with fake navigators): lowercase `navigator.userAgentData?.platform` if present, else `navigator.platform`, else `navigator.userAgent`; contains `mac` or `iphone`/`ipad` gives `mac`; contains `win` gives `windows`; anything else gives `linux`. Evaluated once at first render (lazy initializer), no flash. Same code in the web build and the Tauri webview.
- Test override: URL query `?os=windows|mac|linux`. It is honored only when `import.meta.env.DEV` is true or the build mode is `e2e` (`vite build --mode e2e`, which `playwright.config.ts` already uses); production builds ignore it, so end users cannot change the variant by URL. Invalid values are ignored (fall back to detection). The result is exposed as `data-os="windows|mac|linux"` on the `workspace` root so tests and screenshots can assert it. The override is read once; it does not persist (no storage).

### 12.2 The button

- Placement: first child of the left zone, before the mode tabs (outside the `role="tablist"`, so it is not a tab). The left zone is a flex row, `align-items: stretch`, gap `--bp-space-3` (8px) between the button and the tablist. Tabs therefore start at x = 8 + 40 + 8 = 56 on Windows/Linux (8 on macOS). The centered document name is unaffected (`1fr auto 1fr`).
- Size: 40x40 (full bar height, square, `--bp-size-app-bar-height` both ways). The hover fill covers the whole 40x40 box with radius 0, as the tabs do. Icon `cmd-menu` at the 20px (`md`) size, centered (new use of an existing registry entry; no new drawing needed, the drawing rules of [icons.md](icons.md) section 1 apply: three equal horizontal lines, 1.5px stroke, round caps, `currentColor`). Update the `cmd-menu` row in icons.md section 2.3 and the summary table (section 2.5) to "yes: `app-menu-button`" when implemented.
- Element: `<button type="button" aria-label="Menu" aria-haspopup="menu" aria-expanded="false" title="Menu" data-testid="app-menu-button">`. `aria-expanded` follows the menu (`true` while it is open); the button has no `aria-disabled` since #11 ([app-menu.md](app-menu.md)).
- Absent on the macOS desktop app while its native bar is shown: not rendered at all (not hidden), so `app-menu-button` has count 0 there.
- States: rest icon `--bp-color-text-secondary`; hover fill `--bp-color-chrome-hover`, icon `--bp-color-text-primary`; focus-visible ring per section 6 with offset `-2px`; pressed fill `--bp-color-chrome-pressed` is reserved for #11 (inert in 10d, like the other inert buttons: hover fill only, no pressed state, default cursor). When #11 opens the menu: fill `--bp-color-chrome-pressed` while `aria-expanded="true"`.
- Inert behavior in 10d: click, Enter and Space do nothing (no handler, no navigation). Focusable and in the tab order.
- Keyboard focus order (Windows/Linux): hamburger -> selected mode tab -> zoom field -> zoom menu button -> preview -> mobile preview -> (unchanged from section 6). On macOS the first stop is the selected tab as before. Opening shortcut (Alt/F10 menu mnemonics) is #11/#12.
- Contrast: text-secondary on chrome 6.3:1 and primary on hover about 11:1 (section 9); icon needs 3:1, passes.
- Strings: `Menu` joins the i18n catalog list (section 10).

### 12.3 E2E (extends `e2e/shell.spec.ts`)

**App bar platform variant**: with `?os=windows` and `?os=linux`: `workspace` has `data-os` equal to the value; `app-menu-button` is visible, 40x40, its left edge at x=8, `aria-label` `Menu`, `aria-haspopup=menu`, `aria-expanded=false` (and no `aria-disabled`); it is outside `mode-tabs` (mode-tabs still has exactly three `role=tab`); `mode-tab-design` left edge at x=56; clicking the button opens the menu (`aria-expanded=true`, a `role=menu` in the page; see [app-menu.md](app-menu.md)), and Escape closes it again; Tab from the page start focuses `app-menu-button` first, the next Tab the selected tab. With `?os=mac` (web build): `app-menu-button` is present, as for the other values, and `mode-tab-design` left edge is at x=56 (amended by app-menu.md section 1; on the desktop app on macOS the button is not rendered and the tab is at x=8). Without the param (chromium project only): `data-os` matches the platform the browser itself reports. Playwright's Desktop Chrome profile reports Windows, so it gives `windows` there, not `linux`; the test reads `userAgentData.platform` / `navigator.platform` in the page and asserts against that. An invalid value (`?os=beos`) falls back to the same detected value. Unit: `detectOs` table (Win32, MacIntel, Linux x86_64, `userAgentData.platform` `Windows`/`macOS`, empty, iPad) and override parsing.

### 12.4 Baseline screenshots at 1440x900 (feeds #56)

Purpose: a reviewable, repeatable image set of BP's shell that Lance lays next to his XD captures (which stay outside GitHub). Pixel-diff assertions against XD are #56's job, not 10d's. 10d only produces the BP side.

- Location: `docs/ui/baselines/*.png`, committed. Produced on demand by a committed capture spec `e2e/baselines.spec.ts` that is skipped unless `BP_CAPTURE_BASELINES=1`, run with `pnpm baselines` (which sets `BP_CAPTURE_BASELINES=1` and runs `e2e/baselines.spec.ts` on the chromium project). Chromium only; viewport 1440x900, `deviceScaleFactor: 1`, `reducedMotion: 'reduce'`, locale `en-US`, fresh `localStorage` per shot, wait for `document.fonts.ready` before capturing, `page.screenshot({ path, animations: 'disabled', caret: 'hide' })` (full window, not an element). Move the pointer to (0,0) and blur the focus before each shot so no hover or focus ring shows, except the dedicated focus shot below.
- The spec fails (not skips) if a capture is not 1440x900.
- Files (all at `?os=<os>` as noted; open states set by clicking the real toggles, not by seeding storage):

| File                           | State                                                           |
| ------------------------------ | --------------------------------------------------------------- |
| `shell-mac-default.png`        | `?os=mac`, Design tab, left panel closed, nothing selected      |
| `shell-windows-default.png`    | `?os=windows`, same state, hamburger visible                    |
| `shell-mac-assets.png`         | `?os=mac`, Assets panel open at 240                             |
| `shell-mac-layers.png`         | `?os=mac`, Layers panel open at 240                             |
| `shell-mac-plugins.png`        | `?os=mac`, Plugins panel open at 240                            |
| `shell-mac-prototype.png`      | `?os=mac`, Prototype tab selected, panel closed                 |
| `shell-windows-menu-focus.png` | `?os=windows`, keyboard focus on the hamburger (shows the ring) |

Linux is not captured separately (identical to Windows apart from the OS decorations, which are not in the page).

- Regeneration rule: any PR that intentionally changes shell visuals reruns the capture and commits the changed PNGs; the PR description notes which. Reviewers (UI/UX) check the diff by eye; Lance does the side-by-side.
- CI: there are no pixel assertions on these files in CI. Golden assertions (`toHaveScreenshot`) are out of scope here, because baselines made off-CI would not match CI font and antialiasing rendering. If wanted later, #56 can add them with baselines generated in the CI image (a manual workflow that uploads the PNGs), as a separate decision.
- The capture spec is excluded from the normal `pnpm e2e` run by the env skip, so it adds no CI time and no flakiness.

### 12.5 Deferred

Menu contents, opening, keyboard access and `aria-expanded` toggling (#11, #12); a user-visible setting to force the variant (not planned); dark theme captures; inspector-with-selection and canvas captures (after #20 and the artboard work).

### 12.6 Lance to verify (against XD on Windows)

- **Lance to verify:** hamburger button size (40x40 here), its left offset (8px) and the gap to the first tab (8px).
- **Lance to verify:** whether the hamburger has a hover/pressed fill, and whether XD shows an expanded (pressed) state while the menu is open.
- **Lance to verify:** icon weight and size (20px, 1.5px stroke) and its color at rest.
- **Lance to verify:** whether Linux builds should show the same hamburger (assumed yes, as XD has no Linux build).
- **Lance to verify:** whether the document name stays truly centered on Windows or shifts when the hamburger is present (assumed centered).
- **Lance to verify:** which shell states he wants in the baseline set beyond the seven in 12.4 (for example the panel toggles hovered, the 400px max panel).
