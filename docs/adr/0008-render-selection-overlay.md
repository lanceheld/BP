# ADR 0008: Selection overlay, handles and hover (renderer slice 3c)

- **Status:** Accepted (implemented in #7 slice 3c; the UI/UX spec for 3c won where it differed from the first draft, see the notes marked "UI/UX spec")
- **Date:** 2026-12-13
- **Issue:** #7 (slice 3c)
- **Deciders:** System Architect persona; final approval by Lance on merge

## Context

[ADR 0007 §5](0007-render-artboard-titles-font.md) added the screen-space overlay pass (CSS-px space, `scale(dpr)`, after `drawScene`) with artboard titles as its bottom sub-pass, and left a seam for 3c. Slice 3c adds, in that pass: selection boxes (single, rotated, multi, artboards), the 8 resize handles, the hover outline, title states driven by selection and hover, and handle hits ahead of title hits. **Out of scope (3d):** guides, grids, prototype wires, smart guides, the rotation affordance, line endpoint handles. What a handle drag _does_ is the selection tool's job (#9). Visual values are theme tokens only (`draw/theme.ts`); UI/UX supplies the values: `SELECTION_COLOR`, `SELECTION_STROKE_WIDTH`, `SELECTION_ITEM_STROKE_WIDTH`, `SELECTION_ITEM_ALPHA`, `SELECTION_MIN_BOX`, `HOVER_COLOR`, `HOVER_STROKE_WIDTH`, `HANDLE_SIZE`, `HANDLE_FILL`, `HANDLE_STROKE`, `HANDLE_STROKE_WIDTH`, `HANDLE_HIT_SIZE` (and `HANDLE_HIT_SLOP`, derived), `HANDLE_MIN_BOX` (24, edge handles) and `HANDLE_ALL_MIN_BOX` (16, no handles). Behavior follows what XD users see (#2); no XD code or assets.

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

- `@bp/render` keeps depending on `@bp/model` only (ARCHITECTURE.md). The composition root (`ui` `CanvasView`) will subscribe to the editor and call `setOverlayState({ selection: s.selection.ids, hoverId })`; that wiring lands with the selection tool (#9), and until then only the e2e hook sets the state. `focusedGroupId` and `pageId` aren't passed: the renderer already has the page from `setDocument`, and scope rules are #9's.
- The renderer doesn't prune. Ids that are missing, not on the current page, or hidden (the node or an ancestor has `visible: false`) are skipped by the layout, so a stale id between a patch and the next `setOverlayState` can't throw or draw garbage.
- **Invalidation.** Today every `invalidate()` draws a full frame (clear, `drawScene`, overlay); there is no scene cache ([ADR 0005](0005-render-surface-loop.md) defers dirty rects and `SkPicture`s to #55 numbers). Cheapest correct now: `setOverlayState` calls `invalidate()` and the frame redraws everything, within the existing ≤ 2 ms CPU scene budget. Hover costs a frame only when `hoverId` changes, not per pointer move. A later #55 slice may, on overlay-only frames, blit a scene snapshot (`makeImageSnapshot` or a recorded `SkPicture`) and redraw just the overlay; it isn't built now because it costs a full-surface texture and interacts with the WebKit settle frame (ADR 0005 notes), and no measurement asks for it yet. The `sceneDirty`/`overlayDirty` split this note first proposed was **not** built: with both paths drawing the full frame it would be dead state, and it is a renderer-internal change whenever the snapshot lands.
- The overlay is recomputed from the document every frame, so the box follows a live drag (gesture patches go through `setDocument`) without any extra wiring.

### 2. Geometry

- **Selection box = geometric bounds, no stroke extent** (it matches the inspector's W/H, as in XD). New pure helper in `geometry/bounds.ts`: `geometryBox(doc, id, measure?): Rect | null`, local space, `transform` not applied. `rectangle`/`ellipse`/`artboard`/`repeatGrid`: `(0, 0, w, h)` exactly (no flattening pad); path/polygon/line: the outline's box; text: the measured box (the same `TextMeasurer` hit testing uses); `scrollGroup`: its viewport; groups, symbols, boolean groups: the union of the children's boxes mapped through each child's `transform` (their four corners, then min/max). Leaf results are cached per node object (`WeakMap`, Immer identity, as in ADR 0004); containers are recomputed because a child change doesn't replace the parent object.
- **World transform:** composed from the root down like `worldTransform` (ADR 0004), in the same walk that checks visibility and locking. The renderer keeps one `ParentIndex` per document object (rebuilt by `buildParentIndex` only when the document object changes and a selection or hover id is set). `overlay.ts` also caches each node's resolved world matrix, box and flags **per document object** (`WeakMap<BpDocument, …>`, keyed by page and measurer), so panning or zooming a large selection only re-applies the view. Documents are immutable once given to the renderer, as for the outline caches. The cache relies on that invariant: the editor deep-freezes loaded documents and every later one comes from Immer with auto-freeze on, so **Immer auto-freeze must stay on**, and tests must not mutate a document after drawing it (builders may mutate before the first draw). Turning auto-freeze off for speed would be a conscious break of this cache.
- **Single selection:** the four corners of `geometryBox` through `viewMatrix(viewport) · world` give an oriented quad in CSS px (`nw, ne, se, sw` in local order). It's **axis-aligned** when two adjacent edges are parallel to the axes within 1e-6 px: translate, scale, flip **and quarter turns** (UI/UX spec §2). Then its outline is a rect and snapped (§4); other rotations are drawn as an anti-aliased polygon, unsnapped.
- **Multi selection (UI/UX spec §3):** one thin outline per member (`SELECTION_ITEM_STROKE_WIDTH`, alpha `SELECTION_ITEM_ALPHA`, each its own transformed box) plus **one axis-aligned union box** of the members' screen boxes (equal to the document-space union, since the viewport is axis-aligned), same color and width. The handles sit on the union box and are always upright, even if every member is rotated. A single selection has no separate item outline (the box is the outline).
- **Handle naming** is in the box's local frame: `nw` is the local `(minX, minY)` corner even when the node is flipped or rotated, which is what a resize needs. #9 derives the cursor angle from the quad.
- **Hover outline (UI/UX spec §5):** the oriented `geometryBox` quad of every node, not the flattened outline (XD shows the bounds box). None when `hoverId` is selected (selection wins), missing or hidden. **Artboards are outlined too**: the renderer doesn't know whether the pointer is on the title or in the body, so the tool (#9) sets `hoverId` to an artboard only when the pointer is on its title (or from the layers panel); it also gets the `hover` title state. Locked nodes are outlined when the tool or layers panel reports them.

### 3. Pure layout in `draw/overlay.ts`, shared by drawing and hit testing

```ts
export type HandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
export type Quad = readonly [Point, Point, Point, Point]; // CSS px, nw ne se sw
export interface ChromeShape {
  readonly rect: Rect | null; // snapped stroke-centre rect when axis-aligned
  readonly points: readonly number[]; // the quad's x,y pairs, unsnapped (the polygon when rect is null)
}
export interface Handle {
  readonly id: HandleId;
  readonly center: Point; // unsnapped
  readonly rect: Rect; // the drawn outer square, snapped to the device grid (upright; turned by cos/sin on rotated boxes)
  readonly hit: Rect; // HANDLE_HIT_SIZE square around `center`, unsnapped, in the handle's own frame
  readonly cos: number; // orientation: the box's top-edge direction, 1/0 when upright
  readonly sin: number;
}
export interface SelectionLayout {
  readonly ids: readonly NodeId[]; // drawn members, after skipping missing/hidden/off-page ids
  readonly box: Quad; // unsnapped
  readonly axisAligned: boolean;
  readonly outline: ChromeShape; // the box as drawn
  readonly items: readonly { id: NodeId; shape: ChromeShape }[]; // multi-selection only
  readonly handles: readonly Handle[]; // hit-test order: corners nw ne se sw, then n e s w (clockwise); [] when hidden (below)
  readonly locked: boolean;
}
export interface HoverLayout {
  readonly id: NodeId;
  readonly shape: ChromeShape;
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
  { readonly kind: 'handle'; readonly handle: HandleId } | { readonly kind: 'artboardTitle'; readonly id: NodeId };
export function drawOverlay(backend: DrawBackend, input: OverlayInput): OverlayLayout;
export function hitTestOverlay(layout: OverlayLayout, point: Point): OverlayHit | null;
```

- `OverlayInput` gains `selection`, `hoverId`, `parents` and `measure` (all optional); `titleStates` is removed (nothing set it) and replaced by `titleStatesFor`. Titles still need the font; selection and hover draw without it. The optional `hideHandles` flag from the UI/UX spec §8 is not added: #9 decides what it needs.
- **Handles (UI/UX spec §4):** centered on the quad's corners and edge midpoints, `HANDLE_SIZE` outer squares with a `HANDLE_STROKE_WIDTH` stroke inside. **On a rotated single selection the squares rotate with the node** (the first draft kept them upright); the multi-selection union box and quarter-turn boxes are upright. `n`/`s` hide when the box's on-screen width (the quad's `nw→ne` length) is below `HANDLE_MIN_BOX` (24), `e`/`w` when its height is. **No handles at all** when both sides are below `HANDLE_ALL_MIN_BOX` (16). Corners otherwise always show; a flat box (a side under 0.5 px, i.e. a line) gets corners only. **No handles** when any member (or an ancestor of one) is locked: outlines only.
- **Draw order** inside the one `save`/`concat(scale(dpr))`/`restore` block: titles → hover outline (`HOVER_COLOR`, `HOVER_STROKE_WIDTH`) → per-item outlines → selection box (`SELECTION_COLOR`, `SELECTION_STROKE_WIDTH`) → handles (`HANDLE_FILL`, then `HANDLE_STROKE` outline; corners drawn over edge handles). A box whose screen AABB (grown by `HANDLE_SIZE`) misses the canvas isn't drawn, but its layout is kept; a partly visible one is drawn where it falls.
- **Selected artboard (UI/UX spec §3):** its outline is drawn outside the artboard edge (the stroke's outer edge on the artboard's edge); every other node's stroke is centered on the edge. A box smaller than `SELECTION_MIN_BOX` on screen is drawn at that size so it never vanishes.

### 4. Backend primitives and pixel snapping

```ts
export interface OverlayStroke {
  readonly color: RGBA;
  readonly width: number;
} // current space (CSS px here)
interface DrawBackend {
  /* …existing… */
  drawOverlayRect(r: Rect, fill: RGBA | null, stroke: OverlayStroke | null): void; // fill, then centered stroke
  drawOverlayPolygon(points: ArrayLike<number>, closed: boolean, fill: RGBA | null, stroke: OverlayStroke | null): void; // x,y pairs
}
```

- Why not `drawShape`: its path variant caches by `key` object, and overlay geometry changes every frame, so it would churn the path cache; `PaintSpec` also allocates `Paint`/`Shader` per call. **`CanvasKitBackend`** keeps two reusable `Paint`s (fill and stroke, anti-aliased, `setColor`/`setStrokeWidth` per call) and one reusable `PathBuilder` for polygons. Axis-aligned boxes and handles go through `drawRect` and allocate **no** CanvasKit objects. A polygon (rotated boxes and handles, hover quads) detaches one immutable `Path` from the builder (CanvasKit's `Path` can't be rewound or reused) and deletes it right after drawing, so it makes one short-lived object per polygon, not per frame of upright chrome. The paints and the builder are CPU objects, survive context loss and are deleted in `dispose()` (`liveObjects` counts them; leak test). **`RecordingBackend`** records `{ op: 'drawOverlayRect', r, fill, stroke }` and `{ op: 'drawOverlayPolygon', points: number[], closed, fill, stroke }`; the bench's no-op backend gets both.
- **Crisp lines (DPR 1, 2 and fractional; UI/UX spec §2).** Stroke width in device px is `wd = max(1, round(TOKEN × dpr))`, drawn as `wd / dpr` CSS px. Each axis-aligned edge of a box snaps to the device grid, `round(v·dpr)`, and an **odd** `wd` adds half a device px (the line fills whole pixels: edge at `k + 0.5` at DPR 1), an even one doesn't (DPR 2: centered on a pixel boundary). A selected artboard instead puts the stroke's outer edge on the grid line (`− wd/2` on the min sides, `+ wd/2` on the max sides). Upright handles snap their outer square to the device grid (`left = round((cx − size/2)·dpr)/dpr`, size rounded to whole device px); turned handles and rotated quads only snap the handle center (the box polygon stays anti-aliased at the exact corners). **Snapping is for drawing only**: hit regions use the unsnapped geometry (UI/UX spec §2), so `Handle.center` and `hit` are unsnapped and `Handle.rect`/`ChromeShape.rect` are the drawn pixels.

### 5. Hit testing

`hitTestOverlay(layout, point)` (CSS px, against the **last drawn** layout, so clicks match pixels): (1) handles in the stored order, each hit when the point is inside its `HANDLE_HIT_SIZE` (12) square around `center`, in the handle's own frame (the point is rotated by `-cos/sin` first, so turned handles hit as drawn; half-open intervals). Corners come first, so they win wherever regions overlap (with the 24 px edge rule the squares only touch); (2) titles, topmost first (ADR 0007 §6). The selection box border and interior aren't overlay hits: dragging the body is a document hit (`hitTest`), tested by the caller after the overlay. Handles hidden by `HANDLE_MIN_BOX`, `HANDLE_ALL_MIN_BOX` or locking aren't hittable.

### 6. Performance budget (#55)

ADR 0007 gives the overlay ≤ 0.2 ms CPU (titles, fit-to-screen, warm caches). 3c adds, on the same bench documents with a no-op backend and warm caches: **≤ +0.1 ms** for a single (or rotated) selection plus a hover outline; **≤ +0.3 ms** for 100 selected nodes; **≤ +2 ms** for select-all on the 5k-leaf document. The parent index rebuild (O(n), only on a new document object with a non-empty selection) is benched separately: ≤ 1 ms on 5k nodes. Measured locally: +0.001 ms single, +0.02 ms for 100, +1.7 to 2.0 ms for select-all (right at the budget; the run is noisy), 0.55 ms for the index. Select-all missed its budget (about 4.8 ms) until the per-document base cache described in §2 went in; the **first frame after a document change** (for example dragging 5k selected nodes) still pays about 3 ms for the walk, which is the cost to look at if #55 measures it. Run `pnpm vitest bench --run packages/render/src/draw --silent=false`.

## Test approach (#62)

- **Unit, pure (`draw/overlay.test.ts`, `geometry/bounds.test.ts`):** The shipped tests follow the UI/UX spec (turned handle squares, per-item outlines, `HANDLE_ALL_MIN_BOX`, outside artboard stroke). `geometryBox` per node type (no stroke extent; ellipse exact; group union with rotated children). `layoutSelection`: single unrotated box equals the transformed rect, snapped at DPR 1 and 2 and 1.5 (edges at `k + 0.5` CSS px for a 1 px token at DPR 1, integers at DPR 2); 30° rotation gives the rotated quad, `axisAligned: false`, handles at corners and midpoints; flipped node keeps local handle names; multi = screen AABB of member quads; missing, hidden-ancestor and off-page ids skipped (all skipped → `null`); `HANDLE_MIN_BOX` just below and at the threshold per axis; locked member → no handles; line → corners only. `layoutHover`: the oriented box quad (snapped rect when axis-aligned, polygon when rotated); selected, missing, hidden or `null` hover → `null`; artboards and locked nodes are outlined when reported. Degenerate rotated boxes (a rotated vertical line) keep a unit handle orientation, so a far point is never a handle hit. `titleStatesFor` precedence. `hitTestOverlay`: each handle center and slop edge, corner beats edge on a tiny box, handle beats an overlapping title, box interior → `null`, hidden handles not hit. `setOverlayState` equal state doesn't invalidate.
- **Recording backend:** overlay order (titles, hover, box, handles) after every document call, one balanced block; no CanvasKit-style allocations (no `drawShape` from the overlay); selection draws with `font: null`.
- **CanvasKit in Node:** the two primitives draw; leak count back to baseline after `dispose()`.
- **Goldens** (`GoldenCase.overlayState?`, default none, so the existing 61 goldens don't change; verified by running the suite without `--update` first), the UI/UX spec's list: `sel-single`, `sel-single-dpr2`, `sel-rotated-30`, `sel-rotated-90` (axis-aligned path), `sel-multi`, `sel-group`, `sel-artboard`, `sel-locked`, `sel-small-edge-hidden`, `sel-tiny-no-handles`, `sel-offscreen-partial`, `hover-node`, `hover-artboard-title`, `hover-and-selected`, `sel-zoom-out`. Same size budget as ADR 0007.
- **E2E (`e2e/overlay.spec.ts`, QA):** new e2e-only hooks `setOverlayState(state)`, `overlayHandles()` (the handles in hit order with center, drawn rect, hit rect and orientation), `overlaySelection()` (ids, unsnapped box, snapped outline rect, locked, item count) and `overlayHover()`; the existing `hitTestOverlay(x, y)` returns a title's id or `handle:<id>`. At DPR 1 and 2 and with `?bpRenderer=software`: the pixel at each handle center equals `HANDLE_FILL`; a pixel on the snapped top edge midway between handles equals `SELECTION_COLOR` exactly (crispness), and the pixel one device px outside it is unchanged; `hitTestOverlay` at a handle center returns that handle, at the title returns the title. Existing sample points are unaffected because the default overlay state is empty.
- **Perf:** `draw-scene.bench.ts` adds the §6 cases.

## Consequences and risks

- `DrawBackend` gains `drawOverlayRect` and `drawOverlayPolygon`; `geometry/bounds.ts` gains `geometryBox`; `Renderer` gains `setOverlayState` and `overlayLayout` (replacing `overlayTitles`; the test hook's `overlayTitles()` reads `overlayLayout().titles`). `OverlayInput.titleStates` is removed and `drawOverlay` returns `OverlayLayout`. No schema, file-format or plugin-API change; no new dependency.
- Overlay-only changes still redraw the scene (§1). Acceptable at the current budget; a snapshot optimization would be a renderer-internal change later (no dirty-flag split exists today, §1).
- Turned handles on rotated boxes, per-member outlines in multi-selection and no handles on locked selections are UI/UX-reviewable defaults (marked **[verify]** in the spec, for Lance to check against XD); changing them doesn't change the API. Theme token values need **UI/UX review**.
- `drawOverlayPolygon` allocates one short-lived CanvasKit `Path` per call (§4); only rotated and hover chrome uses it.
