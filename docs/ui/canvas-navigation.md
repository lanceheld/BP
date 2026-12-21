# Canvas navigation, issue #14

Look and interaction spec for moving around the canvas: the zoom commands, the zoom readout, pointer panning and zooming, the zoom dropdown and the Zoom tool. Written in our own words. **Slice 14a** (this file's sections 1 to 4) builds the view state, the zoom commands and the live readout; the later slices are listed in section 5.

We have no XD captures. The zoom steps, the fit padding, the readout's number format and where keyboard zooms are anchored are **judgment, not measured**, and listed for Lance's side-by-side check in section 6. The keys are the keymap's ([ADR 0020](../adr/0020-keymap.md)).

## 1. The view state

- The canvas draws the page in a **viewport**: a zoom (2.5% to 6400%, `MIN_ZOOM` and `MAX_ZOOM` in `@bp/render`) and a pan in CSS pixels, as `documentToScreen` maps them.
- The viewport lives in the runtime's **view store** (`packages/ui/src/canvas/viewStore.ts`), with the canvas's CSS size as the canvas last reported it. It is per window and **not saved**, in the document or anywhere else: a new window or a reload starts at 100% with no pan, and New, Open and Close (which leaves a blank document on the web) reset it to that. Save, Save As and Revert keep it. (Whether Open should fit the document instead, as XD may, is a later decision; section 6.)
- Every route goes through the store: the zoom commands (keys, the View menu, the hamburger, the macOS bar and the canvas context menu's Zoom submenu), and later the pointer and the dropdown. The canvas draws the store's viewport; the readout shows its zoom.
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
- It stays **inert** in 14a (`aria-disabled="true"`, in the tab order, nothing on activation): the dropdown is slice 14c.
- No new tokens: the box is still 72px wide (`--bp-size-zoom-readout-width`). Four-digit zooms (`1200%` to `6400%`) are about 39px wide in Source Sans 3 at 14px against a 36px text area: nothing clips, but the text runs about 3px into the left padding. Widening the token to 76px is left to slice 14c, which redraws the readout as a dropdown.
- A zoom from the keyboard isn't announced to screen readers (only the readout's name changes); slice 14c considers a polite live region.

## 4. Tests (slice 14a)

- Unit: the zoom math in `packages/render/src/viewport.test.ts` (the ladder, stepping from between steps, clamping, anchoring at the center, fitting); the commands' math on documents in `packages/ui/src/canvas/zoom.test.ts`; the store in `viewStore.test.ts`; enablement in `app-commands.test.ts`; the readout in `Workspace.test.tsx`.
- E2E (`e2e/zoom.spec.ts`): each zoom key sets the expected zoom, in the renderer and the readout; Zoom In and Out keep the canvas center fixed and stop at the ends; Zoom to Fit and Zoom to Selection frame the expected boxes; the View menu runs the same commands.

## 5. Later slices

- **14b, pointer navigation:** Space-drag, two-finger trackpad scroll and middle-mouse drag pan; pinch and Cmd/Ctrl+scroll zoom anchored at the cursor; the hand cursors.
- **14c, the zoom dropdown** on the readout: the zoom commands and preset levels.
- **14d, the Zoom tool (Z):** click zooms in, Alt/Option-click zooms out, a dragged rectangle zooms to that area. Needs the tools of #15.

## 6. For Lance's side-by-side check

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
