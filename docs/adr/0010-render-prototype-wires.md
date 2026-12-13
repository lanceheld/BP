# ADR 0010: Prototype wires in the screen-space overlay (renderer slice 3e)

- **Status:** Accepted (implemented in #7 slice 3e); token values from UI/UX, reconciled by the EM
- **Date:** 2026-12-13
- **Issue:** #7 (slice 3e)
- **Deciders:** System Architect persona; final approval by Lance on merge

## Context

The model stores prototype links as `interactions` on any node (`InteractionSchema`, `packages/model/src/schema/nodes.ts`): a trigger plus an action that is `transition`, `autoAnimate` or `overlay` (with a `destinationId`), `scrollTo` (with a `destinationId`) or `previous` (none). The document also has `flows` (`startArtboardId`) and `homeArtboardId`. In XD's Prototype mode users see each link as a wire: a connector from the right edge of the source element to the left edge of the destination artboard, near its top, ending in an arrowhead. Wires show only in Prototype mode and, by default, only for the selection. Slice 3e draws them in the overlay pass (ADR 0007 §5, 0008, 0009). **Out of scope:** the Design/Prototype mode switch and the Prototype inspector (UI); creating, retargeting or deleting wires by dragging, and wire hit testing (the prototype tool (#9)); flow-start and home markers (§6); Preview playback. Visual values are theme tokens (§7); behavior follows what XD users see (#2), with no XD code or assets.

## Decision

### 1. Renderer API: one more view option, default off

```ts
// draw/grids.ts (next to ViewOptions), re-exported by renderer.ts and @bp/render
export type PrototypeWires = 'off' | 'selection' | 'all';
export interface ViewOptions {
  /* …showGuides, showLayoutGrids, showSquareGrids… */
  readonly prototypeWires: PrototypeWires; // DEFAULT_VIEW_OPTIONS: 'off'
}
```

- `setViewOptions` merges the new key like the others (no-op when unchanged, else `invalidate()`). `ui` sets `'selection'` on entering Prototype mode and `'off'` on leaving it; `'all'` is for Select All in Prototype mode if #9 wants it, and for tests. No new setter: the selection already arrives through `setOverlayState` (ADR 0008 §1).
- **Default `'off'`**, so Design mode and all 91 existing goldens are byte-identical (run the suite without `--update` first).
- **`'selection'`** [verify against XD]: wires whose source is a selected node, plus, for a **selected artboard**, the wires of every node inside it (selecting a screen shows that screen's links). Only outgoing wires; a wire into a selected artboard isn't shown. **`'all'`**: every wire on the page.
- `OverlayLayout` gains `wires: readonly WireLayout[]` (§3), for the test hooks and the future wire tool.

### 2. Which interactions produce a wire

- **Source** is the node that owns the interaction: an artboard or any nested node, including group-like containers. It must resolve through the same walk as the selection base (ADR 0008 §2: present, on the current page, it and every ancestor `visible`). Locked sources still draw.
- **Destination:** `transition`, `autoAnimate`, `overlay` → `destinationId` must be a visible **artboard** root on the current page; `scrollTo` → any visible node on the current page (resolved like the source). Missing, hidden, wrong-type or other-page destinations draw **nothing** (no dangling stub): a stale id can't throw, and the Prototype inspector (UI) is where a broken link is reported.
- **`previous`** has no destination and draws no wire in this slice [verify: XD's on-canvas cue for "Previous artboard", if any, is a later UI/UX call].
- **Self-links:** a wire whose source **is** its destination (an artboard linking to itself) is skipped. A node linking to its own artboard draws normally (the curve leaves to the right and comes back to the artboard's left edge).
- **Duplicates:** several interactions with the same source and destination (for example tap and keypress) draw one wire; the layout keeps the first interaction's id.
- **Symbols and repeat grids:** instance contents are materialized nodes (`sourceId`, ADR 0002), so their interactions draw like any node's. Repeat-grid cells aren't materialized: a node in the template draws one wire, from the template cell (`"0,0"`) only.

### 3. Geometry (pure, in new `draw/wires.ts`)

```ts
export interface WireLayout {
  readonly sourceId: NodeId;
  readonly destinationId: NodeId;
  readonly interactionId: Id;
  readonly action: WireAction; // 'transition' | 'autoAnimate' | 'overlay' | 'scrollTo'
  readonly start: Point; // CSS px, unsnapped
  readonly end: Point; // the arrow tip, on the device grid
  readonly points: readonly number[]; // the flattened curve, x,y pairs, ending at the arrow's base
  readonly arrow: readonly number[]; // closed triangle, x,y pairs: tip, then the two base corners
  readonly selected: boolean; // selected style: WIRE_WIDTH_SELECTED, full alpha, start dot
  readonly width: number; // the curve's stroke width in CSS px (whole device pixels)
}
export function wireCurve(start: Point, end: Point): readonly [Point, Point, Point, Point]; // cubic control points
export function layoutWires(doc, parents, pageId, selection, frame, mode: PrototypeWires, measure?): WireLayout[];
```

- **Endpoints** use the screen AABB of each node's oriented `geometryBox` quad (ADR 0008 §2; no stroke extent, so rotated nodes still start from their visual right edge). **Start:** the midpoint of the source box's right edge. **End (artboard):** on the destination's left edge at `top + min(WIRE_END_INSET, height / 2)`, a constant screen distance below the top so the arrow clears the title, clamped for tiny zoom **[verify against XD: the landing height]**. **End (`scrollTo`):** the destination box's left-edge midpoint.
- **Routing:** one cubic Bézier with horizontal tangents: `c1 = start + (d, 0)`, `c2 = end − (d, 0)` (here `end` is the arrow's base, `tip − (WIRE_ARROW_SIZE, 0)`: the curve ends at the base and the tip touches the edge), `d = clamp(|end.x − start.x| / 2, WIRE_MIN_TANGENT, WIRE_MAX_TANGENT)`. A destination to the left of the source gives an S-shaped loop out the right and in from the left, which keeps the arrow always pointing right into the destination **[verify against XD: the S-loop for backward links]**. Orthogonal routing is not built (no obstacle avoidance in XD's wires either, as far as users see).
- **Flattening, no new primitive:** the curve becomes a polyline of `n = clamp(ceil(controlPolygonLength / 8), 4, 64)` segments, stroked with the existing `drawOverlayPolygon(points, false, null, stroke)`; the arrow is a filled `drawOverlayPolygon(arrow, true, color, null)`; the start dot is a closed 12-gon of `WIRE_START_DOT_RADIUS`, filled with `WIRE_START_FILL` and stroked with `WIRE_START_STROKE` at `WIRE_START_STROKE_WIDTH`, drawn only for selected-style wires. `DrawBackend` is unchanged, so the recording and no-op backends need nothing new. Each costs one short-lived CanvasKit `Path` (ADR 0008 §4), bounded by the cap below.
- **Constant width, crisp enough:** stroke width `wd = max(1, round(w × dpr))` device px, drawn as `wd / dpr` CSS px, at every zoom, with `w = WIRE_WIDTH_SELECTED` for a selected-style wire and `WIRE_WIDTH` otherwise.
- **Selected and dim styles:** in `'selection'` mode every drawn wire is selected-style. In `'all'` mode a wire is selected-style when its source is selected or inside a selected artboard (the `'selection'` rule); the rest are dim: `WIRE_WIDTH`, with `WIRE_ALPHA_DIM` multiplied into the color (the arrow too), and no start dot. Dim wires draw first, selected ones last. The dimming **[verify against XD]**. Curves are anti-aliased and **not snapped** (a curve can't sit on the pixel grid); only the arrow tip is rounded to the device grid so it touches the artboard edge exactly. The polyline ends at the arrow's base, so the stroke doesn't poke through the tip.
- **Culling and cap:** a wire whose control-point AABB (which contains the curve), grown by `WIRE_ARROW_SIZE`, misses the canvas is skipped and left out of `wires`. A frame-wide safety cap `MAX_WIRES_PER_FRAME = 1024` (a constant like `MAX_GRID_RECTS_PER_FRAME`, not a token) stops laying out wires once reached, in page order.
- **Per-document cache:** `WeakMap<BpDocument, Map<Id, WireSource[]>>` lists, per page, the nodes that own at least one interaction with a destination, built once per document object in O(nodes) and only when `prototypeWires !== 'off'`. Source and destination boxes come from the overlay's existing per-document base cache (ADR 0008 §2), which lives in the leaf module `draw/overlay-base.ts` shared by `overlay.ts` and `wires.ts` (no import cycle), so panning a large prototype only re-applies the view. Same Immer auto-freeze invariant.

### 4. Z-order in the overlay

**layout-grid columns → square-grid lines → artboard guides → page guides → artboard titles → hover → per-item outlines → selection box → wires (curve, arrow, start dot) → handles.**

- Within the wires step: all dim wires (curve, arrow), then all selected wires (curve, arrow, start dot).
- Wires go **above titles and the selection box** because they connect artboards across the pasteboard and the start dot sits on the selected node's right edge: it must read over the box, and a wire passing over a title must stay visible.
- **Handles stay topmost** because they are the only overlay hit targets (ADR 0008 §5); the start dot falls exactly on the `e` handle's center. In Prototype mode XD shows no resize handles, so `ui`/#9 is expected to hide them there; that switch is #9's (the `hideHandles` option ADR 0008 §3 didn't add), not this slice's. Until then a test that shows both will see the handle over the dot.
- Wires are overlay-only, so they never reach raster export or Preview (`drawScene` only), like grids (ADR 0009 §1).

### 5. Hit testing

**Not in this slice.** `hitTestOverlay` and `OverlayHit` are unchanged; wires are never hit, and clicks fall through to `hitTest` as before. The prototype tool will add `{ kind: 'wireStart'; sourceId }` (drag to create or retarget) and possibly `{ kind: 'wire'; sourceId; interactionId }`, tested on the stored, unsnapped `WireLayout` with a slop token, ordered after handles; decided then.

### 6. Deferred

- **Flow-start and home markers** (the flag or home tag at an artboard's top-left in Prototype mode, from `flows[].startArtboardId` and `homeArtboardId`) need a glyph, the flow name as text, a hit target and title collision rules; they go in a follow-up slice with token names `FLOW_START_*` reserved. `homeArtboardId` is read by no renderer code yet.
- The wire handle shown on a selected node that has **no** interaction yet (the drag affordance to create one) belongs to the prototype tool.
- Distinguishing action types visually (for example overlay vs transition), highlighting the hovered wire, and the `previous` cue are UI/UX follow-ups; none changes the API.

### 7. Theme tokens (`draw/theme.ts`; UI/UX values, by observation, verify against XD)

All screen-constant; retuned in `theme.ts` only.

| Token                     | Value        | Notes                                                                                                                                                            |
| ------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `WIRE_COLOR`              | `#1473e6ff`  | same as `SELECTION_COLOR`                                                                                                                                        |
| `WIRE_WIDTH`              | 2            | CSS px; not-selected wires (`'all'` mode)                                                                                                                        |
| `WIRE_WIDTH_SELECTED`     | 3            | CSS px; selected-style wires                                                                                                                                     |
| `WIRE_ALPHA_DIM`          | 0.9          | multiplied into the color of not-selected wires; WCAG contrast over the pasteboard `#e5e5e5` is 3.19:1 (0.85 gives 2.99:1, 0.75 gives 2.60:1, full alpha 3.61:1) |
| `WIRE_ARROW_SIZE`         | 8            | CSS px, length; filled triangle, tip on the destination's left edge, curve ends at the base                                                                      |
| `WIRE_ARROW_WIDTH`        | 8            | CSS px, the base                                                                                                                                                 |
| `WIRE_START_DOT_RADIUS`   | 4            | CSS px; selected-style wires only                                                                                                                                |
| `WIRE_START_FILL`         | `WIRE_COLOR` |                                                                                                                                                                  |
| `WIRE_START_STROKE`       | `#ffffffff`  |                                                                                                                                                                  |
| `WIRE_START_STROKE_WIDTH` | 1            | CSS px                                                                                                                                                           |
| `WIRE_END_INSET`          | 40           | CSS px below the destination's top, clamped to half its height [verify against XD]                                                                               |
| `WIRE_MIN_TANGENT`        | 40           | CSS px                                                                                                                                                           |
| `WIRE_MAX_TANGENT`        | 200          | CSS px                                                                                                                                                           |

`FLOW_START_*` names are reserved for the deferred flow-start marker (§6) and not defined yet.

### 8. Performance (#55)

Bench, no-op backend, warm caches, on the 5k-leaf document with 500 interactions spread over its 50 artboards: **≤ +0.01 ms** with `'off'` (one option check, no cache build); **≤ +0.05 ms** with `'selection'` and one selected node; **≤ +0.2 ms** with a selected artboard holding 20 linked nodes; **≤ +0.5 ms** with `'all'` at fit-to-screen. The source-list build (once per document object) is benched separately: **≤ 1 ms** on 5k nodes.

## Test approach (#62)

- **Unit, pure (`draw/wires.test.ts`):** `wireCurve`: tangents horizontal, `d` clamped at both bounds, destination left of the source gives `c1.x > start.x` and `c2.x < end.x`. `layoutWires`: start on the right-edge midpoint (also for a 30° rotated and a nested source), end at `top + WIRE_END_INSET` and clamped to half height on a tiny artboard, `scrollTo` ends at the target's left-edge midpoint; `previous`, missing, hidden (destination or source ancestor), non-artboard and other-page destinations give nothing; self-link skipped, link to own artboard kept; duplicate source/destination pairs collapse to one; instance contents draw, a repeat-grid template draws once; `'off'` → `[]`, `'selection'` → only selected sources plus a selected artboard's descendants, `'all'` → every wire; off-canvas wires culled; the cap stops at `MAX_WIRES_PER_FRAME`; width `wd` at DPR 1, 2 and 1.5; the polyline ends at the arrow base and the tip is on the device grid.
- **Recording backend:** order (grids, guides, titles, hover, selection, wires, handles) in one balanced overlay block; per wire one open stroked polygon, one closed filled arrow and one dot; no `drawShape`; `setViewOptions({ prototypeWires })` with an equal value doesn't invalidate; default options draw no wire ops.
- **Goldens** (via the existing `GoldenCase.viewOptions`; the 91 existing goldens unchanged): `wire-transition`, `wire-dpr2`, `wire-backward` (destination to the left), `wire-nested-source`, `wire-rotated-source`, `wire-scrollto`, `wire-own-artboard`, `wire-selection-artboard` (a selected artboard's links only), `wire-all`, `wire-with-selection` (z-order with box, title and handles), `wire-zoom-out`, `wire-broken` (missing/hidden destinations: artboards only).
- **E2E (`e2e/wires.spec.ts`, QA):** hooks `setViewOptions({ prototypeWires })` (existing) and new `overlayWires()` (per wire: source, destination, action, start, end). A fixture with two artboards, a button linking to the second and a `scrollTo`, at DPR 1 and 2, WebGL and `?bpRenderer=software`: by default (`'off'`) the pixels along the wire path are unchanged; with `'selection'` and the button selected, `overlayWires()` lists one wire, a pixel inside the arrowhead equals `WIRE_COLOR`, and the end point is on the destination's left edge; `'all'` lists both; `hitTestOverlay` on a wire returns `null`.
- **Perf:** `draw-scene.bench.ts` adds the §8 cases.

## Consequences and risks

- `ViewOptions` gains `prototypeWires` (`PrototypeWires` exported); `OverlayLayout` gains `wires`; new `draw/wires.ts` exports `WireLayout`, `wireCurve`, `layoutWires` and `MAX_WIRES_PER_FRAME`, plus `WireAction` (all exported from `@bp/render`); `drawWires` and `wireStartDot` stay internal to `draw/`. `DrawBackend` is unchanged. The `ui` test hooks gain `overlayWires()`. No schema, file-format or plugin-API change; no new dependency.
- The `'selection'` rule (artboard selection shows its descendants' wires, outgoing only), skipping `previous`, the landing height, the dim style in `'all'` mode and the S-loop for backward links are UI/UX-reviewable **[verify against XD]** defaults; changing them doesn't change the API.
- The overlap deviation of ADR 0009 §1 applies to wires too: they draw above all content, which matches how XD users see them.
- Hiding resize handles in Prototype mode is left to #9; until then wires and handles can overlap (§4).
