import type { BpDocument, Id, Matrix, NodeId } from '@bp/model';
import { buildParentIndex, geometryBox, getNode, type ParentIndex } from '../geometry/bounds';
import type { TextMeasurer } from '../geometry/outline';
import { multiply, scale, type Rect } from '../matrix';
import { viewMatrix, type Point } from '../viewport';
import type { DrawBackend, FrameInfo, OverlayStroke, RGBA } from './backend';
import {
  DEFAULT_VIEW_OPTIONS,
  deviceWidth,
  layoutGrids,
  layoutGuides,
  type GridLayout,
  type GuideLayout,
  type ViewOptions,
} from './grids';
import { parseColor } from './paint';
import { drawWires, layoutWires, type WireLayout } from './wires';
import {
  ARTBOARD_TITLE_COLOR,
  ARTBOARD_TITLE_COLOR_HOVER,
  ARTBOARD_TITLE_COLOR_SELECTED,
  ARTBOARD_TITLE_FONT_SIZE,
  ARTBOARD_TITLE_GAP,
  ARTBOARD_TITLE_HIT_PAD,
  ARTBOARD_TITLE_MIN_WIDTH,
  ARTBOARD_TITLE_OFFSET_X,
  GUIDE_COLOR,
  GUIDE_STROKE_WIDTH,
  HANDLE_ALL_MIN_BOX,
  HANDLE_FILL,
  HANDLE_HIT_SIZE,
  HANDLE_MIN_BOX,
  HANDLE_SIZE,
  HANDLE_STROKE,
  HANDLE_STROKE_WIDTH,
  HOVER_COLOR,
  HOVER_STROKE_WIDTH,
  SELECTION_COLOR,
  SELECTION_ITEM_ALPHA,
  SELECTION_ITEM_STROKE_WIDTH,
  SELECTION_MIN_BOX,
  SELECTION_STROKE_WIDTH,
} from './theme';

// The screen-space overlay pass (ADR 0007): everything here is in CSS px and carries no CanvasKit types, so it is
// unit-tested with a fake font. Slice 3c adds selection chrome, resize handles and the hover outline on top of the titles;
// slice 3d adds layout grids, square grids and guides beneath them (`grids.ts`).

/** Glyph metrics in CSS px at the title size (ADR 0007 \u00A74). */
export interface OverlayFont {
  /** One advance per code point of `text` (a missing glyph measures as `.notdef`). */
  advances(text: string): ArrayLike<number>;
}

/** How a title is drawn: `selected` if the artboard is selected, else `hover` if it is the hovered node (`titleStatesFor`). */
export type TitleState = 'default' | 'hover' | 'selected';

export interface ArtboardTitle {
  readonly id: NodeId;
  /** Sanitized, possibly ending in "…". */
  readonly text: string;
  /** CSS px: the text's left edge, on the device pixel grid. */
  readonly x: number;
  /** CSS px: the alphabetic baseline, on the device pixel grid. */
  readonly baseline: number;
  /** CSS px: the drawn text's advance width. */
  readonly width: number;
  /** CSS px: the hit region, from the padded text box down to the artboard's top edge. */
  readonly box: Rect;
  readonly state: TitleState;
}

export interface OverlayInput {
  readonly doc: BpDocument | null;
  readonly pageId: Id;
  readonly frame: FrameInfo;
  /** `null` while the chrome font isn't loaded: titles are skipped. */
  readonly font: OverlayFont | null;
  /** `EditorState.selection.ids`, in selection order. Missing, hidden and off-page ids are skipped. */
  readonly selection?: readonly NodeId[];
  /** The node the pointer is over (set by the selection tool), or `null`. */
  readonly hoverId?: NodeId | null;
  /** The document's parent index; built on demand when absent and something is selected or hovered. */
  readonly parents?: ParentIndex;
  readonly measure?: TextMeasurer;
  /** Which grids and guides show (ADR 0009 §2). Default {@link DEFAULT_VIEW_OPTIONS}: all on. */
  readonly view?: ViewOptions;
}

export type HandleId = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';
/** Four corners in CSS px, in the node's local order: nw, ne, se, sw. */
export type Quad = readonly [Point, Point, Point, Point];

/** What a screen point hits in the overlay. */
export type OverlayHit =
  { readonly kind: 'handle'; readonly handle: HandleId } | { readonly kind: 'artboardTitle'; readonly id: NodeId };

/** An outline as drawn: a snapped stroke-center rect when axis-aligned, else the polygon's x,y pairs. */
export interface ChromeShape {
  readonly rect: Rect | null;
  readonly points: readonly number[];
}

export interface Handle {
  readonly id: HandleId;
  /** CSS px, unsnapped: on the box's corner or edge midpoint. */
  readonly center: Point;
  /** The drawn outer square, snapped to the device grid (upright; rotated boxes draw it turned by `cos`/`sin`). */
  readonly rect: Rect;
  /** The hit square (`HANDLE_HIT_SIZE`, centered on `center`, unsnapped), in the handle's own frame. */
  readonly hit: Rect;
  /** The handle's orientation (the box's top edge direction); `1, 0` when upright. */
  readonly cos: number;
  readonly sin: number;
}

export interface SelectionLayout {
  /** Drawn members, after skipping missing, hidden and off-page ids. */
  readonly ids: readonly NodeId[];
  /** Unsnapped CSS px: the node's oriented quad, or the union's axis-aligned box for several. */
  readonly box: Quad;
  readonly axisAligned: boolean;
  /** The box as drawn. */
  readonly outline: ChromeShape;
  /** Per-item outlines of a multi-selection; empty for one item. */
  readonly items: readonly { readonly id: NodeId; readonly shape: ChromeShape }[];
  /** Hit-test order: corners nw ne se sw, then n e s w (clockwise). Empty when hidden by size or by a locked member. */
  readonly handles: readonly Handle[];
  readonly locked: boolean;
}

export interface HoverLayout {
  readonly id: NodeId;
  readonly shape: ChromeShape;
}

export interface OverlayLayout {
  /** Layout grids, then square grids, in draw order (ADR 0009). */
  readonly grids: readonly GridLayout[];
  /** Artboard guides, then page guides, in draw order (ADR 0009). */
  readonly guides: readonly GuideLayout[];
  readonly titles: readonly ArtboardTitle[];
  readonly hover: HoverLayout | null;
  readonly selection: SelectionLayout | null;
  /** Prototype wires in page order (ADR 0010); empty unless `view.prototypeWires` is on. */
  readonly wires: readonly WireLayout[];
}

const ELLIPSIS = '\u2026';
/** Longer names are cut before measuring, so a huge name in an untrusted file costs nothing per frame. */
export const MAX_TITLE_CODE_POINTS = 256;
/** Code units looked at before cleaning; enough for 256 code points even when every one is a surrogate pair. */
const MAX_RAW_CODE_UNITS = 4 * MAX_TITLE_CODE_POINTS;
/** The string caches are cleared when they grow past this many entries. */
const CACHE_LIMIT = 2048;

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const BIDI_CONTROLS = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;
// oxlint-disable-next-line no-control-regex -- replacing control characters is the point
const CONTROLS = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g;
const SPACES = / {2,}/g;

const sanitized = new Map<string, string>();

function remember<V>(cache: Map<string, V>, key: string, value: V): V {
  if (cache.size >= CACHE_LIMIT) {
    cache.clear();
  }
  cache.set(key, value);
  return value;
}

/**
 * An artboard name as one safe line (ADR 0007 §7): at most 256 code points (a cut name ends in "…"), lone surrogates
 * as U+FFFD, no bidi controls, controls and line breaks as spaces, runs of spaces collapsed, trimmed.
 */
export function sanitizeTitle(name: string): string {
  const hit = sanitized.get(name);
  if (hit !== undefined) {
    return hit;
  }
  let cut = name.length > MAX_RAW_CODE_UNITS;
  let text = (cut ? name.slice(0, MAX_RAW_CODE_UNITS) : name)
    .replace(LONE_SURROGATE, '\uFFFD')
    .replace(BIDI_CONTROLS, '')
    .replace(CONTROLS, ' ')
    .replace(SPACES, ' ')
    .trim();
  const points = Array.from(text);
  if (points.length > MAX_TITLE_CODE_POINTS) {
    text = points.slice(0, MAX_TITLE_CODE_POINTS).join('').trimEnd();
    cut = true;
  }
  if (cut && text !== '') {
    text += ELLIPSIS;
  }
  return remember(sanitized, name, text);
}

/** For each grapheme cluster, its end as [code unit offset, code point index], flattened. */
type Clusters = Int32Array;

const clusterCache = new Map<string, Clusters>();
let segmenter: Intl.Segmenter | null | undefined;

const JOINER = '\u200D';
const MARK = /^\p{M}$/u;

/** Cluster ends where the title may be cut: grapheme boundaries (code points with no mark or joiner as a fallback). */
function clustersOf(text: string): Clusters {
  const hit = clusterCache.get(text);
  if (hit !== undefined) {
    return hit;
  }
  if (segmenter === undefined) {
    segmenter = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('en', { granularity: 'grapheme' }) : null;
  }
  const ends: number[] = [];
  let cu = 0;
  let cp = 0;
  if (segmenter !== null) {
    for (const { segment } of segmenter.segment(text)) {
      cu += segment.length;
      for (let i = 0; i < segment.length; i += 1) {
        const unit = segment.charCodeAt(i);
        const prev = i === 0 ? 0 : segment.charCodeAt(i - 1);
        // A low surrogate after a high one continues the code point the high one started.
        if (!(unit >= 0xdc00 && unit <= 0xdfff && prev >= 0xd800 && prev <= 0xdbff)) {
          cp += 1;
        }
      }
      ends.push(cu, cp);
    }
  } else {
    let prev = '';
    for (const ch of text) {
      if (cp > 0 && !MARK.test(ch) && ch !== JOINER && prev !== JOINER) {
        ends.push(cu, cp);
      }
      cu += ch.length;
      cp += 1;
      prev = ch;
    }
    if (cp > 0) {
      ends.push(cu, cp);
    }
  }
  return remember(clusterCache, text, Int32Array.from(ends));
}

/** Test seam: forget the segmenter so a test can run the fallback. */
export function resetTitleCaches(useSegmenter = true): void {
  sanitized.clear();
  clusterCache.clear();
  segmenter = useSegmenter ? undefined : null;
}

/**
 * Fits `text` into `maxWidth` CSS px: the full text if it fits, else the longest prefix of whole grapheme clusters,
 * trailing spaces trimmed, plus "…". `null` when not even one cluster and the ellipsis fit (UI/UX: no bare "…").
 */
export function truncateTitle(
  text: string,
  maxWidth: number,
  font: OverlayFont,
): { readonly text: string; readonly width: number } | null {
  if (text === '' || !(maxWidth > 0)) {
    return null;
  }
  const adv = font.advances(text);
  let total = 0;
  for (let i = 0; i < adv.length; i += 1) {
    total += adv[i] as number;
  }
  if (total <= maxWidth) {
    return { text, width: total };
  }
  const ellipsis = font.advances(ELLIPSIS)[0] ?? 0;
  const clusters = clustersOf(text);
  // Prefix widths only grow, so a shorter prefix plus the ellipsis also fits (no float surprises when trimming).
  const prefix: number[] = [];
  let width = 0;
  let cp = 0;
  for (let k = 0; k < clusters.length; k += 2) {
    const end = clusters[k + 1] as number;
    let w = width;
    for (; cp < end; cp += 1) {
      w += adv[cp] ?? 0;
    }
    if (w + ellipsis > maxWidth) {
      break;
    }
    width = w;
    prefix.push(w);
  }
  let last = prefix.length - 1;
  while (last >= 0 && text.slice(last === 0 ? 0 : (clusters[2 * last - 2] as number), clusters[2 * last]) === ' ') {
    last -= 1;
  }
  if (last < 0) {
    return null;
  }
  return { text: text.slice(0, clusters[2 * last]) + ELLIPSIS, width: (prefix[last] as number) + ellipsis };
}

/** Rounds a CSS-px coordinate to the device pixel grid, so text is crisp. */
function snap(v: number, dpr: number): number {
  return Math.round(v * dpr) / dpr;
}

/**
 * The titles a frame shows, in z-order (ADR 0007 \u00A74, UI/UX spec): visible top-level artboards with a non-empty name,
 * at least {@link ARTBOARD_TITLE_MIN_WIDTH} wide on screen, whose title strip is on the canvas. Each sits flush with
 * its artboard's left edge, baseline {@link ARTBOARD_TITLE_GAP} above its top edge, truncated to its screen width.
 */
export function layoutArtboardTitles(
  doc: BpDocument,
  pageId: Id,
  frame: FrameInfo,
  font: OverlayFont,
  states?: ReadonlyMap<NodeId, TitleState>,
): ArtboardTitle[] {
  const page = doc.pages.find((p) => p.id === pageId);
  const out: ArtboardTitle[] = [];
  if (page === undefined) {
    return out;
  }
  const { viewport: v, dpr, cssWidth, cssHeight } = frame;
  for (const id of page.children) {
    const node = doc.nodes[id];
    if (node === undefined || node.type !== 'artboard' || !node.visible) {
      continue;
    }
    // The bounding box of the transformed artboard (only translated in practice); the text always stays upright.
    const [a, b, c, d, e, f] = node.transform;
    const w = node.width;
    const h = node.height;
    const docX = e + Math.min(0, a * w) + Math.min(0, c * h);
    const docY = f + Math.min(0, b * w) + Math.min(0, d * h);
    const width = (Math.abs(a * w) + Math.abs(c * h)) * v.zoom;
    if (!(width >= ARTBOARD_TITLE_MIN_WIDTH)) {
      continue;
    }
    const edge = snap(docY * v.zoom + v.panY, dpr);
    const x = snap(docX * v.zoom + v.panX + ARTBOARD_TITLE_OFFSET_X, dpr);
    const baseline = edge - ARTBOARD_TITLE_GAP;
    const top = baseline - ARTBOARD_TITLE_FONT_SIZE - ARTBOARD_TITLE_HIT_PAD;
    // Cull with the widest the title could be, before measuring.
    if (
      edge < 0 ||
      top > cssHeight ||
      x - ARTBOARD_TITLE_HIT_PAD > cssWidth ||
      x + width + ARTBOARD_TITLE_HIT_PAD < 0
    ) {
      continue;
    }
    const text = sanitizeTitle(node.name);
    const fit = text === '' ? null : truncateTitle(text, width, font);
    if (fit === null) {
      continue;
    }
    out.push({
      id,
      text: fit.text,
      x,
      baseline,
      width: fit.width,
      box: { x: x - ARTBOARD_TITLE_HIT_PAD, y: top, width: fit.width + 2 * ARTBOARD_TITLE_HIT_PAD, height: edge - top },
      state: states?.get(id) ?? 'default',
    });
  }
  return out;
}

// ---- Selection chrome (ADR 0008, UI/UX spec for slice 3c) ----

/** The stroke width in device px (at least 1) and in CSS px (so it covers whole device pixels). */
function strokeDevice(widthCss: number, dpr: number): number {
  return Math.max(1, Math.round(widthCss * dpr));
}

/**
 * The stroke-center rect of an axis-aligned box on the device grid (UI/UX spec §2): each edge rounds to a device
 * pixel, odd stroke widths sit half a pixel in (on pixel centers), even ones on the pixel edge. `outside` puts the
 * stroke's outer edge on the box edge (selected artboards).
 */
function snapBox(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  dpr: number,
  widthCss: number,
  outside: boolean,
): Rect {
  const wd = strokeDevice(widthCss, dpr);
  const half = wd / 2;
  const nudge = wd % 2 === 1 ? 0.5 : 0;
  const lo = (v: number): number => Math.round(v * dpr) + (outside ? -half : nudge);
  const hi = (v: number): number => Math.round(v * dpr) + (outside ? half : nudge);
  const l = lo(x0);
  const t = lo(y0);
  return { x: l / dpr, y: t / dpr, width: (hi(x1) - l) / dpr, height: (hi(y1) - t) / dpr };
}

const AXIS_EPS = 1e-6;

/** Quad corners as x,y pairs: nw, ne, se, sw. */
type Pts = readonly number[];

function ptsAxisAligned(p: Pts): boolean {
  const flat =
    Math.abs((p[3] as number) - (p[1] as number)) < AXIS_EPS &&
    Math.abs((p[6] as number) - (p[0] as number)) < AXIS_EPS;
  const turned =
    Math.abs((p[2] as number) - (p[0] as number)) < AXIS_EPS &&
    Math.abs((p[7] as number) - (p[1] as number)) < AXIS_EPS;
  return flat || turned;
}

/** The axis-aligned bounds of a quad's four corners. */
export function ptsBounds(p: Pts): { x0: number; y0: number; x1: number; y1: number } {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (let i = 0; i < 8; i += 2) {
    const x = p[i] as number;
    const y = p[i + 1] as number;
    x0 = x < x0 ? x : x0;
    x1 = x > x1 ? x : x1;
    y0 = y < y0 ? y : y0;
    y1 = y > y1 ? y : y1;
  }
  return { x0, y0, x1, y1 };
}

const toQuad = (p: Pts): Quad => [
  { x: p[0] as number, y: p[1] as number },
  { x: p[2] as number, y: p[3] as number },
  { x: p[4] as number, y: p[5] as number },
  { x: p[6] as number, y: p[7] as number },
];

const quadPts = (q: Quad): Pts => [q[0].x, q[0].y, q[1].x, q[1].y, q[2].x, q[2].y, q[3].x, q[3].y];

/** A tiny box is grown to `SELECTION_MIN_BOX` so it never vanishes. */
function grow(x0: number, x1: number): number {
  return x1 - x0 < SELECTION_MIN_BOX ? x0 + SELECTION_MIN_BOX : x1;
}

function shapeOf(points: Pts, widthCss: number, dpr: number, outside: boolean): ChromeShape {
  if (!ptsAxisAligned(points)) {
    return { rect: null, points };
  }
  const b = ptsBounds(points);
  return { rect: snapBox(b.x0, b.y0, grow(b.x0, b.x1), grow(b.y0, b.y1), dpr, widthCss, outside), points };
}

interface Member {
  readonly id: NodeId;
  readonly pts: Pts;
  readonly artboard: boolean;
  readonly locked: boolean;
}

/** What a frame's view doesn't change: the world matrix, the geometric box and the flags of one node. */
interface Base {
  /** The world matrix, a b c d e f. */
  readonly m: Matrix;
  readonly box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  readonly artboard: boolean;
  readonly locked: boolean;
}

interface BaseCache {
  readonly pageId: Id;
  readonly measure: TextMeasurer | undefined;
  readonly byId: Map<NodeId, Base | null>;
}

// Documents are immutable once handed to the renderer (ADR 0004), so what a node resolves to is cached per document
// object: panning or zooming a big selection only re-applies the view (ADR 0008 §6, the "world-matrix cache").
const bases = new WeakMap<BpDocument, BaseCache>();

function baseOf(
  doc: BpDocument,
  parents: ParentIndex,
  pageRoots: () => ReadonlySet<NodeId>,
  pageId: Id,
  id: NodeId,
  measure: TextMeasurer | undefined,
): Base | null {
  let cache = bases.get(doc);
  if (cache === undefined || cache.pageId !== pageId || cache.measure !== measure) {
    cache = { pageId, measure, byId: new Map() };
    bases.set(doc, cache);
  }
  const hit = cache.byId.get(id);
  if (hit !== undefined) {
    return hit;
  }
  const base = resolveBase(doc, parents, pageRoots(), id, measure);
  cache.byId.set(id, base);
  return base;
}

/** The node's world matrix and box, or `null` when it is missing, hidden (itself or an ancestor) or off the page. */
function resolveBase(
  doc: BpDocument,
  parents: ParentIndex,
  pageRoots: ReadonlySet<NodeId>,
  id: NodeId,
  measure: TextMeasurer | undefined,
): Base | null {
  const node = getNode(doc, id);
  if (node === undefined || !parents.has(id)) {
    return null;
  }
  let m: Matrix = node.transform;
  let locked = node.locked;
  let cur: NodeId = id;
  for (let depth = 0; ; depth += 1) {
    const here = getNode(doc, cur);
    if (here === undefined || !here.visible || depth > 256) {
      return null;
    }
    locked ||= here.locked;
    const parent = parents.get(cur);
    if (parent === null || parent === undefined) {
      if (!pageRoots.has(cur)) {
        return null;
      }
      break;
    }
    const p = getNode(doc, parent);
    if (p === undefined) {
      return null;
    }
    m = multiply(p.transform, m);
    cur = parent;
  }
  const box = geometryBox(doc, id, measure);
  if (box === null || !m.every(Number.isFinite)) {
    return null;
  }
  return { m, box, artboard: node.type === 'artboard', locked };
}

/** The node's oriented box on screen: its base through the view. `null` for an unusable node. */
export function memberOf(
  doc: BpDocument,
  parents: ParentIndex,
  pageRoots: () => ReadonlySet<NodeId>,
  pageId: Id,
  id: NodeId,
  view: Matrix,
  measure: TextMeasurer | undefined,
): Member | null {
  const base = baseOf(doc, parents, pageRoots, pageId, id, measure);
  if (base === null) {
    return null;
  }
  const { m, box } = base;
  // t = view · world.
  const va = view[0];
  const vb = view[1];
  const vc = view[2];
  const vd = view[3];
  const ve = view[4];
  const vf = view[5];
  const ta = va * m[0] + vc * m[1];
  const tb = vb * m[0] + vd * m[1];
  const tc = va * m[2] + vc * m[3];
  const td = vb * m[2] + vd * m[3];
  const te = va * m[4] + vc * m[5] + ve;
  const tf = vb * m[4] + vd * m[5] + vf;
  const x0 = box.x;
  const y0 = box.y;
  const x1 = box.x + box.width;
  const y1 = box.y + box.height;
  const pts = [
    ta * x0 + tc * y0 + te,
    tb * x0 + td * y0 + tf,
    ta * x1 + tc * y0 + te,
    tb * x1 + td * y0 + tf,
    ta * x1 + tc * y1 + te,
    tb * x1 + td * y1 + tf,
    ta * x0 + tc * y1 + te,
    tb * x0 + td * y1 + tf,
  ];
  for (let i = 0; i < 8; i += 1) {
    if (!Number.isFinite(pts[i])) {
      return null;
    }
  }
  return { id, pts, artboard: base.artboard, locked: base.locked };
}

export function pageRootSet(doc: BpDocument, pageId: Id): ReadonlySet<NodeId> {
  return new Set(doc.pages.find((p) => p.id === pageId)?.children ?? []);
}

const dist = (a: Point, b: Point): number => Math.hypot(b.x - a.x, b.y - a.y);
const mid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

function makeHandle(id: HandleId, c: Point, cos: number, sin: number, upright: boolean, dpr: number): Handle {
  const hh = HANDLE_HIT_SIZE / 2;
  const sizeDev = Math.round(HANDLE_SIZE * dpr);
  const size = sizeDev / dpr;
  // Upright squares snap their outer edges to the device grid; turned ones only their center.
  const rect = upright
    ? {
        x: Math.round((c.x - size / 2) * dpr) / dpr,
        y: Math.round((c.y - size / 2) * dpr) / dpr,
        width: size,
        height: size,
      }
    : {
        x: Math.round(c.x * dpr) / dpr - size / 2,
        y: Math.round(c.y * dpr) / dpr - size / 2,
        width: size,
        height: size,
      };
  return {
    id,
    center: c,
    rect,
    hit: { x: c.x - hh, y: c.y - hh, width: HANDLE_HIT_SIZE, height: HANDLE_HIT_SIZE },
    cos,
    sin,
  };
}

function layoutHandles(q: Quad, axisAligned: boolean, dpr: number): Handle[] {
  const [nw, ne, se, sw] = q;
  const width = dist(nw, ne);
  const height = dist(nw, sw);
  if (width < HANDLE_ALL_MIN_BOX && height < HANDLE_ALL_MIN_BOX) {
    return [];
  }
  // The handle frame follows the top edge; a zero-width box uses the left edge turned back a quarter, and a point-sized
  // one stays upright, so the orientation is always a unit vector (a zero one would make every point a hit).
  let cos = 1;
  let sin = 0;
  if (!axisAligned) {
    if (width >= 0.5) {
      cos = (ne.x - nw.x) / width;
      sin = (ne.y - nw.y) / width;
    } else if (height >= 0.5) {
      cos = (sw.y - nw.y) / height;
      sin = -(sw.x - nw.x) / height;
    }
  }
  const make = (id: HandleId, c: Point): Handle => makeHandle(id, c, cos, sin, axisAligned, dpr);
  const out = [make('nw', nw), make('ne', ne), make('se', se), make('sw', sw)];
  // A flat box (a line) has no edges to grab: corners only.
  if (width >= 0.5 && height >= 0.5) {
    const wide = width >= HANDLE_MIN_BOX;
    const tall = height >= HANDLE_MIN_BOX;
    if (wide) {
      out.push(make('n', mid(nw, ne)));
    }
    if (tall) {
      out.push(make('e', mid(ne, se)));
    }
    if (wide) {
      out.push(make('s', mid(sw, se)));
    }
    if (tall) {
      out.push(make('w', mid(nw, sw)));
    }
  }
  return out;
}

/**
 * The selection chrome for `ids` (ADR 0008 §2-3, UI/UX spec §3-4): one oriented box for a single node, or per-item
 * outlines plus one axis-aligned union box for several. Handles sit on the box; a locked member (or an ancestor)
 * hides them. `null` when no id is drawable.
 */
export function layoutSelection(
  doc: BpDocument,
  parents: ParentIndex,
  pageId: Id,
  ids: readonly NodeId[],
  frame: FrameInfo,
  measure?: TextMeasurer,
): SelectionLayout | null {
  if (ids.length === 0) {
    return null;
  }
  const view = viewMatrix(frame.viewport);
  let roots: ReadonlySet<NodeId> | null = null;
  const pageRoots = (): ReadonlySet<NodeId> => (roots ??= pageRootSet(doc, pageId));
  const members: Member[] = [];
  const seen = new Set<NodeId>();
  for (const id of ids) {
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const m = memberOf(doc, parents, pageRoots, pageId, id, view, measure);
    if (m !== null) {
      members.push(m);
    }
  }
  const first = members[0];
  if (first === undefined) {
    return null;
  }
  const { dpr } = frame;
  const locked = members.some((m) => m.locked);
  const only = members.length === 1;
  let box: Quad = toQuad(first.pts);
  if (!only) {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const m of members) {
      const b = ptsBounds(m.pts);
      x0 = Math.min(x0, b.x0);
      y0 = Math.min(y0, b.y0);
      x1 = Math.max(x1, b.x1);
      y1 = Math.max(y1, b.y1);
    }
    box = [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
    ];
  }
  const axisAligned = ptsAxisAligned(quadPts(box));
  return {
    ids: members.map((m) => m.id),
    box,
    axisAligned,
    outline: shapeOf(only ? first.pts : quadPts(box), SELECTION_STROKE_WIDTH, dpr, only && first.artboard),
    items: only
      ? []
      : members.map((m) => ({ id: m.id, shape: shapeOf(m.pts, SELECTION_ITEM_STROKE_WIDTH, dpr, m.artboard) })),
    handles: locked ? [] : layoutHandles(box, axisAligned, dpr),
    locked,
  };
}

/**
 * The hover outline: the oriented box of `hoverId`, unless it is `null`, selected, missing or hidden. Artboards are
 * outlined too: the tool only reports one when the pointer is on its title or in the layers panel (UI/UX spec §5).
 */
export function layoutHover(
  doc: BpDocument,
  parents: ParentIndex,
  pageId: Id,
  hoverId: NodeId | null,
  selection: readonly NodeId[],
  frame: FrameInfo,
  measure?: TextMeasurer,
): HoverLayout | null {
  if (hoverId === null || selection.includes(hoverId)) {
    return null;
  }
  const m = memberOf(
    doc,
    parents,
    () => pageRootSet(doc, pageId),
    pageId,
    hoverId,
    viewMatrix(frame.viewport),
    measure,
  );
  return m === null ? null : { id: hoverId, shape: shapeOf(m.pts, HOVER_STROKE_WIDTH, frame.dpr, false) };
}

/** Each artboard's title state: `selected` if it is selected, else `hover` if it is `hoverId`, else absent (default). */
export function titleStatesFor(
  doc: BpDocument,
  selection: readonly NodeId[],
  hoverId: NodeId | null,
): ReadonlyMap<NodeId, TitleState> {
  const states = new Map<NodeId, TitleState>();
  if (hoverId !== null && getNode(doc, hoverId)?.type === 'artboard') {
    states.set(hoverId, 'hover');
  }
  for (const id of selection) {
    if (getNode(doc, id)?.type === 'artboard') {
      states.set(id, 'selected');
    }
  }
  return states;
}

const TITLE_COLORS: Readonly<Record<TitleState, RGBA>> = {
  default: parseColor(ARTBOARD_TITLE_COLOR),
  hover: parseColor(ARTBOARD_TITLE_COLOR_HOVER),
  selected: parseColor(ARTBOARD_TITLE_COLOR_SELECTED),
};
const SELECTION_RGBA = parseColor(SELECTION_COLOR);
const ITEM_RGBA: RGBA = [
  SELECTION_RGBA[0],
  SELECTION_RGBA[1],
  SELECTION_RGBA[2],
  SELECTION_RGBA[3] * SELECTION_ITEM_ALPHA,
];
const HOVER_RGBA = parseColor(HOVER_COLOR);
const HANDLE_FILL_RGBA = parseColor(HANDLE_FILL);
const HANDLE_STROKE_RGBA = parseColor(HANDLE_STROKE);

const GUIDE_RGBA = parseColor(GUIDE_COLOR);

const NO_WIRES: readonly WireLayout[] = Object.freeze([]);
const NO_TITLES: readonly ArtboardTitle[] = Object.freeze([]);
const EMPTY_LAYOUT: OverlayLayout = Object.freeze({
  grids: Object.freeze([]),
  guides: Object.freeze([]),
  titles: NO_TITLES,
  hover: null,
  selection: null,
  wires: Object.freeze([]),
});

/** Grids, then artboard guides, then page guides: one `drawOverlayRects` per grid and per guide group (ADR 0009 §4). */
function drawGridsAndGuides(
  backend: DrawBackend,
  grids: readonly GridLayout[],
  guides: readonly GuideLayout[],
  dpr: number,
): void {
  for (const g of grids) {
    if (g.rects.length > 0) {
      backend.drawOverlayRects(g.rects, g.color);
    }
    for (const poly of g.polygons) {
      if (g.kind === 'layout') {
        backend.drawOverlayPolygon(poly, true, g.color, null);
      } else {
        backend.drawOverlayPolygon(poly, false, null, { color: g.color, width: g.lineWidth });
      }
    }
  }
  if (guides.length === 0) {
    return;
  }
  const stroke = { color: GUIDE_RGBA, width: deviceWidth(GUIDE_STROKE_WIDTH, dpr) / dpr };
  const drawGroup = (page: boolean): void => {
    const rects: number[] = [];
    for (const g of guides) {
      if ((g.scope === 'page') === page && g.rect !== null) {
        rects.push(g.rect.x, g.rect.y, g.rect.width, g.rect.height);
      }
    }
    if (rects.length > 0) {
      backend.drawOverlayRects(rects, GUIDE_RGBA);
    }
    for (const g of guides) {
      if ((g.scope === 'page') === page && g.rect === null) {
        backend.drawOverlayPolygon(g.points, false, null, stroke);
      }
    }
  };
  drawGroup(false);
  drawGroup(true);
}

function drawShape(backend: DrawBackend, shape: ChromeShape, stroke: OverlayStroke): void {
  if (shape.rect !== null) {
    backend.drawOverlayRect(shape.rect, null, stroke);
  } else {
    backend.drawOverlayPolygon(shape.points, true, null, stroke);
  }
}

function drawHandle(backend: DrawBackend, h: Handle, dpr: number): void {
  const width = strokeDevice(HANDLE_STROKE_WIDTH, dpr) / dpr;
  const stroke = { color: HANDLE_STROKE_RGBA, width };
  const r = h.rect;
  // The stroke is centered on the path, so the path sits half a stroke inside the outer square.
  const inset = width / 2;
  if (h.cos === 1 && h.sin === 0) {
    backend.drawOverlayRect(
      { x: r.x + inset, y: r.y + inset, width: r.width - width, height: r.height - width },
      HANDLE_FILL_RGBA,
      stroke,
    );
    return;
  }
  const cx = r.x + r.width / 2;
  const cy = r.y + r.height / 2;
  const half = r.width / 2 - inset;
  const { cos, sin } = h;
  const pts: number[] = [];
  for (const [ux, uy] of [
    [-half, -half],
    [half, -half],
    [half, half],
    [-half, half],
  ] as const) {
    pts.push(cx + ux * cos - uy * sin, cy + ux * sin + uy * cos);
  }
  backend.drawOverlayPolygon(pts, true, HANDLE_FILL_RGBA, stroke);
}

/** Whether the quad, grown by the handle size, touches the canvas. */
function onCanvas(points: Pts, frame: FrameInfo): boolean {
  const b = ptsBounds(points);
  const g = HANDLE_SIZE;
  return b.x1 + g >= 0 && b.y1 + g >= 0 && b.x0 - g <= frame.cssWidth && b.y0 - g <= frame.cssHeight;
}

/**
 * The screen-space overlay pass, drawn after the document in CSS-px space (`scale(dpr)`, no viewport), bottom to top:
 * layout-grid columns, square-grid lines, artboard guides, page guides (ADR 0009 §1), artboard titles, the hover
 * outline, per-item outlines, the selection box, prototype wires (ADR 0010 §4), then handles (ADR 0008 §3). Returns the
 * layout it drew, which hit testing uses so the clickable area matches the pixels. Titles need the font; selection
 * and hover don't.
 */
export function drawOverlay(backend: DrawBackend, input: OverlayInput): OverlayLayout {
  const { doc, frame } = input;
  if (doc === null) {
    return EMPTY_LAYOUT;
  }
  const view = input.view ?? DEFAULT_VIEW_OPTIONS;
  const grids = layoutGrids(doc, input.pageId, frame, view);
  const guides = layoutGuides(doc, input.pageId, frame, view);
  const selection = input.selection ?? [];
  const hoverId = input.hoverId ?? null;
  const wiresOn = view.prototypeWires !== 'off';
  const active = selection.length > 0 || hoverId !== null || wiresOn;
  const parents = active ? (input.parents ?? buildParentIndex(doc)) : undefined;
  const titles =
    input.font === null
      ? NO_TITLES
      : layoutArtboardTitles(
          doc,
          input.pageId,
          frame,
          input.font,
          active ? titleStatesFor(doc, selection, hoverId) : undefined,
        );
  const hover =
    parents === undefined ? null : layoutHover(doc, parents, input.pageId, hoverId, selection, frame, input.measure);
  const sel =
    parents === undefined ? null : layoutSelection(doc, parents, input.pageId, selection, frame, input.measure);
  const wires =
    parents === undefined || !wiresOn
      ? NO_WIRES
      : layoutWires(doc, parents, input.pageId, selection, frame, view.prototypeWires, input.measure);
  const layout: OverlayLayout = { grids, guides, titles, hover, selection: sel, wires };
  const drawHover = hover !== null && onCanvasShape(hover.shape, frame);
  const drawSel = sel !== null && onCanvas(quadPts(sel.box), frame);
  if (
    grids.length === 0 &&
    guides.length === 0 &&
    titles.length === 0 &&
    wires.length === 0 &&
    !drawHover &&
    !drawSel
  ) {
    return layout;
  }
  const { dpr } = frame;
  backend.save();
  backend.concat(scale(dpr));
  drawGridsAndGuides(backend, grids, guides, dpr);
  for (const t of titles) {
    backend.drawText({ text: t.text, x: t.x, baseline: t.baseline, color: TITLE_COLORS[t.state] });
  }
  if (hover !== null && drawHover) {
    drawShape(backend, hover.shape, { color: HOVER_RGBA, width: strokeDevice(HOVER_STROKE_WIDTH, dpr) / dpr });
  }
  if (sel !== null && drawSel) {
    const itemStroke = { color: ITEM_RGBA, width: strokeDevice(SELECTION_ITEM_STROKE_WIDTH, dpr) / dpr };
    for (const item of sel.items) {
      drawShape(backend, item.shape, itemStroke);
    }
    drawShape(backend, sel.outline, { color: SELECTION_RGBA, width: strokeDevice(SELECTION_STROKE_WIDTH, dpr) / dpr });
  }
  drawWires(backend, wires, dpr);
  if (sel !== null && drawSel) {
    // Corners come first in hit order and are drawn last, over the edge handles.
    for (let i = sel.handles.length - 1; i >= 0; i -= 1) {
      drawHandle(backend, sel.handles[i] as Handle, dpr);
    }
  }
  backend.restore();
  return layout;
}

function onCanvasShape(shape: ChromeShape, frame: FrameInfo): boolean {
  return onCanvas(shape.points, frame);
}

/**
 * What a CSS-px point hits in a drawn layout: handles first, in hit order (corners beat edges where they overlap), then
 * titles topmost first. The box interior and edges are not overlay hits; dragging the body is a document hit. Grids
 * and guides are never hit (ADR 0009 §5).
 */
export function hitTestOverlay(layout: Pick<OverlayLayout, 'titles' | 'selection'>, point: Point): OverlayHit | null {
  for (const h of layout.selection?.handles ?? []) {
    const dx = point.x - h.center.x;
    const dy = point.y - h.center.y;
    const u = dx * h.cos + dy * h.sin;
    const v = -dx * h.sin + dy * h.cos;
    const half = h.hit.width / 2;
    if (u >= -half && u < half && v >= -half && v < half) {
      return { kind: 'handle', handle: h.id };
    }
  }
  for (let i = layout.titles.length - 1; i >= 0; i -= 1) {
    const { box, id } = layout.titles[i] as ArtboardTitle;
    if (point.x >= box.x && point.x < box.x + box.width && point.y >= box.y && point.y < box.y + box.height) {
      return { kind: 'artboardTitle', id };
    }
  }
  return null;
}
