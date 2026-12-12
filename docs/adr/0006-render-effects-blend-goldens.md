# ADR 0006: Effects, blend modes and golden images (renderer slice 3a)

- **Status:** Proposed
- **Date:** 2026-12-12
- **Issue:** #7 (slice 3a)
- **Deciders:** System Architect persona; final approval by Lance on merge

## Context

[ADR 0005](0005-render-surface-loop.md) draws fills, strokes, groups, masks and artboards, with `opacity` but every `blendMode` drawn as normal and no `effects`. Slice 3a adds every effect and blend mode that [ADR 0002](0002-scene-graph-schema.md) defines to the draw path, and the golden-image tooling from #62 with one golden per node type, fill type, stroke alignment, blend mode and effect (the last unticked box in #7's **Tests**).

The model (`packages/model/src/schema/paint.ts`, `primitives.ts`):

- `Effect` = `dropShadow | innerShadow` (`color`, `x`, `y`, `blur`), `backgroundBlur` (`amount`, `brightness`, `opacity` 0..1), `objectBlur` (`amount`), each with `visible`. `effects` is an array on every node.
- `BlendMode` = `normal`, `darken`, `multiply`, `colorBurn`, `lighten`, `screen`, `colorDodge`, `overlay`, `softLight`, `hardLight`, `difference`, `exclusion`, `hue`, `saturation`, `color`, `luminosity`. `GroupBlendMode` adds `passThrough` and is used by `group`, `repeatGrid`, `symbolMaster`, `symbolInstance` and `scrollGroup`. `artboard`, `booleanGroup` and the leaves use `BlendMode`.

**Out of scope (3b and later):** artboard titles and the bundled font, the overlay layer, dirty rectangles and `SkPicture` caching, container masks via PathOps, `booleanGroup`/`text`/`image` drawing, `angular` and `image` paints. No schema or file-format change.

Behavior follows what XD users see (#2). Where XD's exact behavior isn't confirmed, the rule below says **(our choice)**; UI/UX can check those against XD and change a constant or a rule without touching the API.

## Decision

### 1. Where effects are applied

Every node's **layer** (opacity, blend mode, image filters) opens in the **parent's space, before `concat(node.transform)`**. Today the opacity layer opens after the concat; it moves.

- Shadow offsets and layer blur radii are therefore in parent (artboard) units (a background blur is drawn under `concat(transform)`, so its sigma follows the node's scale; see Implementation notes): rotating a shape doesn't rotate its shadow, and a non-uniformly scaled node still gets a round blur **(our choice; believed to match XD, where X/Y stay screen-aligned under rotation)**. Zoom and DPR scale them, because they're part of the parent matrix.
- Layer bounds are `transformRect(node.transform, contentBox)` grown by the effect outset (§4). `contentBox` is the leaf's `paintBox`, the box of an artboard, scroll group or repeat grid, and `null` (unbounded, as today) for groups.

**Blur units.** Every blur in the model is converted with `sigma = value × BLUR_SIGMA_PER_UNIT`, where `BLUR_SIGMA_PER_UNIT = 0.5` (in `draw/effects.ts`). For shadows this matches CSS `box-shadow`, where blur radius = 2σ, and XD's CSS export writes the shadow `B` value as the `box-shadow` blur. Using the same factor for `objectBlur` and `backgroundBlur` `amount` is **(our choice)**.

### 2. Each effect

| Effect                 | Drawn as                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dropShadow`           | `ImageFilter.MakeDropShadowOnly(x, y, σ, σ, color, input)`, composited **beneath** the content in the node's layer. It follows the content's alpha, so a stroke-only shape casts a stroke-shaped shadow, and a shadow shows through translucent fills.                                                                                                                                                                                                        |
| `innerShadow`          | An image-filter graph on the content's alpha, painted on top of the content and clipped to it: `inv = ColorFilter(alpha' = 1 − a, rgb' = 0)`, `sh = Blur(σ, Decal, Offset(x, y, inv))`, `tint = ColorFilter(Blend(color, SrcIn), sh)`, `out = Blend(SrcATop, background = input, foreground = tint)`. Verified in Node against CanvasKit 0.42.0: offset (4, 4) darkens the top and left inner edges, and the outside stays untouched.                         |
| `objectBlur`           | `ImageFilter.MakeBlur(σ, σ, Decal, input)` on the content (after inner shadows, before drop shadows).                                                                                                                                                                                                                                                                                                                                                         |
| `backgroundBlur`       | **Leaves only.** Before the node's own layer, in the parent layer: `save`, `concat(transform)`, `clipShape(fillShape, 'intersect')`, `saveLayer(paint α = node.opacity, bounds = box, backdrop = ColorFilter(brightness, Blur(σ, Clamp)))`, `restore`, `restore`. The node's **fills** are then drawn at `opacity × effect.opacity` (the frosted-glass tint) and strokes at full opacity **(our choice; matches how XD's "effect opacity" reads in the UI)**. |
| visible: false, no-ops | Skipped: `visible: false`, a shadow whose color alpha is 0, a blur of 0.                                                                                                                                                                                                                                                                                                                                                                                      |

- **Order inside one layer:** content (fills, then strokes, as today) → inner shadows in array order → object blurs (several chain) → drop shadows, each computed from the content so far (after inner shadows and blur) and the shadows merged beneath it, index 0 lowest, with no shadows of shadows (see Implementation notes). This is the same "index 0 painted first" rule fills use. Inner shadows apply to the whole content, strokes included **(our choice)**.
- **`brightness`:** clamped to −100..100 and added to R, G and B as `brightness / 100` by a color matrix after the blur **(our choice; XD's slider range is unconfirmed)**.
- Only the **first** visible `backgroundBlur` is drawn; XD allows one blur per object. A `backgroundBlur` on a container is ignored in 3a (documented mismatch; it needs the container's union shape).
- **Backdrop limit (Skia):** the backdrop is what's already in the current layer. Under an ancestor that opened a layer (opacity, a blend mode, effects, isolation), the glass only sees siblings drawn inside that ancestor. §5 avoids layers that aren't needed, so the common case (glass over an artboard) works.

### 3. Blend modes

Each model mode maps 1:1 to `CanvasKit.BlendMode`: `normal` → `SrcOver`, and the other 15 to the CanvasKit value of the same name (`colorBurn` → `ColorBurn`, …, `luminosity` → `Luminosity`). The table lives in `canvaskit/ck-backend.ts` only.

- **Leaves:** with exactly one draw step and no filters, the blend mode goes on that paint (with the folded opacity, as today). With several steps (fill + stroke, several fills) or any filter, it goes on the node's layer, so the object is composited first and then blended once, as in XD.
- **Containers:** a non-normal mode opens a layer with that mode. The children are isolated inside it and the layer blends with what's below.
- **`passThrough`:** no layer of its own; children blend straight into the backdrop. If the node also needs a layer for opacity or effects, it gets a `SrcOver` layer, and its children then blend inside that layer **(our choice; a documented approximation of XD's pass-through + opacity)**.
- **`normal` on a container (and every `artboard`) isolates**, but a layer is only opened when isolation would change pixels: the subtree contains a node whose blend mode isn't `normal` or `passThrough`. `isolatingContainers(doc): ReadonlySet<NodeId>` computes this in one O(n) pass, cached in a `WeakMap<BpDocument, …>` (the doc object changes on every edit, as Immer replaces it), with a fast path that returns the empty set when no node blends. So the pasteboard never takes part in blending, and 5k-layer documents without blend modes pay nothing.
- **Note for PM (not changed here):** `createNode('group')` defaults to `blendMode: 'normal'`, while XD groups default to Pass Through. Visually identical unless a child blends; see Open questions.

### 4. Bounds, culling and hit testing

- `effectOutset(effects): Outset` (`{ left, top, right, bottom }`, parent units, rounded up). Drop shadow: `left = max(0, 3σ − x)`, `right = max(0, 3σ + x)`, `top = max(0, 3σ − y)`, `bottom = max(0, 3σ + y)`. Object blur: `3σ` on every side, added before the shadow outsets. Inner shadow and background blur: 0. Union over all visible effects.
- **Culling** uses the **visual box** `grow(transformRect(node.transform, paintBox), outset)`, tested with `culled(ctx, parentWorld, visualBox)`. It's cached per node object in the leaf plan. A clipping artboard is culled by its rect grown by its own outset. Other containers stay unculled (ADR 0005).
- **Hit testing ignores effects**, as it already ignores opacity and blend mode: clicking on a shadow or on the halo of a blur selects nothing, as in XD. Geometry bounds (`localBounds`/`worldBounds`, selection boxes, snapping) exclude effects. No change to `hit-test.ts` or `bounds.ts`.
- **Masks and clipping:** a masked group's layer opens before the mask clip, so the group's own shadow follows the masked result and lies outside the mask. Children's shadows are inside the clip and get cut by the mask. Effects on the mask child are ignored (it's never painted). A `clipContent` artboard clips its children's shadows at its edge; the artboard's own effects are drawn outside its clip. Repeat grid cells each draw the template's effects.

### 5. `DrawBackend` changes (`draw/backend.ts`)

No CanvasKit type crosses the interface. `BlendMode` is imported from `@bp/model`.

```ts
import type { BlendMode } from '@bp/model';

export interface ShadowSpec {
  readonly dx: number; // parent units, applied in the layer's space
  readonly dy: number;
  readonly sigma: number;
  readonly color: RGBA;
}
/** Image filters on a layer's content, applied in this fixed order. */
export interface FilterSpec {
  readonly innerShadows: readonly ShadowSpec[]; // on top of the content, clipped to its alpha, in order
  readonly blurSigma: number; // object blur after inner shadows; 0 = none (several blurs combine as sqrt(Σσ²))
  readonly dropShadows: readonly ShadowSpec[]; // each from the content above, merged beneath it, index 0 lowest
}
export interface LayerSpec {
  readonly opacity: number; // 1 = opaque
  readonly blend: BlendMode; // 'normal' = SrcOver
  readonly filter: FilterSpec | null;
  readonly bounds: Rect | null; // in the current (parent) space; already grown by the effect outset
}
export interface PaintSpec {
  // …existing fields…
  readonly blend?: BlendMode; // absent = 'normal'
}
export interface DrawBackend {
  // …save, restore, concat, clear, clipRect, clipShape, drawShape unchanged…
  saveLayer(layer: LayerSpec): void; // replaces saveLayer(opacity, bounds)
  /** Draws the blurred, brightened backdrop inside `clip` (current space) at `opacity`. Clip and blur are undone before it returns. */
  backdropBlur(clip: ShapeSpec, box: Rect, sigma: number, brightness: number, opacity: number): void;
}
```

- `RecordingBackend` records `{ op: 'saveLayer'; layer: LayerSpec }` and `{ op: 'backdropBlur'; clip; box; sigma; brightness; opacity }`. `balanced` is unchanged (`backdropBlur` is self-contained). The bench's no-op backend gets the new method.
- `CanvasKitBackend.saveLayer` builds one `Paint` with `setAlphaf(opacity)`, `setBlendMode(…)` and `setImageFilter(graph)` (§2), and calls `canvas.saveLayer(paint, bounds)`. Filters, color filters and paints go on the frame's dispose list; the leak test covers a frame with every effect. `backdropBlur` uses `canvas.saveLayer(paint, bounds, backdropFilter)` (the 3rd argument of CanvasKit 0.42's `saveLayer`; `backdropTileMode` stays `Clamp`, so canvas edges don't darken).
- `drawShape` sets `paint.setBlendMode` when `blend` is present and not `normal`.

**Draw order for one leaf** (`drawLeaf`; containers follow the same frame with their body in place of the steps):

```
save
  [backdropBlur]            leaf with a visible backgroundBlur: save; concat(T); backdropBlur(fill, box, σ, b, node.opacity); restore
  [saveLayer(LayerSpec)]    when any of: filters; opacity < 1 with >1 step; blend ≠ normal with >1 step; isolating container; container opacity < 1 or blend
  concat(T)
  steps (fills, strokes; inside/outside strokes clipped as today)
  [restore]
restore
```

The `LeafPlan` (cached per node object, ADR 0005) grows: `layer: LayerSpec | null` (bounds in parent space), `backdrop: { sigma; brightness } | null`, `visualBox: Rect`, and steps with `opacity` and `blend` folded in when no layer is used. Effects are converted once by `effectsFor(effects)` in the new pure module `draw/effects.ts`, also cached by array identity.

### 6. Golden images (#62)

**Rendering.** Through the real `CanvasKitBackend` and `drawScene` on a CPU surface (`ck.MakeSurface`), with CanvasKit loaded by the existing `loadNodeCanvasKit()`. Every case is a fixed size (`96×96` by default, `160×96` for blend boards), viewport `{ zoom: 1, panX: 0, panY: 0 }`, **DPR 1**, pixels read as RGBA_8888 unpremultiplied sRGB. The pasteboard clear makes every pixel opaque.

**PNG with no PNG dependency.** CanvasKit encodes and decodes: `ck.MakeImage(info, pixels, width × 4).encodeToBytes()` writes a golden or diff, and `ck.MakeImageFromEncoded(bytes).readPixels(…)` reads one. Verified in Node: decode(encode(pixels)) equals the raw pixels byte for byte, and two renders give the same PNG (same SHA-1). The comparison is on decoded pixels, never PNG bytes.

**Comparison.** `pixelmatch(actual, expected, diff, w, h, { threshold })`, then `diffPixels ≤ maxDiffPixels`. Defaults: `threshold: 0.05`, `maxDiffPixels: 0`. A case can override both; any override needs a comment. A size mismatch fails.

**Files.**

| Path                                        | Contents                                                                                                                                                                                                                              |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/render/src/golden/golden.ts`      | `renderCase(ck, c): Pixels`, `encodePng`, `decodePng`, `compareGolden(ck, name, pixels, opts): { ok; diffPixels; message }`, plus the helpers `goldenFiles`, `deleteGolden` and `fileBytes`. Test-only: not exported from `index.ts`. |
| `packages/render/src/golden/cases.ts`       | `GOLDEN_CASES: readonly GoldenCase[]`, `GoldenCase = { name; width?; height?; build(): BpDocument; threshold?; maxDiffPixels? }`, built in code with `makeDoc()` from `test-helpers.ts` (fixed ids).                                  |
| `packages/render/src/golden/golden.test.ts` | One `it` per case. Also fails when a PNG in `goldens/` has no case (stale file), and enforces the size budget.                                                                                                                        |
| `packages/render/goldens/<name>.png`        | The goldens, committed directly.                                                                                                                                                                                                      |
| `packages/render/.golden-diff/`             | On failure: `<name>.actual.png` and `<name>.diff.png`; the failure message gives the path and the diff count. Add `.golden-diff/` to the root `.gitignore`.                                                                           |

**Update workflow.** `pnpm goldens:update` (new root script: `vitest run --project @bp/render --mode update-goldens src/golden`). In that mode (`import.meta.env.MODE === 'update-goldens'`, which works the same on Windows; `UPDATE_GOLDENS=1` is accepted as well) every case writes its PNG and passes. Otherwise a **missing golden fails** with "run `pnpm goldens:update`", so nothing is created silently. An updated golden shows as a binary diff in the PR; reviewers open the PNGs.

**Determinism rules.** No text nodes and no image resources (fonts and decoders vary); fixed sizes, DPR 1, zoom 1; fixed ids; no time or randomness. `canvaskit-wasm` stays exactly pinned; a bump regenerates every golden in the same PR. Goldens are generated on Linux. CanvasKit is WASM, so CPU output should be the same on macOS and Windows; if it ever differs, Linux (CI) is the reference.

**Size budget and LFS.** Git LFS isn't set up: there's no `.gitattributes`, and CI's `actions/checkout` doesn't pass `lfs: true`. #62's "Git LFS" note is therefore a follow-up for Lance (LFS storage and bandwidth quotas on GitHub may cost money). Until then, PNGs are committed directly under a budget the test enforces: **≤ 12 KB per file and ≤ 400 KB for the folder**. The 56 cases below (13 + 5 + 6 + 20 + 12) come to about 2–4 KB each, about 240 KB in total.

**CI.** `Lint and test` already runs `pnpm run test:coverage` on `ubuntu-latest`, so goldens run in CI with **no workflow change**. Uploading `.golden-diff/` as an artifact on failure needs `.github/workflows/test.yml`; that is a **follow-up issue** (Security review; Lance merges, since `.github/` blocks auto-merge). Meanwhile the failure message has the diff count and failing case names.

**Golden cases** (name = file name; grouped by what #7 asks for):

- **Node types drawn today (13):** `node-rectangle`, `node-rectangle-rounded`, `node-ellipse`, `node-polygon` (plus a star), `node-line` (round caps), `node-path` (closed + open contours, `evenodd` hole), `node-group-opacity` (50 %), `node-group-masked` (leaf mask), `node-artboard-clip` (fill, overflowing child clipped), `node-artboard-noclip`, `node-scroll-group`, `node-repeat-grid` (3×2), `node-symbol-instance`. Not drawn yet, so no golden: `booleanGroup`, `text`, `image`, `video`, `lottie`.
- **Fill types drawn (5):** `fill-solid`, `fill-linear`, `fill-radial` (elliptical), `fill-stacked` (three fills, partial paint opacity), `fill-hidden` (hidden fill shows nothing). `angular` and `image` aren't drawn yet.
- **Strokes (6):** `stroke-inside`, `stroke-center`, `stroke-outside` (on a rounded rect), `stroke-open-path`, `stroke-dash`, `stroke-gradient`.
- **Blend modes (16 + 4):** `blend-<mode>` for each of the 16 `BlendMode` values (a gradient circle over a board of RGB and grayscale ramps, so every mode gives a distinct image), plus `blend-leaf-fill-and-stroke` (layer, not per paint), `blend-group-multiply`, `blend-group-normal-isolates` (a multiply child doesn't reach the artboard behind the group) and `blend-group-pass-through` (it does).
- **Effects (12):** `effect-drop-shadow`, `effect-drop-shadow-multiple`, `effect-drop-shadow-stroke-only`, `effect-drop-shadow-rotated` (offset stays parent-aligned), `effect-inner-shadow`, `effect-object-blur`, `effect-background-blur` (over stripes, with brightness and effect opacity), `effect-combined` (drop + inner + object blur), `effect-group-shadow`, `effect-opacity` (50 % node: the shadow fades too), `effect-masked` (child shadow cut by the mask), `effect-artboard-clip` (child shadow clipped at the artboard edge). `visible: false` is a unit test (same calls as no effect), not a golden.

### 7. New dependency

| Package      | Version (exact) | Where                        | License | Released   | Notes                                                                                                                                                       |
| ------------ | --------------- | ---------------------------- | ------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pixelmatch` | `8.0.0`         | `@bp/render` devDependencies | ISC     | 2026-10-06 | Latest; ESM, ships its own types (no `@types/pixelmatch`). 37 kB unpacked. Its only dependency is `pngjs@^7.0.0` (7.0.0, MIT, 2023-02-20), used by its CLI. |

Both are dev-only, so `pnpm run audit` (production) is unaffected. **Needs Security review** (new dependency). No other new package: PNG work uses CanvasKit.

## Test approach

- **`draw/effects.ts` (unit):** σ conversion; outsets for each effect, including negative offsets and blur + shadow; hidden and no-op effects dropped; order (inner, blur, drops); first background blur only; brightness clamp.
- **Scene walk with `RecordingBackend`:** layer opens before `concat`, with bounds in parent space grown by the outset; one-step leaf puts `blend` and opacity on the paint and opens no layer; two-step leaf with a blend or a filter opens one layer; container blend opens a layer; `passThrough` opens none (and `SrcOver` with opacity); a `normal` group isolates only when a descendant blends, and the doc with no blends opens no extra layers; `backdropBlur` comes before the layer and fills get `× effect.opacity`; container `backgroundBlur` ignored; mask child's effects ignored; a leaf culled by geometry but with a shadow on screen is drawn; calls stay balanced.
- **Hit testing:** a point on a drop shadow and on an object-blur halo misses; the shape still hits.
- **`CanvasKitBackend` (CPU, real CanvasKit):** a few `readPixels` checks per effect (shadow pixel darker, inner edge darker, outside unchanged, multiply color); the leak count after a frame using every effect and blend mode returns to the path-cache size.
- **Goldens:** §6. **E2E:** unchanged.
- **Perf (#55):** run `draw-scene.bench.ts` before and after; the CPU walk must stay within ADR 0005's budget (2 ms fit-to-screen, 0.5 ms zoomed), which is why `isolatingContainers` is per document with a fast path. GPU cost of many shadow layers is measured in #112; picture caching comes after those numbers.

## Consequences and risks

- **Layer cost:** every node with effects gets an offscreen layer; unbounded group layers cover the clip. Fine for typical documents; a page full of shadowed objects needs the picture cache (later slice).
- **Unconfirmed XD behaviors** are marked **(our choice)**: σ factor for blurs, parent-space shadows under rotation, inner shadow over strokes, brightness scale, glass tint via fill opacity, pass-through with opacity. Each is a constant or one branch, and each has a golden, so a correction shows up as a golden diff.
- **Documented mismatches after 3a:** container `backgroundBlur` ignored; backdrop limited to the enclosing layer; container masks still clip to bounds (ADR 0005).
- Goldens in plain git grow the repo over time; the budget and the stale-file check limit that until LFS is decided.

## Open questions for Lance

1. **Git LFS for goldens** (#62): set up LFS (quota/cost on GitHub, plus a CI checkout change) or keep small PNGs in plain git under the budget above? Recommendation: plain git for now.
2. **Group blend default:** should new groups default to `passThrough` as in XD, instead of `normal`? It's a model/commands change (factory default plus a command test), not a schema change; it only matters once a child uses a blend mode.
3. **Golden diff artifact in CI:** OK to open a follow-up that edits `.github/workflows/test.yml` (manual merge)?

## Implementation notes

What slice 3a built, and where it differs from the text above (the code is the reference):

- **Several drop shadows** are each computed from the content after inner shadows and object blur (not from the result of the shadow below), then merged with `SrcOver`, index 0 lowest, and the content on top. This keeps "a shadow follows the content's alpha" true for every shadow, so there are no shadows of shadows. The outset is the union (max) over the shadows, plus the object-blur reach.
- **Unclipped artboards** (`clipContent: false`) open an unbounded layer (`bounds: null`) instead of one bounded to the artboard's rect, because their children may overflow and a bounded layer would cut them off. Clipping artboards, scroll groups and repeat grids keep the box bounds.
- **Culling** of a leaf or container with effects tests `grow(transformRect(transform, box), outset)` against the parent's world matrix; without an outset it keeps the exact earlier test (`world` plus the local box), so rotated nodes aren't culled more loosely than before.
- **Background blur** is drawn under `concat(node.transform)`, so the blur sigma scales with a scaling node transform; only the layer filters (shadows, object blur) are in parent space. Rotation and translation, the usual cases, are unaffected.
- **Group-like blend** is read from `node.blendMode` on every node type; `passThrough` on a leaf (not allowed by the schema) is treated as `normal`.
- **CanvasKit filters used:** `MakeDropShadowOnly`, `MakeBlend` (`SrcOver` merges the drop shadows, `SrcATop` puts the inner shadows on the content), `MakeBlur`, `MakeOffset` and `MakeColorFilter`. There is no `MakeMerge`; `MakeBlend` does the merging.
- **Golden comparison** takes the `CanvasKit` instance: `compareGolden(ck, name, pixels, opts)`. `golden.ts` also has `goldenFiles`, `deleteGolden` and `fileBytes` helpers for the stale-file and budget tests, and update mode removes stale files. The 56 goldens total about 240 KB.
- **Perf:** `draw-scene.bench.ts` shows the same CPU walk time before and after (fit to screen about 3.1-3.5 ms and zoomed in about 0.03-0.05 ms on the slice 3a dev machine, both runs; the 2 ms fit-to-screen budget of ADR 0005 was already exceeded on that machine before this slice, so it needs a re-measure on reference hardware).
- **Limits for untrusted documents (Security review):** per node only the first **4** visible drop shadows and the first **4** inner shadows are drawn (`MAX_SHADOWS_PER_KIND`); sigmas are clamped to `[0, 32]` (`MAX_SIGMA`, so up to 96 px of reach; a blur's cost grows with the square of its reach, and 100 made the worst-case node take seconds), shadow offsets to +-100000 (`MAX_OFFSET`), the combined object-blur sigma is clamped after the square root, and non-finite values become 0. Without the cap, tens of shadows trapped the wasm and left CanvasKit unusable. The inner shadows each read the layer itself instead of the result below them (the result is identical, because `SrcATop` keeps the alpha), so their cost is linear in their number. When a layer has drop shadows and also inner shadows or an object blur, `CanvasKitBackend.saveLayer` opens two nested layers (`restore` pops both): the inner one applies the inner shadows and blur, the outer one the drop shadows (reading the finished image, `null` input), opacity and blend mode. Without the split Skia evaluated the inner chain again for every drop shadow. `DrawBackend` and `LayerSpec` are unchanged, and the goldens are identical. The worst-case node (4 inner, 4 drop, an object blur, all at max blur) renders in about 0.3 s on a 100 px surface. Schema-level bounds are tracked in #82.
- **Repeat grids:** the visible area used to choose cells is grown by the template's effect outset, with the sides flipped (a shadow cast to the right comes from a cell on the left), so a cell just off screen still draws a shadow that reaches the screen.
