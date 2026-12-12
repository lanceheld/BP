# ADR 0005: CanvasKit surface and render loop (renderer slice 2)

- **Status:** Proposed
- **Date:** 2026-12-12
- **Issue:** #7 (slice 2)
- **Deciders:** System Architect persona; final approval by Lance on merge

## Context

[ADR 0004](0004-render-geometry-hit-testing.md) added viewport math, geometry and hit testing as pure TypeScript. Slice 2 puts pixels on screen: a CanvasKit WebGL2 surface in the web and desktop canvas, an on-demand render loop, and drawing for the shapes, paints, groups and artboards the editor needs first. [ARCHITECTURE.md](../ARCHITECTURE.md#render-loop) fixes the scheduling, the surface and the frame steps; [ADR 0001](0001-tech-stack.md) picked CanvasKit. Slice 2 redraws the full frame. Dirty rectangles, cached `SkPicture`s, effects, blend modes other than normal, images, text nodes, overlays and Node golden images are slice 3. The look follows what XD users see (#2); no XD code, assets or fonts are used.

## Decision

### 1. Dependency and how the WASM is served

- **`canvaskit-wasm` `0.42.0`**, exact pin, `dependencies` of `@bp/render` only. Released 2026-08-18 (about four months old, the latest). License **BSD-3-Clause** (Skia); add it to the third-party notices when #2's notice list exists.
- **Build: `canvaskit-wasm/full`** (`bin/full/canvaskit.js` + `bin/full/canvaskit.wasm`). Both the default and the full build include the Paragraph API, PathOps and `MakeSWCanvasSurface`. Only the full build has Skottie, which `lottie` nodes (ADR 0002) need later, and an embedded Noto Mono `Typeface.GetDefault()` (a test fallback only, never UI text). Choosing it now avoids a second asset migration. Sizes measured from the 0.42.0 tarball: full `.wasm` 8.24 MB raw / **3.29 MB gzip**, default 7.32 MB / 2.94 MB; `canvaskit.js` 124 kB. So full costs +0.35 MB gzip. The web bundle and the desktop installer each grow by about 3.3 MB compressed.
- **Breaking change since 0.41:** `Path` is immutable. Build paths with `new ck.PathBuilder()` and `detach()`/`snapshot()`, never mutate a `Path`.
- **Served from our own origin, never a CDN** (local-only app, CSP). `packages/render/src/canvaskit/load.ts` does `import wasmUrl from 'canvaskit-wasm/bin/full/canvaskit.wasm?url'` and `CanvasKitInit({ locateFile: () => wasmUrl })`. Vite emits the hashed file into `dist/assets/` for both apps. `packages/render/tsconfig.json` adds `"types": ["vite/client"]` for the `?url` import. `canvaskit.js` is CommonJS/UMD: Vite pre-bundles it in dev and the CommonJS plugin handles the build; if interop breaks, add it to `optimizeDeps.include` in both app configs.

### 2. Loading

- `loadCanvasKit(): Promise<CanvasKit>` in `load.ts`, memoized. A rejected load clears the memo, so a retry can try again. It's called once by the UI and never at module load, so importing `@bp/render` stays free of side effects and works in jsdom.
- `packages/ui/src/canvas/CanvasView.tsx` replaces the bare canvas in `App.tsx`. It renders `<canvas data-testid="canvas">` at once, so the chrome paints right away, and calls `load` in an effect. State is `loading | ready | error`. On `error` it shows a short message over the canvas (`data-testid="canvas-error"`; text reviewed by the Writer) and logs the cause with `console.error`. The prop `load?: () => Promise<CanvasKit>` defaults to `loadCanvasKit`, so `App.test.tsx` injects a never-resolving or failing loader and jsdom never fetches WASM.

### 3. Package structure and the draw backend

`packages/render` depends only on `@bp/model` and `canvaskit-wasm`. New files, all under `packages/render/src/`:

| File                          | Contents                                                                                                                        |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `draw/backend.ts`             | `DrawBackend`, `ShapeSpec`, `PaintSpec`: the only surface draw code talks to. No CanvasKit types.                               |
| `draw/draw-scene.ts`          | `drawScene(backend, doc, pageId, frame)`: the scene walk (pure, no WASM).                                                       |
| `draw/paint.ts`               | Model `Paint`/`Stroke` → `PaintSpec`; `parseColor('#rrggbbaa')` → `[r, g, b, a]` in 0..1.                                       |
| `draw/theme.ts`               | Canvas tokens (§4).                                                                                                             |
| `draw/recording-backend.ts`   | `RecordingBackend`: records calls as plain objects for Vitest. Exported from `test-helpers.ts`, not `index.ts`.                 |
| `canvaskit/ck-backend.ts`     | `CanvasKitBackend implements DrawBackend` over a `Canvas`.                                                                      |
| `canvaskit/surface.ts`        | Surface creation (WebGL2, else software), resize, context loss.                                                                 |
| `renderer.ts`, `scheduler.ts` | `Renderer` (owns surface, state, frame loop) and `FrameScheduler` (dirty flag + `requestAnimationFrame`, injectable for tests). |

```ts
type ShapeSpec =
  | { kind: 'rect'; width: number; height: number; radii: readonly [number, number, number, number] } // SkRRect clamps, as in ADR 0004
  | { kind: 'oval'; width: number; height: number }
  | { kind: 'path'; key: object; commands: readonly PathCommand[]; fillRule: 'nonzero' | 'evenodd' }; // key = node, for the Path cache (superseded: see Implementation notes, "Path cache")
type ShaderSpec =
  | { type: 'solid'; color: RGBA }
  | { type: 'linear'; start: Point; end: Point; stops: readonly { offset: number; color: RGBA }[] } // local px
  | { type: 'radial'; center: Point; radius: Point; stops: readonly { offset: number; color: RGBA }[] }; // elliptical
interface PaintSpec {
  style: 'fill' | 'stroke';
  shader: ShaderSpec;
  opacity: number;
  stroke?: {
    width: number;
    cap: 'butt' | 'round' | 'square';
    join: 'miter' | 'round' | 'bevel';
    miterLimit: number;
    dash: readonly number[];
    dashOffset: number;
  };
}
interface DrawBackend {
  save(): void;
  restore(): void;
  concat(m: Matrix): void;
  clear(color: RGBA): void;
  clipRect(r: Rect): void;
  clipShape(s: ShapeSpec, op: 'intersect' | 'difference'): void;
  saveLayer(opacity: number, bounds: Rect | null): void;
  drawShape(s: ShapeSpec, p: PaintSpec): void;
}
interface FrameInfo {
  viewport: Viewport;
  dpr: number;
  cssWidth: number;
  cssHeight: number;
}

class Renderer {
  static create(ck: CanvasKit, canvas: HTMLCanvasElement, opts?: { backend?: 'auto' | 'webgl' | 'software' }): Renderer;
  readonly backendKind: 'webgl' | 'software';
  setDocument(doc: BpDocument, pageId: Id): void;
  setViewport(v: Viewport): void;
  resize(cssWidth: number, cssHeight: number, dpr: number): void;
  invalidate(): void;
  whenIdle(): Promise<void>;
  dispose(): void;
}
```

**Scheduling.** Every setter calls `invalidate()`, which sets the dirty flag and requests one animation frame if none is pending. The frame clears the flag before drawing, so an invalidation during the draw schedules exactly one more. `whenIdle()` resolves after a frame finishes with no frame pending. Setting the same document object or an equal viewport does not invalidate. No loop runs while idle.

**Frame.** `clear(PASTEBOARD_COLOR)`, `concat(deviceMatrix(viewport, dpr))`, walk, `flush()`. CanvasKit objects made during a frame (`Paint`, `Shader`, `PathEffect`) go on a per-frame dispose list and are `delete()`d after `flush()`. Built `Path`s are cached in a `Map<NodeId, { node, path }>`, rebuilt when the node object changes (Immer identity, as in ADR 0004), and swept in `setDocument` for ids no longer in `doc.nodes`. `dispose()` deletes everything. A leak test counts live objects.

**Walk** (`page.children`, then each `children` array, **bottom first**, matching ADR 0004's top-down hit order in reverse). The world matrix is carried down the walk; nothing calls `worldTransform`.

- **Cull:** the visible rect is the canvas corners mapped by `screenToDocument`. Leaves are skipped when `transformRect(world, leafBox)` misses it, where `leafBox` is the cached outline box (stroke included) from ADR 0004. Artboards, `repeatGrid` cells and `scrollGroup`s are culled by their own rects. Other containers aren't culled (same reason as ADR 0004 §4).
- **Shapes:** `rectangle` → `rect` with `cornerRadius`; `ellipse` → `oval`; `path` → `parsePathData(d)`; `polygon` → the vertex function `localOutline` already uses, as a closed path (corner radii ignored, as in hit testing, until slice 3); `line` → an open two-point path, never filled.
- **Paints:** `fills` then `strokes`, each in array order (index 0 painted first). Only `visible` paints with `opacity > 0`. Gradient points (0..1 of the box) are scaled to the node's local box: `(0, 0, width, height)` for box shapes, the path's control-point bounds for `path`. `radial` uses a unit circle shader with local matrix `translate(center) · scale(radius.x·w, radius.y·h)`. `angular` and `image` paints are skipped in slice 2.
- **Stroke alignment** (decided in `draw-scene.ts`, so it's unit-tested): `center` strokes at `w`; `inside` is `save`, `clipShape(s, 'intersect')`, stroke at `2w`, `restore`; `outside` is the same with `'difference'`. Open contours and `line` always stroke centered (ADR 0004), so a `path` with both kinds is drawn as two shapes. `dash` is applied (`PathEffect.MakeDash`) though hit testing ignores it.
- **Opacity:** a leaf with `opacity < 1` and one paint folds it into the paint; with more than one paint it uses `saveLayer(opacity, box)`. A container with `opacity < 1` uses `saveLayer`. `blendMode` is drawn as normal (slice 3).
- **Flags and containers, matching ADR 0004 §4 where drawn:** hidden → subtree skipped; locked → drawn. `group`, `symbolMaster`, `symbolInstance` (materialized) → children. **Mask** (`maskId`): the mask child is never painted, its `visible` is ignored, and the other children are clipped by `clipShape(mask, 'intersect')` under the mask's transform. That covers a leaf mask; a container mask is clipped to the mask's geometry bounds until slice 3 adds the PathOps union (a documented mismatch). **`artboard`:** `fills` over `(0, 0, w, h)`, then children, inside `clipRect` when `clipContent`; artboard strokes aren't drawn (XD artboards have no border). **`scrollGroup`:** clipped to `viewport`. **`repeatGrid`:** clipped to `(0, 0, w, h)`; the template is drawn per visible cell, row-major, translated by `repeatGridLayout` pitch. **Not drawn in slice 2:** `booleanGroup` (PathOps), `text`, `image`, `video`, `lottie`. They still hit-test.

### 4. Pasteboard and artboard titles

- `draw/theme.ts`: `PASTEBOARD_COLOR = '#e5e5e5ff'` (XD's light gray pasteboard, matched by eye). UI/UX may tune the value, and a dark theme swaps the token, not the draw code. Artboard background is the artboard's own `fills`.
- **Artboard titles move to slice 3.** The repo has no font files, and the only built-in typeface is Noto Mono, which doesn't look like XD's small gray sans title. Slice 3 bundles an open-licensed sans font (OFL, chosen with UI/UX) for canvas chrome, and draws titles in the **screen-space overlay pass** (ARCHITECTURE.md step 4): small gray text just above the artboard's top-left corner at constant screen size, which overlay space gives for free. Title hits are overlay hits there too (ADR 0004).

### 5. Surface, DPR, resize and context loss (`canvaskit/surface.ts`)

- **Backend choice** (superseded: the shipped code doesn't call `MakeWebGLCanvasSurface`; see Implementation notes, "Surface creation", and the WebKit notes): `'auto'` tries `ck.MakeWebGLCanvasSurface(canvas)` (WebGL2) and falls back to `ck.MakeSWCanvasSurface(canvas)` when it returns null. A canvas whose `getContext('webgl2')` returned null can still get a `2d` context. `backendKind` reports the result and the fallback logs one `console.warn`. **Verified here:** Playwright with headless Chrome 158 on Linux gets WebGL2 (ANGLE on llvmpipe), and CanvasKit 0.42.0 full drew and read back the right pixels at DPR 1 and 2 (`reportBackendTypeIsGPU() === true`). Firefox and WebKit couldn't be downloaded in this sandbox, so the software fallback is the safety net for them.
- **DPR:** `CanvasView` watches the element with a `ResizeObserver`, using `devicePixelContentBoxSize` when available (Chromium, Firefox) and `round(cssSize × devicePixelRatio)` otherwise. It also uses `matchMedia('(resolution: …dppx)')` to catch DPR changes when a window moves between monitors. `canvas.width/height` = device pixels, so the CSS size is unchanged. `resize` recreates the surface (a CanvasKit surface has a fixed size) and invalidates. The draw matrix is `deviceMatrix(viewport, dpr)` from ADR 0004.
- **Context loss:** listen for `webglcontextlost` on the canvas and call `preventDefault()` so the browser may restore it. While lost, frames are skipped. On `webglcontextrestored`, delete the old surface and GPU objects, make a new GrContext and surface, keep the CPU-side `Path` cache, and invalidate; the scene graph is the source of truth. If no restore arrives within 2 s, `CanvasView` remounts the canvas with a new React `key` and starts again.

### 6. Tauri CSP

`apps/desktop/src-tauri/tauri.conf.json`: `script-src 'self'` becomes **`script-src 'self' 'wasm-unsafe-eval'`**, which WASM compilation needs. Nothing else changes: the `.wasm` comes from `'self'` through `connect-src`. **This needs Security review**, and the PR touches no `.github/` or protected files. Risk: an old WebKitGTK that predates `'wasm-unsafe-eval'` would block WASM. Falling back to `'unsafe-eval'` is not allowed without a Security decision. The web build sets no CSP today.

### 7. E2E (`e2e/render.spec.ts`)

- **Test hook, not shipped:** `packages/ui/src/canvas/test-hooks.ts` sets `window.__bpTest = { loadDocument(json: string): void; setViewport(v): void; whenIdle(): Promise<void>; backendKind(): string; loseContext(): void }`. Nothing like it exists yet. It's installed only behind `if (import.meta.env.MODE === 'e2e')` with a dynamic import, so production builds drop it. Playwright's web server builds the web app with `vite build --mode e2e`; the desktop entry keeps the normal mode. `loadDocument` goes through `deserialize` (validate + migrate), so the fixture can't drift from the schema. In e2e mode only, `?bpRenderer=software` forces the fallback so it gets tested on every browser.
- **Fixture:** `e2e/fixtures/render-basic.bp` (canonical JSON) with one artboard holding: a solid rect, a rounded rect, inside/center/outside stroked rects, an ellipse, a rotated rect, a linear-gradient rect, a 50% opacity group, a hidden rect, a leaf-masked group, a 3×2 repeat grid, a child overflowing a `clipContent` artboard, and a loose pasteboard shape.
- **Gate = pixel sampling,** run on every browser in `test.describe` blocks with `test.use({ deviceScaleFactor: 1 })` and `2`: `whenIdle()`, then `canvas.screenshot()`. The PNG is decoded in the page (`createImageBitmap` → `OffscreenCanvas` `getImageData`, no new dependency), and colors are checked at known document points mapped through the viewport × DPR, with each channel within ±3. Points sit at least 2 CSS px from any edge: shape interiors, each stroke band and just outside it, an ellipse's bounding-box corner (which must show the artboard), the hidden rect's area, outside the mask, a grid gap, the clipped overflow (pasteboard color) and the blended opacity color. The same checks run with `?bpRenderer=software`, and once after `loseContext()` and restore (WebGL only). The test records `backendKind` as an annotation and asserts `webgl` only on chromium.
- **Screenshot (secondary)** (not built; see Implementation notes, "E2E"): one `toHaveScreenshot` per DPR on **chromium only**, `maxDiffPixelRatio: 0.01`. Baselines are generated on Linux in the `mcr.microsoft.com/playwright:v1.63.0-noble` image (CI is ubuntu-latest), never on a laptop. If it flakes, it's skipped, and the sampling gate stays.
- The existing smoke test (no console errors) must keep passing for both entries, so a successful load logs no errors.

## Implementation notes (deviations from the design above)

Found while building slice 2; the code is the source of truth where it differs from the text above.

- **Surface creation** doesn't call `MakeWebGLCanvasSurface`. CanvasKit's helper throws when the context can't be made and, when the GPU surface fails, swaps the canvas element for a clone, which breaks React's ref. `surface.ts` calls `GetWebGLContext(canvas, { majorVersion: 2 })` (returns 0 without WebGL2), `MakeWebGLContext` and `MakeOnScreenGLSurface`, and uses `MakeSWCanvasSurface` otherwise. A canvas that got a WebGL context but no surface can't take a `2d` context; that case surfaces as the `canvas-error` state.
- **Path cache** is a `Map<object, Path>` keyed by the cached shape object of a node (`ShapeSpec.key`), not by node id: a path node with open and closed contours has up to three shapes. After a frame, entries unused in that frame are dropped once the cache holds more than 512 entries, so replaced nodes don't leak. `dispose()` deletes all.
- **`Renderer`:** `create` takes `onContextLost`/`onContextRestored` (so `CanvasView` can run the 2 s remount timer), and `resize(css w, css h, dpr, device?)` takes the exact device size when the browser reports one. `resize` draws synchronously, because `ResizeObserver` runs after `requestAnimationFrame` in a frame and the cleared canvas would otherwise show for one frame. `CanvasView` ignores a `devicePixelContentBoxSize` more than 1 px off `css × dpr`: Chromium under device emulation (Playwright's `deviceScaleFactor`) reports the CSS size there.
- **Culling:** a clipping artboard is culled by its rect; an artboard with `clipContent: false` isn't (its children can overflow it), only its children are. Per-node draw plans (paints, alignment, layer decision) are cached per node object, which kept the CPU frame near budget.
- **Masks:** the clip is made under the mask's transform and undone with `concat(inverse)`, so a mask with a singular transform draws nothing for its group. Repeat grid cell overrides aren't applied until slice 3.
- **Test hooks:** `loseContext()` returns a promise that resolves after the context was restored (the hook restores it after 50 ms). The hooks are installed once CanvasKit has loaded, so specs wait for `backendKind()` to be non-empty.
- **E2E:** the fixture's sample points live in `e2e/fixtures/render-basic.samples.json` and are checked in two places: Playwright in a browser, and `packages/render/src/canvaskit/fixture.test.ts` on a CPU surface. **No `toHaveScreenshot` was added**: a Linux baseline can't be generated in the pinned Playwright image from the authoring sandbox, and the sampling gate already covers the shapes. Firefox and WebKit couldn't be run locally.
- **WebKit WebGL (found in CI, headless WebKit on Linux):** four things were needed. (1) `createSurface` probes a new WebGL surface by drawing a rounded rect, an oval and a gradient under a fractional scale and reading them back; a surface that fails is treated as unavailable and `auto` falls back to software (it passes on CI today, so WebGL is used there). (2) `resizeSurface` makes a new GPU context object along with the new surface, and every context's CanvasKit handle is freed with `ck.deleteContext` (on dispose, a failed probe and each resize) so Emscripten's context table doesn't grow. (3) Skia's cached GL state is reset before every WebGL frame (`_resetContext`, which CanvasKit's own helpers use; the version is pinned). (4) After a change, one trailing "settle" frame is drawn once changes stop: without it the screenshot showed the frame before the last one (the surface already held the right pixels, shown by an in-frame readback), and drawing in a task instead of inside the rAF callback did not help (that hop was tried and removed: it adds a vsync of latency to every frame). (4) is empirical and unexplained; if WKWebView on macOS doesn't need it, it costs one extra draw when interaction stops. E2E failure messages include the page errors, per-frame pixels and a second screenshot to diagnose this kind of problem.
- **Measured CPU cost** (`draw-scene.bench.ts`, no-op backend, 5k leaves): 2.2 ms at fit-to-screen (budget 2 ms, close) and 0.03 ms zoomed in (budget 0.5 ms).

## Test approach (#62, Vitest)

- **Scene walk with `RecordingBackend`:** z-order; hidden skipped and locked drawn; the mask child is not drawn and the clip is applied; `clipContent` on/off; each stroke alignment produces the right clip op and the `2w` width; open contours are centered; gradient points are scaled to the box; leaf vs container opacity (`saveLayer` only when needed); culling drops off-screen leaves and the cells of a large grid; skipped node and paint types emit nothing.
- **`paint.ts`:** `parseColor` round-trips with fast-check; stop mapping.
- **`FrameScheduler` with a fake `requestFrame`:** N invalidations make one frame; an invalidation during a draw makes exactly one more; no frame when idle; `whenIdle` resolves.
- **`CanvasKitBackend` against real CanvasKit in Node** (CPU `ck.MakeSurface`, loaded from `canvaskit-wasm/full` via `createRequire`, which works with 0.42.0): a handful of `readPixels` checks (inside stroke band, rounded corner, radial center) and the leak count. This is the base for slice 3's golden images.
- **UI:** `CanvasView` shows the loading, ready and error states with an injected loader.
- **Coverage:** ≥75% lines for `packages/render` (#62). `surface.ts` paths that need a browser are covered by E2E and are the only acceptable gap.

## Consequences and risks

- **Performance (#55):** full redraws are fine for slice 2. `draw/draw-scene.bench.ts` runs the walk and cull with a no-op backend on the ADR 0004 5k-leaf document. Budget: under 2 ms per frame on the CPU side at fit-to-screen, and under 0.5 ms when zoomed so that 1% is visible. GPU frame time and 60 fps pan/zoom are measured in #98. Dirty rectangles and `SkPicture` caching wait for those numbers.
- **WASM memory:** every CanvasKit object must be `delete()`d. The dispose list, the `Path` cache sweep and the leak test guard this.
- **Startup:** a 3.3 MB download plus compile time before the first canvas frame. It's part of the #55 startup budget; a service worker cache for the web build is later work.
- **Headless WebGL** in Firefox and WebKit on CI is unverified. The software fallback keeps the app and the gate working, and the annotation shows which backend ran.
- **Known mismatches with hit testing,** each to be removed in slice 3: container masks (bounds clip vs union), `booleanGroup` hit but not drawn, polygon corner radii (ignored by both), dashes (drawn, hit as solid).
- No schema or file-format change. One new production dependency, `canvaskit-wasm`, under BSD-3-Clause; `pnpm run audit` must stay clean.
