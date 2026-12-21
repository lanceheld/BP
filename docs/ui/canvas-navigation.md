# Canvas navigation, issue #14

Look and interaction spec for moving around the canvas: the zoom commands, the zoom readout, pointer panning and zooming, the zoom dropdown and the Zoom tool. Written in our own words. **Slice 14a** (sections 1 to 4) built the view state, the zoom commands and the live readout; **slice 14b** (section 5) the pointer navigation. **Slice 14c** (section 6) the zoom dropdown. The later slices are listed in section 7.

We have no XD captures. The zoom steps, the fit padding, the readout's number format and where keyboard zooms are anchored are **judgment, not measured**, and listed for Lance's side-by-side check in section 8. The keys are the keymap's ([ADR 0020](../adr/0020-keymap.md)).

## 1. The view state

- The canvas draws the page in a **viewport**: a zoom (2.5% to 6400%, `MIN_ZOOM` and `MAX_ZOOM` in `@bp/render`) and a pan in CSS pixels, as `documentToScreen` maps them.
- The viewport lives in the runtime's **view store** (`packages/ui/src/canvas/viewStore.ts`), with the canvas's CSS size as the canvas last reported it. It is per window and **not saved**, in the document or anywhere else: a new window or a reload starts at 100% with no pan, and New, Open and Close (which leaves a blank document on the web) reset it to that. Save, Save As and Revert keep it. (Whether Open should fit the document instead, as XD may, is a later decision; section 8.)
- Every route goes through the store: the zoom commands (keys, the View menu, the hamburger, the macOS bar and the canvas context menu's Zoom submenu), the pointer and Space (section 5), and later the dropdown. The canvas draws the store's viewport; the readout shows its zoom.
- The store clamps the zoom and refuses a pan that isn't a finite number, so nothing can leave the canvas in a state it can't draw.

## 2. The zoom commands

| Command           | Mac / Windows and Linux key        | Does                                                                                    | Enabled when                  |
| ----------------- | ---------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------- |
| Zoom In           | Cmd/Ctrl+= (also Cmd/Ctrl+Shift+=) | The next step up the zoom ladder, about the canvas center                               | The zoom is below 6400%       |
| Zoom Out          | Cmd/Ctrl+-                         | The next step down, about the canvas center                                             | The zoom is above 2.5%        |
| Zoom to Fit       | Cmd/Ctrl+0                         | Fits every visible top-level object of the page (artboards and loose objects), centered | The page has a visible object |
| Zoom to Selection | Cmd/Ctrl+3                         | Fits the selected objects (hidden ones too, since they are selected), centered          | Something is selected         |
| 100%              | Cmd/Ctrl+1                         | 100%, about the canvas center                                                           | Always                        |
| 200%              | Cmd/Ctrl+2                         | 200%, about the canvas center                                                           | Always                        |

All six are off while a dialog is open, as every command is. The keys are skipped in text fields and while a menu is open (app-menu.md section 9).

- **The zoom ladder** (`ZOOM_STEPS`): 2.5, 3.125, 4.17, 6.25, 8.33, 12.5, 16.67, 25, 33.33, 50, 66.67, 100, 150, 200, 300, 400, 600, 800, 1200, 1600, 2400, 3200, 4800 and 6400%. From a zoom between two steps (after a fit), Zoom In goes to the next step above it and Zoom Out to the next one below. At either end the command is disabled. The list gives exact values (4.17 is 1/24); the readout rounds them (section 3: `4.2%`).
- **About the canvas center:** the page point in the middle of the canvas stays in the middle. Before the canvas has a size (it hasn't loaded yet), the anchor is the canvas's top-left corner, which is the page origin only while there is no pan.
- **Fitting** leaves 40 CSS px (`FIT_PADDING_PX`) between what it fits and each edge of the canvas, on the side that limits the zoom; the other side is centered. Bounds include strokes. A line fits by its length; a single point keeps 100% and is centered. A canvas that is 80 px (twice the padding) or less on either side fits with no padding. The zoom is clamped, so a tiny object stops at 6400%.
- Zooms are instant. No animation.
- Before the canvas has a size, Zoom to Fit and Zoom to Selection are enabled but do nothing (in practice the canvas has a size before anyone can press a key).

## 3. The zoom readout

- The app bar's readout (shell-layout.md section 1) shows the live zoom: whole percents (`100%`, `67%`, `6400%`), and one decimal below 10% (`8.3%`, `2.5%`), with trailing zeros dropped (`5%`).
- Its accessible name follows it: `Zoom, 67%`.
- Slice 14a left it **inert** (`aria-disabled="true"`, nothing on activation). Slice 14c makes it the zoom dropdown's button (section 6), and widens its box to 76px (`--bp-size-zoom-readout-width`): four-digit zooms (`1200%` to `6400%`) are about 39px wide in Source Sans 3 at 14px, which ran about 3px into the left padding at 72px.
- A zoom from the keyboard isn't announced to screen readers (only the readout's name changes). Slice 14c decides this in section 6 (no live region).

## 4. Tests (slice 14a)

- Unit: the zoom math in `packages/render/src/viewport.test.ts` (the ladder, stepping from between steps, clamping, anchoring at the center, fitting); the commands' math on documents in `packages/ui/src/canvas/zoom.test.ts`; the store in `viewStore.test.ts`; enablement in `app-commands.test.ts`; the readout in `Workspace.test.tsx`.
- E2E (`e2e/zoom.spec.ts`): each zoom key sets the expected zoom, in the renderer and the readout; Zoom In and Out keep the canvas center fixed and stop at the ends; Zoom to Fit and Zoom to Selection frame the expected boxes; the View menu runs the same commands.

## 5. Pointer navigation (slice 14b)

Everything here changes the view store, so the canvas, the readout and the next zoom command all follow it. `packages/ui/src/canvas/navigation.ts` listens on the window, and `App` connects it once; the math is in `@bp/render` (`wheelDeltaPx`, `wheelPan`, `wheelZoom`).

| Input                                               | Does                                                                                                                        |
| --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Two-finger scroll on a trackpad, or the mouse wheel | Pans: the content moves with the fingers, as a page scrolls. Shift+wheel pans sideways                                      |
| Pinch, or Cmd/Ctrl+scroll                           | Zooms, anchored at the pointer: the page point under the pointer stays under it                                             |
| Space held + drag with the left button              | Pans with the pointer. Letting go of Space ends the pan; letting go of the button leaves Space held, ready for another drag |
| Drag with the middle button                         | Pans with the pointer                                                                                                       |

- **Where:** the wheel and pinch act only over the canvas. Over the canvas the page never scrolls and the browser never zooms the page, even while nothing can pan.
- **Zoom by wheel:** the zoom is multiplied by `exp(-delta × 0.01)` (`WHEEL_ZOOM_RATE`), with each event's delta limited to 25 px (`WHEEL_ZOOM_MAX_DELTA`). A pinch, which browsers send as small Ctrl+wheel steps, zooms smoothly; one mouse notch (about 100 px) zooms in by about 28% (`100%` → `128%`) or out to about 78% (`100%` → `78%`). It isn't snapped to the zoom ladder; Zoom In and Out step from wherever it is. Line-mode wheels (Firefox's mouse wheel) count 16 px a line.
- **Safari and the macOS desktop app:** WebKit sends a pinch as gesture events, not Ctrl+wheel. A pinch scales the zoom it started at by the gesture's scale, anchored at the pinch.
- **Space:** it pans when focus is nowhere in particular (on load) or in the canvas area (after a click on the canvas). In a text field it types a space, and on a focused button it presses the button, as usual. Space with Ctrl, Alt or Cmd does nothing here. Holding Space doesn't scroll the page.
- **Cursors:** while Space is held, the canvas shows the open-hand cursor (CSS `grab`); during a pan, Space or middle button, the closed hand (`grabbing`). They come from `data-bp-pan` on the canvas host, `ready` or `active`. These are the system's own cursors, not drawn ones.
- **Blocked:** while a dialog or a menu is open, nothing pans or zooms. A wheel over the canvas while the context menu is open closes the menu (context-menus.md section 5) and moves nothing; the next wheel pans. A pan in progress ends when the window loses focus, or when a dialog or menu opens during it (a key such as Cmd/Ctrl+O).
- **A pan's press is the pan's:** the left press that starts a Space pan never reaches a tool (#15), and the middle button never starts the browser's autoscroll. The press is stopped in the window's capture phase; its moves and release are not, so #15's tools must ignore a pointer whose press they didn't see (to settle in #15's ADR, with the order navigation, context menu, tools).
- **No limits** on how far the canvas pans, and no momentum of our own (a trackpad's own inertia scrolling still arrives as wheel events).

Tests: unit, `viewport.test.ts` (delta modes, panning direction and Shift, zoom anchored at the cursor, clamping) and `canvas/navigation.test.ts` (each input, Space in a text field and on a button, blocked, the cursors, a pan that ends on blur); E2E, `e2e/navigation.spec.ts` (scroll and Shift-scroll pan, Ctrl+scroll zooms at the cursor, Space-drag with the cursors, middle-drag, Space in a text field, nothing while a dialog is open).

## 6. The zoom dropdown (slice 14c)

The readout becomes a **menu button**: it opens a menu of the zoom commands and some preset levels. It is the same menu component as the hamburger and the context menu (app-menu.md sections 2 to 5), with one panel and no submenus, so rows, states, separators, placement rules, typeahead and focus rules are theirs and are not repeated here.

**Contents, top to bottom** (a separator between groups):

| Group   | Rows                                                                   | Shortcut shown                             |
| ------- | ---------------------------------------------------------------------- | ------------------------------------------ |
| Steps   | Zoom In (`view.zoomIn`), Zoom Out (`view.zoomOut`)                     | Cmd/Ctrl+=, Cmd/Ctrl+-                     |
| Fit     | Zoom to Fit (`view.zoomFit`), Zoom to Selection (`view.zoomSelection`) | Cmd/Ctrl+0, Cmd/Ctrl+3                     |
| Presets | `25%`, `50%`, `100%`, `200%`, `400%` (five rows, smallest first)       | Cmd/Ctrl+1 on `100%`, Cmd/Ctrl+2 on `200%` |

- Labels are the command labels of section 2 (the Fit row says `Zoom to Fit`; XD's own word may be "Zoom to Fit All", section 8). The rows use the commands' keys and enablement from section 2, so Zoom In is disabled at 6400%, Zoom Out at 2.5%, Zoom to Fit with nothing visible, Zoom to Selection with nothing selected. The presets are always enabled. A disabled row follows app-menu.md section 3: reachable by arrow keys, grayed, a click does nothing and keeps the menu open.
- `100%` and `200%` are the existing `view.zoom100` and `view.zoom200`. The other three are new commands, `view.zoom25`, `view.zoom50` and `view.zoom400`: no key, not in the View menu or the other menus (so the menu-spec and parity tests don't change), run only from this dropdown. Each sets that zoom about the canvas center, like `view.zoom100`.
- **Checked row:** the preset equal to the current zoom (within 0.005 percentage points, so a wheel zoom to 100.001% isn't checked) shows the check; at no preset's value, none does. Presets are `menuitemradio` and the rest `menuitem`, and the panel has the check column on every row (app-menu.md section 3), so labels line up. The check follows the live zoom while the menu is open (a key can't zoom while it is open, so in practice it is read once).
- Presets don't depend on the ladder: `25%` and `50%` are ladder steps with `33.33%` between, and `400%` is a step, but the dropdown does nothing to the ladder, and Zoom In from a preset steps to the next ladder step above it as before.

**Look:**

- The button is the readout of section 3, unchanged except: no `aria-disabled`, hover and pressed fills as the other app-bar buttons (shell-layout.md), and while the menu is open the fill is `--bp-color-chrome-pressed` (as the hamburger). Its focus ring is the usual one.
- The panel: left edge on the button's left edge, top edge at the bottom of the app bar (`--bp-size-app-bar-height`), no gap, width at least `--bp-size-menu-min-width` (so it is wider than the 76px button, and runs to the right of it). If it would pass the right window edge it moves left to stay `--bp-space-3` inside. Z-index, surface, shadow and no animation as app-menu.md section 2.
- **Token:** `--bp-size-zoom-readout-width` changes from 72px to 76px. The 76px fits `1200%` to `6400%` in 14px text plus the 16px caret. No other new token.

**Editable readout: not in this slice.** XD's readout is, as far as we know, a field where one types a percentage. Typing needs an input mode (select all on click, Enter applies, Escape reverts, bad input reverts, clamp to 2.5% to 6400%, anchored at the center), its own focus and key rules, and a different ARIA role (a combobox). It is **slice 14e**, a follow-up; in 14c the readout is a plain button. When 14e lands, a click on the number edits it and a click on the caret opens this menu.

**Pointer:**

- Click the button to open; a second click closes. Pointer-open puts focus on the panel with no row highlighted (app-menu.md section 4). Hover highlights a row; a click on an enabled row runs the command and closes the menu. Press-drag-release across rows activates the row under the pointer, as in the hamburger.
- Only one menu is open at a time. The dismissing pointerdown is consumed (app-menu.md section 4), so with the hamburger or the context menu open, a click on the readout only closes that menu; the next click opens the dropdown. The same holds the other way: with the dropdown open, a click on the hamburger or a right-click on the canvas only closes the dropdown. A wheel or pinch over the canvas while it is open closes it and moves nothing (section 5, "Blocked").
- It closes on a click elsewhere, window blur or resize, and when a dialog opens (without moving focus). A modal dialog makes the button unreachable, and every zoom command is off while one is open (section 2).

**Keyboard:**

| Key                                     | Does                                                                                     |
| --------------------------------------- | ---------------------------------------------------------------------------------------- |
| On the button: Enter, Space, Down Arrow | Open, focus the first row                                                                |
| On the button: Up Arrow                 | Open, focus the last row                                                                 |
| Up and Down Arrow, Home, End, typeahead | As app-menu.md section 5 (wraps; disabled rows and presets included, separators skipped) |
| Enter, Space on a row                   | Enabled: run it, close. Disabled: nothing, menu stays open                               |
| Escape                                  | Close, focus the button                                                                  |
| Tab, Shift+Tab                          | Close, focus the button, then let the browser move on                                    |
| Left and Right Arrow                    | Nothing                                                                                  |

- Keyboard-open focuses the first row, not the checked one (judgment; simpler and the same as the other menus).
- While it is open the zoom keys do nothing (page shortcuts are skipped while a menu is open, app-menu.md section 5), and neither does Space panning.
- **Focus return:** Escape and Tab: the button. Activating a row, opened by keyboard: the button, so the new level is read out (below); opened by pointer: the canvas area `main`. An outside click moves nothing. Focus moves first, then the command runs, then the menu unmounts (app-menu.md section 5).

**ARIA:**

- Button (the existing `data-testid="zoom-readout"`): `aria-haspopup="menu"`, `aria-expanded="true|false"`, `aria-controls` the panel's id when open. Its name stays `Zoom, {percent}` (section 3). The visible caret is `aria-hidden`.
- Panel: `role="menu"`, `aria-label="Zoom"`, `aria-orientation="vertical"`, `tabindex="-1"`, `data-testid="zoom-menu-panel"`. Rows: `role="menuitem"` (`menuitemradio` with `aria-checked` for presets), `aria-disabled`, `aria-keyshortcuts` as in the hamburger, `data-testid="zoom-menu-item-<command id>"` (the new commands: `view.zoom25` and so on). Separators `role="separator"`; the shortcut and the check mark are `aria-hidden`.
- **Live region: none.** A polite region would announce every wheel and pinch step and spam a screen reader. A zoom picked in the dropdown is already read: focus returns to the button and its name is the new level. A key-only zoom stays silent apart from the name change (a known gap for #55, the accessibility pass, to revisit with a debounced announcement).
- Strings for #54: `Zoom`, `25%`, `50%`, `100%`, `200%`, `400%` (the percent format is section 3's).

## 6a. Tests (slice 14c)

- Unit:
  - the dropdown's tree (`zoom-menu.test.ts` or beside `menu-spec`): the order, separators, labels, keys and the three new commands; the check follows the zoom (exact, within tolerance, none between presets); enablement at 2.5%, 6400%, with nothing selected, with an empty page; the new commands set 25%, 50% and 400% about the center (`zoom.test.ts`);
  - the button in `Workspace.test.tsx`: `aria-haspopup`, `aria-expanded`, the name after a zoom, no `aria-disabled`; Enter, Space, Down and Up open with the right row focused; Escape and Tab return focus to the button; a disabled row doesn't close; the dismissing click is consumed and opens nothing else; opening it closes the hamburger and the context menu and the reverse; a dialog opening closes it; the pan and zoom keys do nothing while it is open;
  - the tokens: `--bp-size-zoom-readout-width` is 76px (the existing token test).
- E2E (`e2e/zoom-menu.spec.ts`, web build):
  - click `zoom-readout`, the panel shows the rows in order, with `100%` checked on load; choose `200%` and the readout and renderer say 200% and the canvas center is fixed; choose Zoom In and then `100%` from the keyboard (Enter on the button, Down, Enter), and focus is on the button;
  - Zoom to Selection is disabled with nothing selected and works after selecting a rectangle; Zoom to Fit works;
  - Zoom In is disabled at 6400% (zoom there with the keys), Zoom Out at 2.5%;
  - Escape and an outside click close it, and the outside click on the canvas doesn't change the selection;
  - the hamburger and the dropdown are never both open; a right-click on the canvas while the dropdown is open only closes it;
  - the width: the button is 76px wide, and at 6400% the text doesn't overflow its box.

## 7. Later slices

- **14d, the Zoom tool (Z):** click zooms in, Alt/Option-click zooms out, a dragged rectangle zooms to that area. Needs the tools of #15.
- **14e, the editable readout:** type a percentage into the readout (Enter applies, Escape reverts, invalid input reverts, clamped to 2.5% to 6400%, about the canvas center), with the caret opening the dropdown. Depends on 14c.

## 8. For Lance's side-by-side check

- The zoom ladder: whether XD's Zoom In and Out use these steps (and the same steps from between two).
- Whether keyboard and menu zooms in XD are anchored at the canvas center, or at the selection or the pointer.
- The fit padding (40 px), and whether Zoom to Fit in XD stops at 100% for a small document (here it doesn't).
- Whether Zoom to Selection in XD includes hidden selected objects.
- The readout's format below 10% and above 1000%.
- Whether XD fits the document when a file is opened (here New and Open go to 100% with no pan).
- That zooms are instant, with no animation.
- That Zoom to Fit includes loose objects on the pasteboard, not only artboards.
- That Zoom to Fit and Zoom to Selection are disabled, rather than doing nothing, when there is nothing to fit.
- The zoom range itself, 2.5% to 6400%.
- Pointer navigation (slice 14b): how fast a pinch and Cmd/Ctrl+scroll zoom in XD, and whether a mouse notch steps through the ladder instead.
- Whether XD's plain mouse wheel pans (as here) or zooms.
- Whether XD pans with the middle button, and whether Space pans while a panel button has focus.
- Whether XD limits how far the canvas can pan.
- The hand cursors, and whether XD shows the closed hand during a middle-button drag too.
- Shift+wheel panning sideways, on Windows and Linux.
- Whether a pinch over the panels zooms the canvas in XD (here the browser keeps it; to check that the WebView2 desktop app doesn't zoom the whole window).
- That a wheel which closes a context menu moves nothing.
- How far a mouse-wheel notch pans (about 100 px in Chromium, 48 px in Firefox; the browser decides).
- In the macOS desktop app, that a pinch zooms once (WebKit sends gesture events; if it also sends Ctrl+wheel, the zoom would double). Pinch in Safari and the desktop apps is checked by hand: browser tests can't pinch.
- Space after a click on a panel button (Windows and Linux): the button keeps focus, so Space presses it instead of panning. A fix could pan when the button's focus isn't `:focus-visible`.
- Zoom dropdown (slice 14c): the menu's contents and order (Zoom In, Zoom Out, Zoom to Fit, Zoom to Selection, then 25%, 50%, 100%, 200%, 400%), XD's real preset list, and whether its fit row is called "Zoom to Fit All".
- Whether XD marks the current preset, and whether it lists shortcuts in the dropdown.
- Whether XD's readout is an editable field (here that is slice 14e, so in 14c clicking the number opens the menu).
- That a screen reader isn't told of keyboard-only zooms (no live region).
