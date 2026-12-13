# ADR 0009: Layout grids, square grids and ruler guides (renderer slice 3d)

- **Status:** Accepted (implemented in #7 slice 3d)
- **Date:** 2026-12-13
- **Issue:** #7 (slice 3d)
- **Deciders:** System Architect persona; final approval by Lance on merge

## Context

The model already stores artboard `grid` (`LayoutGrid`, `SquareGrid`, each with `visible` and `color`), artboard `guides` (artboard-local) and page `guides` (page coordinates) (`packages/model/src/schema/grid.ts`, ADR 0002 slice 2b). Slice 3d draws them. XD users see layout-grid columns and square-grid lines over the artboard's content, clipped to the artboard, and guides as thin crisp lines over content. **Out of scope:** prototype wires (3e); creating, dragging, deleting and locking guides, and the rulers UI (tools); snapping to grids or guides; the menu and shortcut wiring that flips the model `visible` flags on selected artboards (#9/#11). Visual values are theme tokens (§6); behavior follows what XD users see (#2), with no XD code or assets.

## Decision

### 1. Where they draw: the screen-space overlay pass, bottom sub-passes

Grids and guides are **overlay chrome**, drawn in `drawOverlay` (CSS px, `save`/`concat(scale(dpr))`/`restore`, ADR 0007 §3), not in `drawScene`. Order inside the one block, bottom first:

**layout-grid columns → square-grid lines → artboard guides → page guides → artboard titles → hover → selection outlines → handles.**

- **Crisp at any zoom and DPR.** Lines are a fixed device-px width at every zoom, which in scene space would mean dividing by zoom and still landing between pixels. In CSS px they reuse ADR 0008 §4's snapping unchanged.
- **Never in exports.** Raster export and Preview run `drawScene` only, so grids and guides can't leak into them.
- **Scene stays cacheable.** Toggling a grid or guides view option is an overlay change; when the #55 scene snapshot of ADR 0008 §1 lands, these toggles won't need to redraw the scene.
- **Above content, below chrome.** Grids sit above every node of the artboard (as in XD). Guides are above grids. Titles, hover and selection stay on top so selection is never hidden by a guide.
- **Known deviation (open item for Lance: check against XD):** the overlay is above _all_ scene content, so where artboards overlap, or a loose pasteboard object lies over an artboard, the lower artboard's grid shows through the object above it. This is rare. The fix if needed is a per-artboard clip that subtracts the screen rects of the roots above it. That is renderer-internal, with no API change.

### 2. Visibility and the renderer API

A grid draws when its model `visible` is true **and** the matching view option is on. Guides have no model flag: View > Show/Hide Guides is a per-window view setting, not saved in the file.

```ts
// renderer.ts (exported from @bp/render)
export interface ViewOptions {
  readonly showGuides: boolean; // View > Show/Hide Guides (artboard and page guides)
  readonly showLayoutGrids: boolean; // master switch over each LayoutGrid.visible (hide all, Preview-like views, tests)
  readonly showSquareGrids: boolean; // master switch over each SquareGrid.visible
}
export const DEFAULT_VIEW_OPTIONS: ViewOptions; // all three true
setViewOptions(options: Partial<ViewOptions>): void; // merged into the current options; no-op when nothing changes, else invalidate()
get viewOptions(): ViewOptions;
```

- `OverlayInput` gains `view?: ViewOptions` (default `DEFAULT_VIEW_OPTIONS`). `OverlayLayout` gains `grids: readonly GridLayout[]` and `guides: readonly GuideLayout[]` (§3), for the test hooks and the future guide tool.
- Separate from `setOverlayState` because the two have different owners: the editor selection versus view menu state that `ui` keeps per window.
- **Goldens don't change:** no existing golden fixture has `grid` or `guides`, and the defaults are on, so the 76 goldens stay byte-identical. Run the suite without `--update` first to confirm (done: they pass unchanged, see §7).

### 3. Geometry (pure, in `draw/grids.ts`)

```ts
export function layoutGrids(doc: BpDocument, pageId: Id, frame: FrameInfo, view: ViewOptions): GridLayout[];
export function layoutGuides(doc: BpDocument, pageId: Id, frame: FrameInfo, view: ViewOptions): GuideLayout[];
export function layoutColumns(width: number, grid: LayoutGrid): readonly { x: number; width: number }[]; // local units; [] if degenerate
```

- **Artboards and rotation.** Artboards are always page roots (`artboard_not_root`), so their world matrix is their `transform`. The schema allows any affine `transform`, so the rule is the same as ADR 0008 §2. **Axis-aligned** (translate, scale, flip, quarter turns, tested on the screen quad within 1e-6 px): geometry goes to CSS px and is snapped. **Otherwise:** each column and line becomes a quad through `view · transform` and is drawn as an anti-aliased polygon, unsnapped. Hidden artboards (`visible: false`) draw no grids or guides.
- **No clip state.** Every line and column is intersected analytically with the artboard's rect and the canvas, so there's no `clipRect`/`save` per artboard and nothing to undo.
- **Layout grid.** Column width `cw = (W − L − R − (n − 1)·g) / n` (grid.ts). A column is the rect `x = L + i·(cw + g)`, from `y = T` to `H − B`, filled with the model `color` at that color's own alpha. Margins aren't drawn separately: the column edges show them. **Degenerate:** if `cw ≤ 0`, or `T + B ≥ H`, or `W − L − R ≤ 0`, **nothing is drawn**. The grid isn't clamped, because a clamped grid would misrepresent the model, and the inspector shows the values. On the snapped path, each column edge rounds to the device grid independently, so gutters stay consistent within ±1 device px. Fills don't need the half-pixel nudge.
- **Square grid.** Lines sit at `x = k·size` and `y = k·size` for `0 < k·size < W` (or `< H`), anchored at the artboard's local origin. Edge lines at 0 and W aren't drawn. Each line is a filled rect `wd/dpr` CSS px thick, where `wd = max(1, round(SQUARE_GRID_STROKE_WIDTH·dpr))`, snapped with ADR 0008 §4's odd/even rule, in the model `color`.
- **Square-grid LOD.** With `cellPx = size · zoom · s` on screen (`s` is the artboard's axis scale), when `cellPx < SQUARE_GRID_MIN_CELL` only every `step`-th line is drawn: `step = 2^ceil(log2(SQUARE_GRID_MIN_CELL / cellPx))`, with `k` a multiple of `step`, so the grid stays regular and anchored. When the thinned grid would still be under `SQUARE_GRID_HIDE_CELL` (the step would pass 64), the square grid is skipped.
- **Culling.** Artboards whose screen AABB misses the canvas are skipped. Only the index range of lines and columns that cross the visible part is generated (like `cellRange` for repeat grids).
- **Guides.** An artboard guide (`vertical` at local `x = position`, `horizontal` at `y`) spans **only its artboard**, the same as square-grid lines. Guides outside `[0, W]` / `[0, H]` aren't drawn. A page guide is in document coordinates and spans **the whole canvas** (`0..cssWidth` or `0..cssHeight`), across artboards and the pasteboard. Width `wd = max(1, round(GUIDE_STROKE_WIDTH·dpr))`, snapped like square-grid lines. `GuideLayout` is `{ scope: 'page' | NodeId; index; orientation; at: number /* unsnapped CSS px */; rect: Rect | null /* drawn, snapped */; points }`. The index is the guide's array index (guides are addressed by index in the schema).

### 4. Performance (#55)

- **Bounded work.** Lines per axis per artboard ≤ visible extent / `SQUARE_GRID_MIN_CELL`, and columns ≤ 100 (schema). A frame-wide safety cap `MAX_GRID_RECTS_PER_FRAME = 8192` (a constant, not a theme token) stops grid drawing once it would be exceeded and logs nothing: the grid that would pass it, and every grid after it in draw order (§7), is skipped. Guides are bounded by the document.
- **One new primitive** so a grid costs one recorded op, not hundreds: `drawOverlayRects(xywh: ArrayLike<number>, fill: RGBA): void`. `CanvasKitBackend` loops `drawRect4f` with ADR 0008's reused fill `Paint` (no CanvasKit allocation); `RecordingBackend` records `{ op: 'drawOverlayRects', rects: number[], fill }`; the bench's no-op backend gets it. Rotated artboards use `drawOverlayPolygon` (one short-lived `Path` each, as in ADR 0008 §4), which is rare by construction.
- **Per-document cache.** `WeakMap<BpDocument, Map<Id, ArtboardChrome[]>>` holds, per page, the visible artboards that have a grid or guides (id, transform, size, settings, guides). It's built once per document object in O(page roots). That's the same Immer-identity invariant as ADR 0008 §2, so auto-freeze must stay on. Documents without grids or guides pay one lookup per frame.
- **Budgets** (bench, no-op backend, warm cache): **≤ +0.05 ms** on the 5k-leaf document with no grids; **≤ +0.3 ms** with all 50 artboards showing a layout grid, an 8 px square grid and 4 guides at fit-to-screen and at 100% zoom; **≤ +0.5 ms** for one 10000×10000 artboard with a 1 px square grid at every zoom from 0.02 to 64 (the LOD test).

### 5. Hit testing

**Not in this slice.** `hitTestOverlay` and `OverlayHit` are unchanged; guides and grids are never hit. The guide tool will add `{ kind: 'guide'; scope: 'page' | NodeId; index: number }`, tested on the stored, unsnapped `GuideLayout.at` with a slop token. Its order (probably after handles, before titles) is decided then. Clicks through a grid or guide reach the document's `hitTest` as before.

### 6. Theme tokens (`draw/theme.ts`; UI/UX supplies the values)

`GUIDE_COLOR`, `GUIDE_STROKE_WIDTH` (CSS px), `SQUARE_GRID_STROKE_WIDTH` (CSS px), `SQUARE_GRID_MIN_CELL` and `SQUARE_GRID_HIDE_CELL` (CSS px), and `LAYOUT_GRID_DEFAULT_COLOR`, `SQUARE_GRID_DEFAULT_COLOR`, `LAYOUT_GRID_DEFAULT_COLUMNS`, `LAYOUT_GRID_DEFAULT_GUTTER`, `LAYOUT_GRID_DEFAULT_MARGIN`, `SQUARE_GRID_DEFAULT_SIZE`. The defaults are what factories and `gridDefaults` seed when a grid is first turned on (tools' job). The **renderer always draws the colors stored in the model**, never the defaults. Page and artboard guides share one color unless UI/UX asks for two.

Values from the UI/UX spec for 3d (by observation, not measured; retune in `theme.ts` only): `GUIDE_COLOR = '#00b8c8ff'`, `GUIDE_STROKE_WIDTH = 1`, `SQUARE_GRID_STROKE_WIDTH = 1`, `SQUARE_GRID_MIN_CELL = 8`, `SQUARE_GRID_HIDE_CELL = SQUARE_GRID_MIN_CELL / 64` (0.125 px: exactly the cell size at which the step would pass 64), `LAYOUT_GRID_DEFAULT_COLOR = '#ff4d6d2e'`, `LAYOUT_GRID_DEFAULT_COLUMNS = 12`, `LAYOUT_GRID_DEFAULT_GUTTER = 20`, `LAYOUT_GRID_DEFAULT_MARGIN = 20`, `SQUARE_GRID_DEFAULT_COLOR = '#00000014'`, `SQUARE_GRID_DEFAULT_SIZE = 8`. The model package is unchanged.

### 7. Implementation notes (slice 3d as built)

Details this note left open, settled in the code:

- **Where the types live.** `ViewOptions`, `DEFAULT_VIEW_OPTIONS` (frozen, all on) and `MAX_GRID_RECTS_PER_FRAME` are defined in `draw/grids.ts` so `overlay.ts` needn't import `renderer.ts`; `renderer.ts` re-exports the first two and `@bp/render` exports all three. `setViewOptions` merges key by key (`undefined` keeps the current value) and freezes the result.
- **`GridLayout`** is `{ id; kind: 'layout' | 'square'; color: RGBA /* model */; count; step /* 1 for layout */; axisAligned; rects: number[] /* flat x y w h, snapped, clipped to the canvas */; polygons: number[][]; lineWidth }`. On a rotated artboard, layout columns are closed quads filled with `drawOverlayPolygon`, and square-grid lines are open two-point segments stroked at `wd/dpr` (rather than filled quads). A grid with nothing on the canvas, and a degenerate layout grid, are left out of `grids`.
- **`GuideLayout.orientation`** is the model's: on a quarter-turned artboard a `vertical` guide is horizontal on screen. **`at` is `NaN` on a rotated artboard** (the test hook reports `null`); use `points`. Guides off the canvas are left out of `guides`.
- **One LOD step per square grid,** from the smaller of the artboard's two on-screen axis scales, so a non-uniformly scaled grid stays square-regular.
- **Culling** maps the canvas, grown by 1 CSS px, into the artboard's local space (its bounding box there) and intersects it with `[0, W] × [0, H]`; line and column index ranges come from that.
- **Frame cap.** Grids are laid out in draw order (all layout grids, then all square grids); a grid that would take the total past 8192 is skipped together with every grid after it, so the total never exceeds the cap.
- **Guide batches.** All axis-aligned artboard guides go in one `drawOverlayRects`, then all page guides in one more; rotated artboard guides are stroked segments between them.
- **Rotated artboards are unsnapped.** Guide and grid segments on a non-axis-aligned artboard are anti-aliased and not snapped to device pixels, so they can be off by up to about 1 px from where a snapped line would sit.
- **`hitTestOverlay`** now takes `Pick<OverlayLayout, 'titles' | 'selection'>`: the same behavior, and callers needn't build the grid and guide fields.
- **Goldens:** 15 new (91 in total); the existing 76 are byte-identical (`git status` showed only new files after `pnpm goldens:update`).
- **Measured** (`pnpm vitest bench --run packages/render/src/draw --silent=false`, no-op backend, warm caches, one dev container run): no grids +0.0001 ms; 50 artboards with a layout grid, an 8 px square grid and 4 guides +0.12 ms at fit-to-screen and +0.05 ms at 100%; the 10000 × 10000 artboard with a 1 px grid ≤ 0.013 ms at every zoom from 0.02 (hidden) to 64.

## Test approach (#62)

- **Unit, pure (`draw/grids.test.ts`):** `layoutColumns`: 12 columns on 1440 with margins and gutter match the formula, edge cases `n = 1` and `g = 0`, `cw ≤ 0` / `T + B ≥ H` / `W − L − R ≤ 0` give `[]`. Snapping at DPR 1, 2 and 1.5 (square-grid and guide lines on `k + 0.5` CSS px at DPR 1 for a 1 px token, integers at DPR 2; column edges whole device px). Square-grid anchoring at the origin with a translated artboard, no edge lines, LOD `step` at thresholds just above and below each power of two, hide past 64. Culling: line indices limited to the visible part, off-canvas artboards skipped. A quarter-turned artboard takes the snapped path; 30° gives polygons. `visible: false` (grid, artboard) and each view option off give nothing. Page guide spans the canvas; an artboard guide spans only its artboard; out-of-range guides skipped. The frame cap stops at 8192 rects.
- **Recording backend:** z-order (grids, guides, titles, hover, selection, handles) in one balanced overlay block; one `drawOverlayRects` per grid; no `drawShape` or `clipRect` from grids; `setViewOptions` with equal values doesn't invalidate.
- **CanvasKit in Node:** `drawOverlayRects` draws; leak count is back to baseline after `dispose()`.
- **Goldens** (`GoldenCase.viewOptions?`, default none; existing 76 unchanged): `grid-layout`, `grid-layout-margins`, `grid-layout-degenerate` (artboard only), `grid-square`, `grid-square-dpr2`, `grid-square-lod` (zoomed out), `grid-both`, `grid-hidden-flag`, `grid-artboard-rotated-30`, `grid-artboard-rotated-90`, `guide-artboard`, `guide-page`, `guide-dpr2`, `guide-under-selection` (z-order with a selected node and a title), `grid-guides-view-off`.
- **E2E (`e2e/grids.spec.ts`, QA):** new hooks `setViewOptions(partial)`, `overlayGuides()` and `overlayGrids()` (per grid: kind, line or column count, LOD step, drawn rects). A fixture with an artboard holding a layout grid, a square grid, two artboard guides and one page guide, at DPR 1 and 2, WebGL and `?bpRenderer=software`. A pixel on a snapped guide equals `GUIDE_COLOR` exactly and the device pixel beside it is unchanged (crispness). A pixel inside a column equals the model color composited over the fill, and a gutter pixel doesn't. The page guide's pixel on the pasteboard outside the artboard matches; `setViewOptions({ showGuides: false })` restores the underlying pixels. `hitTestOverlay` on a guide returns `null`.
- **Perf:** `draw-scene.bench.ts` adds the §4 cases.

## Consequences and risks

- `Renderer` gains `setViewOptions`/`viewOptions`; `DrawBackend` gains `drawOverlayRects`; `OverlayInput` gains `view`; `OverlayLayout` gains `grids` and `guides`. No schema, file-format or plugin-API change; no new dependency.
- The overlap deviation (§1) and the LOD thresholds are UI/UX-reviewable; changing them doesn't change the API. Token values need UI/UX review.
- View options aren't persisted by the renderer. Whether `ui` remembers Show Guides per window or per app is a UI decision (it is not in the `.bp` file).
