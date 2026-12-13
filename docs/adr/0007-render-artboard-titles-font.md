# ADR 0007: Artboard titles, the bundled font and the overlay pass (renderer slice 3b)

- **Status:** Proposed
- **Date:** 2026-12-13
- **Issue:** #7 (slice 3b)
- **Deciders:** System Architect persona; final approval by Lance on merge

## Context

#7 asks for artboard titles "drawn as in XD": a small gray label just above each artboard's top-left corner, the same size on screen at every zoom. [ADR 0005 §4](0005-render-surface-loop.md) moved them to slice 3 because the repo has no font, and placed them in the **screen-space overlay pass** (ARCHITECTURE.md, render loop step 4). Slice 3b adds the font, the overlay pass and the titles. The overlay layer for selection chrome, handles, guides and hover (slice 3c) builds on the seam defined here, and nothing else from 3c is in this ADR. #2 names **Source Sans 3** (OFL-1.1) as the UI font; no XD font or asset is used. Sizes, colors, offsets and the title hit region come from the UI/UX spec for slice 3b. This ADR refers to the visual values only as theme tokens; where an earlier draft of this ADR disagreed with that spec (the hit region, the hide rule), the spec wins and the text below follows it.

## Decision

### 1. The font file

- **One file: Source Sans 3 Regular, `SourceSans3-Regular.ttf.woff2`, upstream Adobe build 3.052** (npm `source-sans@3.52.0`, 2025-10-28, the package whose `repository` is `adobe-fonts/source-sans#release`; tarball `sha512-xsm7qlMI/JwxwNdp6pvpR6l+aZjn90fzOzoeUz/qoohIYbKbDwQNRIz5/ItYs7/hvqLirQNUoDFGXSVA3TU9tw==`). File **SHA-256 `53492fb3a0def77354f166a55d09b63a10855e91c206c7620a81cf56e97f8ec3`**, 109,632 bytes. It's the TrueType-flavored WOFF2 and covers Latin, Latin Extended, Greek, Cyrillic and Vietnamese in one typeface.
- **Vendored, not a dependency.** It's committed as `packages/render/assets/fonts/SourceSans3-Regular.ttf.woff2`, next to `OFL.txt` (the package's `LICENSE.md`, verbatim) and `README.md` (upstream version, npm tarball URL and integrity, file SHA-256, how to update). A unit test checks the file's SHA-256, so a changed font can't land unnoticed. **Why not npm:** `source-sans` is 20 MB unpacked for one 110 KB file and has a single maintainer with no provenance attestation. `@fontsource/source-sans-3` 5.3.2 has SLSA provenance but only ships per-script subsets, so seven typefaces would need a fallback chain (see §3). A pinned binary also can't change under the goldens through a lockfile bump. The GitHub release download is blocked in the authoring sandbox (403), so the npm tarball is the documented source. Security reviews the file once, by hash.
- **One weight (400).** If UI/UX wants a selected-title weight, Semibold (`SourceSans3-Semibold.ttf.woff2`, SHA-256 `47b9b661…f4`, 108,900 bytes) is added the same way in 3c. No italics.
- **No subsetting.** OFL-1.1 with the Reserved Font Name "Source" means a modified font (a subset counts) can't be called Source Sans. Subsetting would also need a Python toolchain (fonttools) and would drop Cyrillic, Greek and Vietnamese. 110 KB is about 3% of the CanvasKit `.wasm` (3.3 MB gzip); it's part of the #55 startup budget and gets revisited only if that budget is missed.
- **Notices:** OFL requires the license to travel with the font. `OFL.txt` sits in the repo next to the font, and the font is added to the third-party notices list (#2) next to `canvaskit-wasm`. Vite emits the hashed file without the license text, so the notices list is what covers the shipped app.

### 2. Loading

- **Browser and Tauri:** `loadChromeFont(): Promise<ArrayBuffer>` in `canvaskit/load.ts`, memoized like `loadCanvasKit` (a rejection clears the memo). It uses `import('…/assets/fonts/SourceSans3-Regular.ttf.woff2?url')` (a dynamic import, so importing `@bp/render` stays side-effect free) and then `fetch(url).arrayBuffer()`. The file is a hashed asset of our own bundle, never a CDN. At 110 KB it's well over Vite's 4 KB inline limit, so it's never a `data:` URL.
- **Tauri CSP: no change.** `fetch` from the app origin is covered by `connect-src 'self'`, the same rule that already serves the `.wasm`. `font-src` doesn't apply because no CSS `@font-face` is involved. The web build sets no CSP.
- **Node (goldens, CanvasKit unit tests):** `loadNodeChromeFont(): ArrayBuffer` in `canvaskit/node-canvaskit.ts`, a `readFileSync` of the same file via `new URL(…, import.meta.url)`.
- **Parsing:** `ck.Typeface.MakeTypefaceFromData(bytes)`. **Verified** with CanvasKit 0.42.0 full in Node: the WOFF2 parses, and Cyrillic, Greek, Polish and Vietnamese map to real glyphs, while CJK, Arabic and emoji map to glyph 0 (`.notdef`, drawn as a box). The chrome font is a render asset like the `.wasm`, so it doesn't go through `platform.fonts`. That interface is for user and system fonts in text nodes.
- **Order:** `CanvasView` starts `loadChromeFont()` together with `loadCanvasKit()` and never waits for it before the first frame. Until it arrives (or if it fails), **titles are skipped** and everything else draws. Then `renderer.setChromeFont(bytes)` makes the typeface and calls `invalidate()`. A failure logs one `console.warn` (not `console.error`, so the E2E smoke test keeps passing). It isn't fatal, and there's no retry.

### 3. Drawing text: `Font` + `TextBlob`, not Paragraph

Both CanvasKit 0.42 builds include Paragraph. Titles use the lower-level `Font` API anyway, because:

- **Cost.** Measured in Node: building and laying out a Paragraph takes 0.11 ms per title, while glyph IDs + advances + `TextBlob` take 0.02 ms. Truncation runs again whenever zoom changes the available width. With advances cached, the Font path re-truncates with plain arithmetic.
- **Testability.** Truncation becomes pure TypeScript over an advance array (§4), so it's unit-tested without WASM, and the hit box is the same numbers the draw uses.
- **What Paragraph would add** is shaping (kerning, ligatures), bidi and per-character font fallback. With one bundled typeface, fallback has nothing to fall back to, and kerning at title size is invisible. Missing bidi is the one real loss (§7). Text **nodes** still use Paragraph, as ARCHITECTURE.md says. This Font path is for canvas chrome only, and 3c reuses it for size and distance labels.

**`ChromeFont`** (`canvaskit/chrome-font.ts`) owns the `Typeface` and one `Font` at `ARTBOARD_TITLE_FONT_SIZE` CSS px, with `setEdging(AntiAlias)` (grayscale; LCD AA can't work on an overlay), `setSubpixel(true)` and `setHinting(Slight)`. Advances stay linear in size, which a unit test checks (advances at 2× size = 2× advances within 0.01 px). It implements the pure interface below and caches glyph IDs and advances per string (JS memory, cleared past 2,048 strings). `CanvasKitBackend` caches `TextBlob`s keyed by the **final, already-truncated string**, so truncation's character granularity is the width bucket and no separate bucketing is needed. Blobs are built with `TextBlob.MakeFromGlyphs` from the same glyph IDs that were measured, so the drawn width equals the measured width. The blob cache uses the path cache's sweep rule with its own limit (entries unused in a frame are deleted once the cache holds more than 256), `setChromeFont` on the backend deletes blobs made with the previous font, and `dispose()` deletes the font, typeface and blobs. The typeface is CPU-side, so it survives WebGL context loss.

**Constant screen size.** The overlay pass resets to **CSS-px space**: `save`, `concat(scale(dpr))` with no viewport, draw, `restore`. Positions come from `documentToScreen`. Skia rasterizes glyphs at device size under the `dpr` scale, so text is sharp at DPR 2. The baseline is snapped to whole device pixels (`round(y·dpr)/dpr`).

### 4. Title layout (pure, `draw/overlay.ts`)

```ts
/** Glyph metrics in CSS px at the title size. No CanvasKit types (ADR 0005 §3). */
export interface OverlayFont {
  /** One advance per code point of `text` (missing glyphs measure as .notdef). */
  advances(text: string): ArrayLike<number>;
}
export type TitleState = 'default' | 'hover' | 'selected';
export interface ArtboardTitle {
  readonly id: NodeId;
  readonly text: string; // sanitized, possibly ending in "…"
  readonly x: number; // CSS px, left edge, on the device pixel grid
  readonly baseline: number; // CSS px, on the device pixel grid
  readonly width: number; // CSS px, the drawn (truncated) advance width
  readonly box: Rect; // CSS px: the hit region (see "Hit region" below)
  readonly state: TitleState; // always 'default' until #9
}
export function sanitizeTitle(name: string): string;
export function truncateTitle(
  text: string,
  maxWidth: number,
  font: OverlayFont,
): { text: string; width: number } | null;
export function layoutArtboardTitles(
  doc: BpDocument,
  pageId: Id,
  frame: FrameInfo,
  font: OverlayFont,
  states?: ReadonlyMap<NodeId, TitleState>,
): readonly ArtboardTitle[];
```

- **Which artboards:** top-level `artboard` children of the page that are visible (locked ones still get a title), with a non-empty sanitized name. Artboards can't nest (ADR 0002).
- **Anchor:** the top-left corner of the artboard's transformed bounding box (`transform` applied to `(0, 0, w, h)`), mapped to screen and snapped to the device pixel grid (`round(v·dpr)/dpr`). Artboards are translate-only in practice; the bounding box covers anything else, and the text always stays upright. The text's left edge is `ARTBOARD_TITLE_OFFSET_X` (0, flush) from the anchor, and its alphabetic baseline sits `ARTBOARD_TITLE_GAP` CSS px above the artboard's top edge.
- **Width:** at most the artboard's screen width (`aabb.width × zoom`). If that's below `ARTBOARD_TITLE_MIN_WIDTH`, there's no title (UI/UX: an ellipsis-only stub is noise, so it's hidden). The rule is per artboard.
- **Truncation:** if the advances sum to at most `maxWidth`, the full text is used. Otherwise, keep the longest prefix of whole **grapheme clusters** whose width plus the width of `…` (U+2026) fits, trim trailing spaces, then add `…`. Clusters come from `Intl.Segmenter` (grapheme granularity); where it's missing, the fallback never cuts before a combining mark (`\p{M}`) or around a zero-width joiner, and never splits a surrogate pair. If not even one cluster plus `…` fits, return `null` (no bare `…`, per UI/UX).
- **Hit region (UI/UX spec):** `x − ARTBOARD_TITLE_HIT_PAD` to `x + width + ARTBOARD_TITLE_HIT_PAD`, and from `baseline − ARTBOARD_TITLE_FONT_SIZE − ARTBOARD_TITLE_HIT_PAD` down to the artboard's top edge, so there's no dead gap between the title and its artboard. It uses the truncated width, so it's never wider than the artboard plus the pad. The edge row itself (half-open interval) belongs to the artboard.
- **Culling:** titles whose widest possible hit region (the untruncated `maxWidth`) misses the canvas rect (CSS px) are dropped before measuring. An artboard whose top edge is just below the canvas top keeps its title while part of the strip is visible.

### 5. The overlay seam (for 3c)

```ts
// draw/overlay.ts
export interface OverlayInput {
  readonly doc: BpDocument | null;
  readonly pageId: Id;
  readonly frame: FrameInfo;
  readonly font: OverlayFont | null; // null: font not loaded, so titles are skipped
  readonly titleStates?: ReadonlyMap<NodeId, TitleState>; // hover/selected colors; nothing sets it until #9
  // 3c adds: selection, hover, guides, tool chrome. It's an object so call sites don't change.
}
export type OverlayHit = { readonly kind: 'artboardTitle'; readonly id: NodeId }; // 3c adds handle kinds
/** Draws in CSS-px space after the document. Returns the title layout used, for hit testing. */
export function drawOverlay(backend: DrawBackend, input: OverlayInput): readonly ArtboardTitle[];
export function hitTestOverlay(titles: readonly ArtboardTitle[], point: Point): OverlayHit | null;

// draw/backend.ts: one new method
export interface TextSpec {
  readonly text: string;
  readonly x: number;
  readonly baseline: number;
  readonly color: RGBA;
}
interface DrawBackend {
  /* …existing… */ drawText(t: TextSpec): void;
} // uses the backend's chrome font

// renderer.ts
setChromeFont(data: ArrayBuffer | null): void; // makes the typeface and invalidates; null drops it
hitTestOverlay(point: Point): OverlayHit | null; // CSS px, against the last drawn frame's layout
```

- **Frame order** in `Renderer.drawFrame`: `drawScene(…)`, then `drawOverlay(backend, …)`, then `flush()`. `drawScene` doesn't change. Inside `drawOverlay`, titles are the bottom sub-pass, and 3c's selection, hover, handles and guides draw after them in the same `save`/`concat(scale(dpr))` block. The overlay pass never draws in document space. Anything that has to scale with zoom belongs in `drawScene`.
- **Recording backend:** records `{ op: 'drawText'; text; x; baseline; color }`. Unit tests pass a fake `OverlayFont` (for example 6 px per code point, ascent 11, descent 4), so they need no WASM. The bench's no-op backend gets `drawText`.
- **`CanvasKitBackend.drawText`** with no chrome font set is a no-op. That case doesn't happen in practice because `drawOverlay` skips titles when `font` is null.

### 6. Title hit testing: the API now, the tool wiring in #9

`Renderer.hitTestOverlay(point)` ships in 3b. The title box is known only to the renderer (font metrics plus truncation), and computing hits from the **same `ArtboardTitle[]` the frame drew** means the clickable area can't drift from the pixels. It's a few lines on top of the layout, and ADR 0004 §4 already promised "title hits are overlay hits". The hit region is the one in §4 (2 px pad, down to the artboard's top edge but never into the artboard). Where titles overlap, the later artboard in z-order wins. Callers test overlay hits **before** `hitTest` (ARCHITECTURE.md). What a title click does (select the artboard, drag it, double-click to rename) is the selection tool's job (#9), and nothing calls this API until then. In 3c, `OverlayHit` grows a union of handle kinds, and handles are tested before titles.

### 7. Untrusted names (Security)

The font is trusted, bundled and hash-checked, and FreeType parses it inside the WASM sandbox. Artboard names come from untrusted `.bp` files and can be any string (schema-level bounds are #82). Before measuring, `sanitizeTitle`:

- caps the name at **256 code points** (if cut, the truncation adds `…`), so a megabyte-long name costs nothing per frame;
- replaces C0/C1 controls, tabs and line or paragraph separators (U+2028/2029) with a space, then collapses runs of spaces, so a title is always one line;
- removes bidi controls (U+200E/200F, U+202A–202E, U+2066–2069), so a name can't reorder neighboring text;
- replaces lone surrogates with U+FFFD, using a regex rather than `toWellFormed()` for older WebKitGTK.

Sanitizing is cached per name string. **Accepted for 3b:** characters with no glyph (CJK, Arabic, Hebrew, emoji) draw as `.notdef` boxes, and RTL names show in logical order. A follow-up issue covers fallback fonts for titles (UI/UX and PM decide between bundling more Noto subsets and system fonts through `platform.fonts`) and bidi. Both caches are bounded (§3), so loading many documents can't grow WASM memory without limit.

## Test approach (#62)

- **Unit, pure (`draw/overlay.test.ts`, fake font):** `truncateTitle` returns the full text when it fits (exactly at the boundary too), drops a long name to the longest prefix + `…` within `maxWidth`, trims trailing spaces, returns `null` when one cluster + `…` doesn't fit, and never splits a surrogate pair, a base + combining mark or a joined emoji (with and without `Intl.Segmenter`). A fast-check property: the result's width is always ≤ `maxWidth`, and its text minus `…` is a prefix of the input. `sanitizeTitle` covers the cap, controls, newlines, bidi controls and lone surrogates. `layoutArtboardTitles` covers constant size across zoom (same box height at 0.1 and 8), position following pan and zoom, width capped by the artboard's screen width, hidden artboards and empty names skipped, locked ones kept, nested non-artboards ignored, culling, and DPR not changing CSS-px layout. The hide threshold (just below and at `ARTBOARD_TITLE_MIN_WIDTH`) and the hover/selected colors are covered too. `hitTestOverlay` covers inside, the pads, outside, the artboard's top edge (not a title hit) and overlapping titles.
- **Recording backend:** the overlay comes after every document draw, inside one balanced `save`/`concat(scale(dpr))`/`restore`. With `font: null` there are no `drawText` calls, and drawScene's output is identical.
- **CanvasKit in Node:** the font hash test; the typeface parses; `ChromeFont.advances` is linear in size; the drawn blob's bounds width equals the measured width; the leak count returns to baseline after `dispose()`; `setChromeFont` invalidates.
- **Goldens** (Node, bundled font, same comparison as ADR 0006). `GoldenCase` gains `overlay?: boolean` (default `false`) and `dpr?: number` (default 1, surface = size × dpr). The 56 existing goldens don't change. Three of them have artboards at (16, 16), where a title would appear, which is why the default is off. New cases (about 160×64): `title-basic`, `title-truncated` (long name, narrow artboard), `title-zoom-out` (zoom 0.5: same text size, shorter truncation), `title-dpr2`, and `title-scripts` (Cyrillic + Vietnamese + one CJK `.notdef` box). ADR 0006's "no text" determinism rule becomes "text only with the bundled font". The budget stays ≤ 12 KB per file and ≤ 400 KB in total.
- **E2E (`e2e/render.spec.ts`):** the fixture's artboard ("Artboard" at document (100, 100); viewport zoom 1.25, pan (−50, −60)) gets its title at about CSS y 50–62, x 75 onward. All 35 existing sample points are at document y ≥ 110 (screen y ≥ 77), so **none is affected**. In e2e builds, the test hook's `whenIdle()` first waits for the font load to settle. New hooks: `overlayTitles()` returns the laid-out titles and boxes, `hitTestOverlay(x, y)` the hit artboard's id. A new check, at DPR 1 and 2 and with `?bpRenderer=software`: the title box contains at least N pixels darker than the pasteboard (anti-aliased text isn't sampled pixel by pixel), and a point 4 px to the left of the box is pasteboard. The smoke test stays free of console errors.
- **Perf (#55):** `draw-scene.bench.ts` adds `drawOverlay` with the fake font and a no-op backend, on the ADR 0004 5k-leaf document (50 artboards) and on a 500-artboard page. Budget: **≤ 0.2 ms CPU** at fit-to-screen with warm caches, and ≤ 1 ms on a zoom frame where every visible title re-truncates (advances cached, arithmetic only). Blob builds are about 0.02 ms each in Node and happen only when a truncated string changes.

## Consequences and risks

- About +110 KB to the web bundle and the installer, plus one fetch at startup that runs in parallel with the `.wasm` and never blocks the first frame.
- `DrawBackend` gains `drawText`. `Renderer` gains `setChromeFont` and `hitTestOverlay`. No schema or file-format change, no new npm dependency, no CSP change. The new binary file needs **Security review** (hash and license). The visual numbers need **UI/UX review**.
- Theme tokens added in `draw/theme.ts`, with values from the UI/UX spec (all matched by eye, no XD captures): `ARTBOARD_TITLE_FONT_SIZE` 12 CSS px, `ARTBOARD_TITLE_FONT_WEIGHT` 400, `ARTBOARD_TITLE_COLOR` `#6e6e6eff`, `ARTBOARD_TITLE_COLOR_HOVER` `#2c2c2cff`, `ARTBOARD_TITLE_COLOR_SELECTED` `#1473e6ff`, `ARTBOARD_TITLE_OFFSET_X` 0, `ARTBOARD_TITLE_GAP` 6, `ARTBOARD_TITLE_MIN_WIDTH` 24, `ARTBOARD_TITLE_HIT_PAD` 2. Hover and selected colors are exposed and drawn when `titleStates` says so, but nothing sets that until the selection tool (#9).
- No bidi and no glyph fallback in titles (§7). Both are visible but harmless, and a follow-up tracks them.
- Titles are skipped until the font loads. On a slow disk or webview, they can appear one frame after the content.
