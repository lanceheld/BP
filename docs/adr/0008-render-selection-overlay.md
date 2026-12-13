# ADR 0008: Selection overlay, handles and hover (renderer slice 3c)

- **Status:** Proposed
- **Date:** 2026-12-13
- **Issue:** #7 (slice 3c)
- **Deciders:** System Architect persona; final approval by Lance on merge

## Context

[ADR 0007 §5](0007-render-artboard-titles-font.md) added the screen-space overlay pass (CSS-px space, `scale(dpr)`, after `drawScene`) with artboard titles as its bottom sub-pass, and left a seam for 3c. Slice 3c adds, in that pass: selection boxes (single, rotated, multi, artboards), the 8 resize handles, the hover outline, title states driven by selection and hover, and handle hits ahead of title hits. **Out of scope (3d):** guides, grids, prototype wires, smart guides, the rotation affordance, line endpoint handles. What a handle drag _does_ is the selection tool's job (#9). Visual values are theme tokens only (`draw/theme.ts`); UI/UX supplies the values: `SELECTION_COLOR`, `SELECTION_STROKE_WIDTH`, `HOVER_STROKE_WIDTH`, `HANDLE_SIZE`, `HANDLE_FILL`, `HANDLE_STROKE`, `HANDLE_HIT_SLOP`, `HANDLE_MIN_BOX`. Behavior follows what XD users see (#2); no XD code or assets.

## Decision

### 1. Renderer API: plain ids in, no `@bp/commands` import

```ts
// renderer.ts (exported from @bp/render)
export interface OverlayState {
  readonly selection: readonly NodeId[]; // EditorState.selection.ids, in selection order
  readonly hoverId: NodeId | null; // from the selection tool (#9); null until then
}
setOverlayState(state: OverlayState): void; // no-op when ids are shallow-equal and hoverId is the same
hitTestOverlay(point: Point): OverlayHit | null; // unchanged signature, now returns handles first
get overlayLayout(): OverlayLayout; // last drawn frame's layout (test hooks, #9 cursors); replaces overlayTitles
```

- `@bp/render` keeps depending on `@bp/model` only (ARCHITECTURE.md). The composition root (`ui` `CanvasView`) subscribes to the editor and calls `setOverlayState({ selection: s.selection.ids, hoverId })`. `focusedGroupId` and `pageId` aren't passed: the renderer already has the page from `setDocument`, and scope rules are #9's.
- The renderer doesn't prune. Ids that are missing, not on the current page, or hidden (the node or an ancestor has `visible: false`) are skipped by the layout, so a stale id between a patch and the next `setOverlayState` can't throw or draw garbage.
- **Invalidation.** Today every `invalidate()` draws a full frame (clear, `drawScene`, overlay); there is no scene cache ([ADR 0005](0005-render-surface-loop.md) defers dirty rects and `SkPicture`s to #55 numbers). Cheapest correct now: `setOverlayState` calls `invalidate()` and the frame redraws everything, within the existing ≤ 2 ms CPU scene budget. Hover costs a frame only when `hoverId` changes, not per pointer move. To keep the door open, the renderer tracks **`sceneDirty`** (set by `setDocument`, `setViewport`, `resize`, `setChromeFont`, context restore) separately from **`overlayDirty`** (set by `setOverlayState`). Both still draw the full frame in 3c. A later #55 slice may, on overlay-only frames, blit a scene snapshot (`makeImageSnapshot` or a recorded `SkPicture`) and redraw just the overlay; it isn't built now because it costs a full-surface texture and interacts with the WebKit settle frame (ADR 0005 notes), and no measurement asks for it yet.
- The overlay is recomputed from the document every frame, so the box follows a live drag (gesture patches go through `setDocument`) without any extra wiring.

### 2. Geometry

- **Selection box = geometric bounds, no stroke extent** (it matches the inspector's W/H, as in XD). New pure helper in `geometry/bounds.ts`: `geometryBox(doc, id, measure?): Rect | null`, local space, `transform` not applied. `rectangle`/`ellipse`/`artboard`/`repeatGrid`: `(0, 0, w, h)` exactly (no flattening pad); path/polygon/line: the outline's box; text: the measured box (the same `TextMeasurer` hit testing uses); `scrollGroup`: its viewport; groups, symbols, boolean groups: the union of the children's boxes mapped through each child's `transform` (their four corners, then min/max). Leaf results are cached per node object (`WeakMap`, Immer identity, as in ADR 0004); containers are recomputed because a child change doesn't replace the parent object.
- **World transform:** `worldTransform(doc, parents, id)` from ADR 0004. The renderer keeps one `ParentIndex` per document object (`WeakMap<BpDocument, ParentIndex>`, rebuilt by `buildParentIndex` only when the document object changes and a selection or hover id is set).
- **Single selection:** the four corners of `geometryBox` through `viewMatrix(viewport) · world` give an oriented quad in CSS px (`nw, ne, se, sw` in local order). It's **axis-aligned** when `|b|, |c| < 1e-9` of the composed matrix (translate/scale/flip only); then it's stored as a rect and snapped (§4).
- **Multi selection:** each member's quad as above, then the axis-aligned union in screen space (equal to the document-space union, since the viewport is axis-aligned). One box and one handle set for the whole selection. Per-member outlines aren't drawn in 3c (a UI/UX call; the layout keeps member quads so adding them is one loop).
- **Handle naming** is in the box's local frame: `nw` is the local `(minX, minY)` corner even when the node is flipped or rotated, which is what a resize needs. #9 derives the cursor angle from the quad.
- **Hover outline:** for path-like leaves (path, polygon, line, ellipse, rectangle incl. radii) the node's flattened `localOutline` mapped to CSS px (tolerance 0.25 CSS px ÷ the composed scale, cached per node object and power-of-two zoom bucket), open contours drawn open; for text and containers, the oriented `geometryBox` quad. No hover outline when `hoverId` is selected (selection wins) or is an artboard (artboard hover only changes its title state).

### 3. Pure layout in `draw/overlay.ts`, shared by drawing and hit testing

```ts
export type HandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export type Quad = readonly [Point, Point, Point, Point]; // CSS px, nw ne se sw
export interface Handle {
  readonly id: HandleId;
  readonly center: Point;
  readonly rect: Rect;
  readonly hit: Rect;
}
export interface SelectionLayout {
  readonly ids: readonly NodeId[]; // drawn members, after skipping missing/hidden/off-page ids
  readonly box: Quad;
  readonly axisAligned: boolean;
  readonly handles: readonly Handle[]; // hit-test order: corners nw ne se sw, then n e s w; [] when hidden (below)
}
export interface HoverLayout {
  readonly id: NodeId;
  readonly contours: readonly { points: Float32Array; closed: boolean }[];
}
export interface OverlayLayout {
  readonly titles: readonly ArtboardTitle[];
  readonly hover: HoverLayout | null;
  readonly selection: SelectionLayout | null;
}
export function layoutSelection(
  doc: BpDocument,
  parents: ParentIndex,
  pageId: Id,
  ids: readonly NodeId[],
  frame: FrameInfo,
  measure?: TextMeasurer,
): SelectionLayout | null;
export function layoutHover(
  doc: BpDocument,
  parents: ParentIndex,
  pageId: Id,
  hoverId: NodeId | null,
  selection: readonly NodeId[],
  frame: FrameInfo,
  measure?: TextMeasurer,
): HoverLayout | null;
export function titleStatesFor(
  doc: BpDocument,
  selection: readonly NodeId[],
  hoverId: NodeId | null,
): ReadonlyMap<NodeId, TitleState>; // selected > hover > default
export type OverlayHit =
  | { readonly kind: 'handle'; readonly handle: HandleId }
  | { readonly kind: 'artboardTitle'; readonly id: NodeId };
export function drawOverlay(backend: DrawBackend, input: OverlayInput): OverlayLayout;
export function hitTestOverlay(layout: OverlayLayout, point: Point): OverlayHit | null;
```

- `OverlayInput` gains `selection`, `hoverId`, `parents` and `measure`; `titleStates` is removed (nothing set it) and replaced by `titleStatesFor`. Titles still need the font; selection and hover draw without it.
- **Handles:** centered on the quad's corners and edge midpoints; each is an upright `HANDLE_SIZE` square (also on rotated boxes; if UI/UX wants rotated squares, they switch to `drawOverlayPolygon` with no API change). Edge handles `n`/`s` hide when the box's on-screen width (the quad's `nw→ne` length) is below `HANDLE_MIN_BOX`, `e`/`w` when its height is. Corners always show; a zero-extent axis (lines) gets corners only. **No handles** when any member is locked (box only) — XD shows locked selections without resize handles.
- **Draw order** inside the one `save`/`concat(scale(dpr))`/`restore` block: titles → hover outline (`SELECTION_COLOR`, `HOVER_STROKE_WIDTH`) → selection box (`SELECTION_COLOR`, `SELECTION_STROKE_WIDTH`) → handles (`HANDLE_FILL`, then `HANDLE_STROKE` outline). A box whose screen AABB (grown by `HANDLE_SIZE`) misses the canvas isn't drawn, but its layout is kept.

### 4. Backend primitives and pixel snapping

```ts
export interface OverlayStroke {
  readonly color: RGBA;
  readonly width: number;
} // current space (CSS px here)
interface DrawBackend {
  /* …existing… */
  drawOverlayRect(r: Rect, fill: RGBA | null, stroke: OverlayStroke | null): void; // fill, then centered stroke
  drawOverlayPolygon(points: ArrayLike<number>, closed: boolean, stroke: OverlayStroke): void; // x,y pairs
}
```

- Why not `drawShape`: its path variant caches by `key` object, and overlay geometry changes every frame, so it would churn the path cache; `PaintSpec` also allocates `Paint`/`Shader` per call. **`CanvasKitBackend`** keeps two reusable `Paint`s (fill and stroke, anti-aliased, `setColor`/`setStrokeWidth` per call) and one scratch `Path` (`rewind()` + `addPoly`) for polygons: zero CanvasKit allocations per overlay frame. All three are CPU objects, survive context loss and are deleted in `dispose()` (leak test). **`RecordingBackend`** records `{ op: 'drawOverlayRect', r, fill, stroke }` and `{ op: 'drawOverlayPolygon', points: number[], closed, stroke }`; the bench's no-op backend gets both.
- **Crisp lines (DPR 1, 2 and fractional).** Stroke width in device px is `wd = max(1, round(TOKEN × dpr))`, drawn as `wd / dpr` CSS px. An axis-aligned edge coordinate `v` (CSS px) snaps to `(round(v·dpr − wd/2) + wd/2) / dpr`, so odd device widths sit on pixel centers and even ones on pixel edges. Handle rects snap their outer edges to the device grid (`round(v·dpr)/dpr`) and their stroke the same way as boxes. Rotated quads and hover outlines aren't snapped (anti-aliased by design). Snapping happens in the layout, so the hit rects equal the drawn pixels.

### 5. Hit testing

`hitTestOverlay(layout, point)` (CSS px, against the **last drawn** layout, so clicks match pixels): (1) handles in the stored order, each hit when the point is inside `hit` = the handle rect grown by `HANDLE_HIT_SLOP` on every side (half-open intervals), so corners win where small boxes make corner and edge regions overlap; (2) titles, topmost first (ADR 0007 §6). The selection box border and interior aren't overlay hits: dragging the body is a document hit (`hitTest`), tested by the caller after the overlay. Handles hidden by `HANDLE_MIN_BOX` or locking aren't hittable.

### 6. Performance budget (#55)

ADR 0007 gives the overlay ≤ 0.2 ms CPU (titles, fit-to-screen, warm caches). 3c adds, on the same bench documents with a no-op backend: **≤ +0.1 ms** for a single (or rotated) selection plus a hover outline of ≤ 1,000 points; **≤ +0.3 ms** for 100 selected nodes; **≤ +2 ms** for select-all on the 5k-leaf document (one `worldTransform` + cached `geometryBox` per member; groups are the uncached cost). The parent index rebuild (O(n), only on a new document object with a non-empty selection) is benched separately: ≤ 1 ms on 5k nodes. If select-all misses its budget, the fix is an incremental world-matrix cache in the renderer, not a change to this API.

## Test approach (#62)

- **Unit, pure (`draw/overlay.test.ts`, `geometry/bounds.test.ts`):** `geometryBox` per node type (no stroke extent; ellipse exact; group union with rotated children). `layoutSelection`: single unrotated box equals the transformed rect, snapped at DPR 1 and 2 and 1.5 (edges at `k + 0.5` CSS px for a 1 px token at DPR 1, integers at DPR 2); 30° rotation gives the rotated quad, `axisAligned: false`, handles at corners and midpoints; flipped node keeps local handle names; multi = screen AABB of member quads; missing, hidden-ancestor and off-page ids skipped (all skipped → `null`); `HANDLE_MIN_BOX` just below and at the threshold per axis; locked member → no handles; line → corners only. `layoutHover`: path outline mapped, open contour stays open, selected or artboard hover → `null`. `titleStatesFor` precedence. `hitTestOverlay`: each handle center and slop edge, corner beats edge on a tiny box, handle beats an overlapping title, box interior → `null`, hidden handles not hit. `setOverlayState` equal state doesn't invalidate.
- **Recording backend:** overlay order (titles, hover, box, handles) after every document call, one balanced block; no CanvasKit-style allocations (no `drawShape` from the overlay); selection draws with `font: null`.
- **CanvasKit in Node:** the two primitives draw; leak count back to baseline after `dispose()`.
- **Goldens** (`GoldenCase.overlayState?`, default none, so existing goldens don't change): `sel-single`, `sel-rotated` (30°), `sel-multi`, `sel-artboard` (selected title + handles), `sel-small` (edge handles hidden), `sel-locked`, `hover-path`, `sel-dpr2`. Same size budget as ADR 0007.
- **E2E (`e2e/render.spec.ts`):** new e2e-only hooks `setOverlayState(state)` and `overlayLayout()`. At DPR 1 and 2 and with `?bpRenderer=software`: the pixel at each handle center equals `HANDLE_FILL`; a pixel on the snapped top edge midway between handles equals `SELECTION_COLOR` exactly (crispness), and the pixel one device px outside it is unchanged; `hitTestOverlay` at a handle center returns that handle, at the title returns the title. Existing sample points are unaffected because the default overlay state is empty.
- **Perf:** `draw-scene.bench.ts` adds the §6 cases.

## Consequences and risks

- `DrawBackend` gains `drawOverlayRect` and `drawOverlayPolygon`; `geometry/bounds.ts` gains `geometryBox`; `Renderer` gains `setOverlayState` and `overlayLayout` (replacing `overlayTitles`; the test hook's `overlayTitles()` reads `overlayLayout().titles`). `OverlayInput.titleStates` is removed and `drawOverlay` returns `OverlayLayout`. No schema, file-format or plugin-API change; no new dependency.
- Overlay-only changes still redraw the scene (§1). Acceptable at the current budget; the `sceneDirty`/`overlayDirty` split makes the snapshot optimization a renderer-internal change later.
- Upright handles on rotated boxes, no per-member outlines in multi-selection and no handles on locked selections are UI/UX-reviewable defaults; changing them doesn't change the API. Theme token values need **UI/UX review**.
