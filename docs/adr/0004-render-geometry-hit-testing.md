# ADR 0004: Viewport, geometry and hit testing (renderer slice 1)

- **Status:** Proposed
- **Date:** 2026-12-12
- **Issue:** #7 (slice 1)
- **Deciders:** System Architect persona; final approval by Lance on merge

## Context

#7 asks for a CanvasKit renderer with pan/zoom from 2.5% to 6400%, HiDPI support, and geometry-accurate, stroke-aware hit testing. [ARCHITECTURE.md](../ARCHITECTURE.md#render-loop) fixes the view matrix and the hit-test flow. Slice 1 is the part that needs no CanvasKit: viewport math, world transforms, bounds and hit testing, all as pure TypeScript in `packages/render`, which depends only on `@bp/model`. Drawing, caches of CanvasKit objects, the overlay layer and golden images come in slice 2. The document shape comes from [ADR 0002](0002-scene-graph-schema.md). Behavior follows what XD users see (#2); no XD code is used.

## Decision

### 1. Matrices and viewport

- `Matrix` and `IDENTITY` come from `@bp/model` (`[a, b, c, d, e, f]`, `x' = a·x + c·y + e`). There's no second matrix type. `multiply(a, b)` returns `a·b`, so `b` is applied first, and a world transform is `multiply(parentWorld, node.transform)`.
- Render keeps its existing `Point { x, y }` and `Viewport { zoom, panX, panY }` (pan in CSS px). Model's `Point` is a tuple. Import one of them under an alias when a file needs both.
- `MIN_ZOOM = 0.025` and `MAX_ZOOM = 64`. Every function that sets a zoom clamps it; `clampZoom` maps NaN to 1 and ±Infinity to the limits. `panBy` only moves the pan and keeps the zoom it was given.
- `viewMatrix(v) = translate(pan) · scale(zoom)` maps document coordinates to CSS px. `deviceMatrix(v, dpr) = scale(dpr) · viewMatrix(v)` is what the CanvasKit surface uses in slice 2.
- `zoomAt(v, s, zoom)` keeps the document point under the screen point `s` fixed: `d = screenToDocument(v, s)`, `z' = clampZoom(zoom)`, `pan' = s − d·z'`.
- `transform3d` is ignored by bounds and hit testing in slice 1 (2D only), as it is by drawing until 3D transforms are scheduled.

### 2. Local geometry per node type

Every leaf shape becomes an **`Outline`**: one or more contours of flattened points in the node's local space, each either open or closed. Bounds and hit tests then use the same code for every type. Local space has its origin at the top-left of the node's box.

| Type                       | Outline (local)                                                                                                                                                                                                                                     |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `rectangle`                | `(0, 0, width, height)` with `cornerRadius` `[tl, tr, br, bl]`. When two radii on one side add up to more than that side, all four are scaled by the same factor `min(side / sum)`, which is what Skia's `SkRRect` does, so drawing and hits agree. |
| `ellipse`                  | Inscribed in `(0, 0, width, height)`.                                                                                                                                                                                                               |
| `polygon`                  | `sides` vertices from −90° (top center); with `starRatio < 1`, inner vertices at `starRatio` of the radius sit between them. The unit shape is then scaled so its bounds fill `(0, 0, width, height)`. `cornerRadius` is ignored until slice 2.     |
| `line`                     | One open contour, `(x1, y1)`–`(x2, y2)`. It has no fills.                                                                                                                                                                                           |
| `path`                     | `d` parsed (absolute `M L C Q Z` only, per `PATH_DATA_PATTERN`) and flattened. Every subpath is implicitly closed for the fill test, as in SVG and Skia; only `Z` closes it for the stroke.                                                         |
| `text`                     | Its box: `frame` `area` → `width × height`; `autoHeight` → `width ×` measured height; `point` → measured size. Measurement goes through a `TextMeasurer` (§5).                                                                                      |
| `image`, `video`, `lottie` | `(0, 0, width, height)`, always treated as filled (transparent pixels still hit).                                                                                                                                                                   |

**Flattening.** Ellipses, rounded corners and Béziers are flattened to polylines with a chord tolerance of `0.25 / (zoom · s)` local units, where `s = sqrt(|det(world)|)`: a quarter of a screen pixel. Outlines are cached in a `WeakMap<Node, …>` keyed on the node object, with the tolerance rounded down to a power of two. Documents are frozen and Immer replaces every changed node, so object identity is the invalidation key and nothing has to subscribe to patches.

### 3. Transforms, bounds and the parent index

- `buildParentIndex(doc)` walks every page in O(n) and returns `ParentIndex = ReadonlyMap<NodeId, NodeId | null>` (null for a page root). No parent index exists yet (ADR 0002 left it to the store). The caller rebuilds it when a patch touches `children` or adds or removes a node, the same trigger ADR 0003 §4 uses for selection pruning.
- `worldTransform(doc, parents, id)` composes `transform` from the root down. Roots are in page (document) coordinates, artboards included.
- **Geometry bounds** (`localBounds`, `worldBounds`) are axis-aligned rectangles `Rect { x, y, width, height }`, or `null` for nothing (an empty group). World bounds map the **flattened outline** through the world matrix and take the AABB, which stays tight for rotated ellipses, and are not the transformed local box. Stroke extent is added per visible stroke (`visible && width > 0`): `center` adds `width/2`, `outside` adds `width`, `inside` adds 0, scaled by `s`. The extent is worked out per contour: closed contours use each stroke's alignment, while open contours (every `line`, and open subpaths of a `path`) are always centered, with a `square` cap adding `width/2·√2`. A path with both kinds takes the larger reach, so bounds always contain every stroke hit. Curved shapes (ellipses, rounded corners, paths with `C` or `Q`) are flattened at 0.1 target-space units and the box is grown by that amount, because vertices lie on the curve and the true extent can be slightly outside. Miter spikes are not included in slice 1; slice 2 can use CanvasKit's tight bounds.
- Containers: the union of visible children's bounds, mapped through each child's `transform`. Exceptions: `artboard` is its own `(0, 0, width, height)`; a masked `group` is its mask child's bounds; `scrollGroup` is its `viewport`; `repeatGrid` is `(0, 0, width, height)`; `booleanGroup` is the union of its operands plus its own stroke extent, which overestimates `subtract` and `intersect` until PathOps.
- Effects (shadows, blur) are **not** in geometry bounds. Slice 2 adds `visualBounds` for damage and culling.

### 4. Hit testing

`hitTest` walks `page.children` and every `children` array **top-down** (last child first, since arrays are bottom-first) and returns the first hit, or `null`. Slice 1 uses no spatial index and no container culling: the walk carries the point down through each node's inverse `transform` (so no world matrix or parent index is needed), and container bounds can't be cached by node identity because Immer's flat `nodes` record doesn't replace a parent when only a child changes. Leaves are different: a leaf's outline depends only on its own node object, so each leaf's outline box (grown by stroke reach, the flattening error and the tolerance) is cached next to its outline, and a leaf whose box misses the local point is rejected before any distance or containment pass. The R-tree from ARCHITECTURE.md comes later, if the benchmark under Consequences and risks (#55, #98) needs it.

**The point and the tolerance.** The point is in document coordinates (`screenToDocument` first). `tolerancePx` (default `DEFAULT_HIT_TOLERANCE_PX = 3`) becomes `tol = tolerancePx / zoom` in document space and `tol / s` locally. Each node is tested in its local space by mapping the point through the inverse world matrix. With rotation, flips and translation (`s = 1`) this is exact. With non-uniform scale it is approximate. A node whose world matrix is singular is skipped.

**Leaf rule.** Let `d` be the distance from the point to the outline, and `inside` the fill-rule containment (`fillRule` for paths, nonzero for everything else, open contours closed). A leaf is hit when:

- **Fill:** it is filled and (`inside` or `d ≤ tol`). "Filled" means `fills.some(f => f.visible)`. A shape whose fills are all hidden counts as having no fill. `text`, `image`, `video` and `lottie` are always filled. `line` never is.
- **Stroke:** for any visible stroke of width `w`: `center` → `d ≤ w/2 + tol`; `inside` → `inside ? d ≤ w + tol : d ≤ tol`; `outside` → `inside ? d ≤ tol : d ≤ w + tol`. Open contours and `line` always use `center`. Caps on open ends: `butt` stops at the endpoint, `square` extends it by `w/2`, `round` uses the distance to the endpoint. `dash` is ignored, so dashed strokes hit as if solid.
- `opacity` and `blendMode` don't affect hits. An object at 0% opacity can still be clicked, as in XD.

**Containers and flags.**

- **Hidden** (`visible: false`): the node and its subtree are skipped.
- **Locked:** skipped with its subtree, and the point **passes through** to the nodes below (XD: locked layers can't be selected on canvas). `includeLocked: true` turns this off, for a hover lock badge.
- **`group`, `symbolMaster`, `symbolInstance`:** never hit on their own. Their children are tested, and the group appears in the result's `path`. Instance copies are materialized (ADR 0002), so they're just walked.
- **Mask** (`group.maskId`): the mask child itself is never hit. Every other child is hit only when the point is strictly inside the mask's fill area: no tolerance, no stroke, fills ignored. A container mask uses the union of its leaves. The mask's own `visible` and `locked` flags are ignored, because a mask is never painted. The slice 2 renderer must apply the same rule.
- **`artboard`:** with `clipContent`, children are tested only when the point lies inside `(0, 0, width, height)`. If no child is hit but the point is inside the artboard, the result is the artboard itself with `part: 'background'`. Whether that click selects the artboard or starts a marquee is a #9 tool decision. Title hits are overlay hits (slice 2, screen space).
- **`scrollGroup`:** children are tested only inside `viewport`. The runtime scroll offset is 0 in the editor.
- **`booleanGroup`:** hit as a whole, never as its operands. Its fill area is computed pointwise from the operands' fill containment, which is exact without PathOps: `union` = any, `intersect` = all, `subtract` = the first visible operand and not any other visible one, `exclude` = an odd count. The group's own `fills` decide whether it's filled. Unlike plain shapes, the fill test has no `d ≤ tol` margin, because the pointwise form has no distance to the union's edge; the stroke test does have the margin. Its stroke is approximated in slice 1 as near any operand's outline, which over-hits interior edges; slice 2 strokes the PathOps result. Operands' own paints, `visible` excepted, are ignored, as when drawing.
- **`repeatGrid`:** cells are not materialized (ADR 0002). Inside `(0, 0, width, height)`, the cell under the point and its neighbors on each axis (up to nine cells, so tolerance can reach across a gap) are found from the template's geometry bounds, stroke included, and `colGap`/`rowGap`. `repeatGridLayout` is the single source of that cell box and pitch, and slice 2 draws with it. Cells paint in row-major order, so later cells are on top and are tested first. The point is shifted back by `col·(cellWidth + colGap)`, `row·(cellHeight + rowGap)` and the template subtree is tested. The result carries `cell: { col, row }`; with a grid nested in a template, the innermost cell is reported. Cell overrides (`text`, `resourceId`) don't change geometry in slice 1: point and auto-height text in override cells is measured as the template's text.

**Result and selection.** `HitResult.path` runs from the root (artboard or loose pasteboard object) down to `id`, both ends included, so `ui` can choose without another walk. The XD rule, implemented by the selection tool in #9 and not here: a plain click selects the child of the scope that lies on `path`, where the scope is `focusedGroupId` or the top level, and a top level artboard is skipped, so its child is selected. Cmd/Ctrl-click selects `id` (deep select). Double-click enters the next group on `path`.

### 5. Public API (`packages/render/src`, all exported from `index.ts`)

```ts
// matrix.ts
multiply(a: Matrix, b: Matrix): Matrix; invert(m: Matrix): Matrix | null; determinant(m: Matrix): number;
translate(tx: number, ty: number): Matrix; scale(sx: number, sy?: number): Matrix; rotate(radians: number): Matrix;
applyToPoint(m: Matrix, p: Point): Point; transformRect(m: Matrix, r: Rect): Rect; // AABB of the 4 corners
interface Rect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
unionRect(a: Rect | null, b: Rect | null): Rect | null;

// viewport.ts (Viewport, Point, DEFAULT_VIEWPORT, documentToScreen already exist)
const MIN_ZOOM = 0.025, MAX_ZOOM = 64;
clampZoom(zoom: number): number; viewMatrix(v: Viewport): Matrix; deviceMatrix(v: Viewport, dpr: number): Matrix;
screenToDocument(v: Viewport, p: Point): Point; zoomAt(v: Viewport, screen: Point, zoom: number): Viewport;
panBy(v: Viewport, dx: number, dy: number): Viewport;

// geometry/ (path-data.ts, outline.ts, bounds.ts)
interface Contour { readonly points: Float64Array /* x0,y0,x1,y1,… */; readonly closed: boolean }
interface Outline { readonly contours: readonly Contour[] }
type PathCommand = { type: 'M' | 'L'; x; y } | { type: 'C'; x1; y1; x2; y2; x; y } | { type: 'Q'; x1; y1; x; y } | { type: 'Z' }; // no arcs
parsePathData(d: string): PathCommand[]; flattenPath(cmds: readonly PathCommand[], tolerance: number): Outline;
localOutline(node: Node, tolerance: number, measure?: TextMeasurer): Outline | null; // leaves only
type TextMeasurer = (node: TextNode) => { width: number; height: number };
estimateTextSize: TextMeasurer; // lines × (lineHeight ?? 1.2·fontSize) by 0.6·fontSize·chars, first run's style; slice 2 swaps in Paragraph
type ParentIndex = ReadonlyMap<NodeId, NodeId | null>;
buildParentIndex(doc: BpDocument): ParentIndex;
interface RepeatGridLayout { x; y; cellWidth; cellHeight; pitchX; pitchY }   // template bounds + gaps
repeatGridLayout(doc: BpDocument, grid: RepeatGridNode, measure?: TextMeasurer): RepeatGridLayout | null;
worldTransform(doc: BpDocument, parents: ParentIndex, id: NodeId): Matrix;
localBounds(doc: BpDocument, id: NodeId, measure?: TextMeasurer): Rect | null;      // incl. stroke extent
worldBounds(doc: BpDocument, parents: ParentIndex, id: NodeId, measure?: TextMeasurer): Rect | null;

// hit-test.ts
const DEFAULT_HIT_TOLERANCE_PX = 3;
interface HitOptions { readonly zoom: number; readonly tolerancePx?: number; readonly includeLocked?: boolean; readonly measureText?: TextMeasurer }
interface HitResult {
  readonly id: NodeId; readonly path: readonly NodeId[];
  readonly part: 'fill' | 'stroke' | 'background'; readonly cell?: { readonly col: number; readonly row: number };
}
hitTest(doc: BpDocument, pageId: Id, point: Point, options: HitOptions): HitResult | null;
```

Out of scope for slice 1: marquee/rect selection (#9, built on `worldBounds`), overlay and handle hits (slice 2), `visualBounds`, polygon corner radii, the PathOps boolean outline, and per-glyph text hits.

## Test approach (#62, Vitest)

- **Issue #7 unit tests:** points on the stroke for `inside`, `center` and `outside` (just inside and outside the band, with and without fills); inside a rotated rectangle and a rotated, flipped ellipse, plus a point in the rotated AABB but outside the shape; masks (a point inside a masked child but outside the mask misses, and the mask shape itself is never returned); hidden layers skipped; a locked top layer passes the hit to the layer below and is returned with `includeLocked`.
- **Geometry:** a rounded-corner rect misses at the corner and hits just inside the arc; radius clamping; `evenodd` vs `nonzero` on a self-overlapping path; an open path, filled through its implied close but stroked without it; line caps; all fills hidden means a stroke-only hit; tolerance scales with zoom (3 px at 0.5 and at 8); `artboard` `clipContent` on and off; `background` hits; `booleanGroup` with each `op`; a `repeatGrid` hit in cell `"2,1"` with `cell` set and a gap miss; `scrollGroup` clipping; `path` order for nested groups and instances.
- **Viewport and matrix (fast-check, devDependency `fast-check` 4.11.0, the same pin as model and commands):** `screenToDocument ∘ documentToScreen ≈ id`; `zoomAt` keeps the anchor fixed and clamps to [0.025, 64]; `multiply(m, invert(m)) ≈ IDENTITY`; `deviceMatrix` equals the hand-composed `scale(dpr)·translate·scale`.
- **Bounds:** a rotated ellipse's world bounds are tight (not the rotated box); stroke extent per alignment; a masked group takes the mask's bounds; hidden children are excluded; an empty group gives `null`.

## Consequences and risks

- **Performance (#55, harness in #98):** `packages/render/src/hit-test.bench.ts` (run `pnpm vitest bench --run packages/render`; not part of `pnpm test`) measures `hitTest` on a 5k-leaf document (50 artboards × 100 rotated ellipses, rounded rectangles and curved paths, 2 px strokes) and `buildParentIndex` on 20k nodes. Budget: **under 1 ms** per hit test once caches are warm, and under 5 ms for the index. A deterministic test pins the cheap leaf reject by counting exact distance and containment passes. If the linear walk misses the budget on real documents, add the spatial index; the API doesn't change.
- `commands` must not compute geometry, since it can't import `render`. Tools in `ui` use these functions and put explicit numbers in command args (`node.move` already takes `dx`/`dy`). If a command ever needs bounds itself, `matrix.ts` and `geometry/` move to `@bp/model` without API changes.
- Slice 1 text bounds are estimates. Hit boxes for point and auto-height text will be off until slice 2's `TextMeasurer` uses the CanvasKit Paragraph API, so tests must pass an explicit measurer.
- The approximations (non-uniform scale tolerance, boolean strokes, polygon corners, miter spikes, override text in grid cells) are each listed above so slice 2 can remove them. None of them affects the file format, and there's no schema change.
