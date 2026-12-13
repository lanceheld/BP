import type { BpDocument, Guide, Id, LayoutGrid, Matrix, NodeId } from '@bp/model';
import { invert, multiply, type Rect } from '../matrix';
import { viewMatrix } from '../viewport';
import type { FrameInfo, RGBA } from './backend';
import { parseColor } from './paint';
import { GUIDE_STROKE_WIDTH, SQUARE_GRID_HIDE_CELL, SQUARE_GRID_MIN_CELL, SQUARE_GRID_STROKE_WIDTH } from './theme';

// Layout grids, square grids and ruler guides (ADR 0009): pure layout in CSS px for the screen-space overlay pass. No
// CanvasKit types, no clip state: every line and column is intersected with its artboard and the canvas here.

/** Which prototype wires the overlay draws (ADR 0010 §1): none, the selection's, or every wire on the page. */
export type PrototypeWires = 'off' | 'selection' | 'all';

/** Per-window view settings that aren't saved in the file (ADR 0009 §2, ADR 0010 §1). */
export interface ViewOptions {
  /** View > Show/Hide Guides: artboard and page guides. */
  readonly showGuides: boolean;
  /** Master switch over each `LayoutGrid.visible` (hide all, Preview-like views, tests). */
  readonly showLayoutGrids: boolean;
  /** Master switch over each `SquareGrid.visible`. */
  readonly showSquareGrids: boolean;
  /** Prototype wires (Prototype mode): `'off'` in Design mode. */
  readonly prototypeWires: PrototypeWires;
}

export const DEFAULT_VIEW_OPTIONS: ViewOptions = Object.freeze({
  showGuides: true,
  showLayoutGrids: true,
  showSquareGrids: true,
  prototypeWires: 'off',
});

/** Past this many grid rects (and polygons) in one frame, the remaining grids are skipped (a safety cap, not a token). */
export const MAX_GRID_RECTS_PER_FRAME = 8192;

/** The coarsest square-grid thinning: every 64th line. Past it the grid hides (`SQUARE_GRID_HIDE_CELL`). */
const MAX_SQUARE_STEP = Math.round(SQUARE_GRID_MIN_CELL / SQUARE_GRID_HIDE_CELL);

/** One artboard's layout or square grid as a frame draws it. */
export interface GridLayout {
  /** The artboard. */
  readonly id: NodeId;
  readonly kind: 'layout' | 'square';
  /** The model color (never a default). */
  readonly color: RGBA;
  /** Columns or lines drawn this frame, after culling and thinning. */
  readonly count: number;
  /** Square grids draw every `step`-th line (1, 2, 4 … 64); layout grids always 1. */
  readonly step: number;
  /** Whether the artboard is axis-aligned on screen (then `rects`), else rotated (then `polygons`). */
  readonly axisAligned: boolean;
  /** Axis-aligned: the drawn rects, snapped to device pixels and clipped to the canvas, as flat x, y, w, h (CSS px). */
  readonly rects: readonly number[];
  /** Rotated, unsnapped CSS px: layout columns as closed quads (4 x,y pairs), square lines as segments (x0 y0 x1 y1). */
  readonly polygons: readonly (readonly number[])[];
  /** CSS px stroke width of a square-grid segment on a rotated artboard (whole device pixels). */
  readonly lineWidth: number;
}

/** One ruler guide as a frame draws it. */
export interface GuideLayout {
  /** `page` for a page guide, else the artboard's id. */
  readonly scope: 'page' | NodeId;
  /** The guide's index in its `guides` array (guides are addressed by index). */
  readonly index: number;
  /** The model orientation (on a quarter-turned artboard a `vertical` guide is horizontal on screen). */
  readonly orientation: 'vertical' | 'horizontal';
  /** Unsnapped CSS px: x of a line vertical on screen, y of a horizontal one. `NaN` on a rotated artboard. */
  readonly at: number;
  /** The drawn rect, snapped; `null` on a rotated artboard (drawn as `points`). */
  readonly rect: Rect | null;
  /** The unsnapped segment x0 y0 x1 y1: the artboard's span, or the canvas's for a page guide. */
  readonly points: readonly number[];
}

export interface Column {
  readonly x: number;
  readonly width: number;
}

/**
 * A layout grid's columns in the artboard's local units (ADR 0009 §3): `cw = (W − L − R − (n − 1)·g) / n`, column `i`
 * at `L + i·(cw + g)`. Empty when the columns don't fit (`cw ≤ 0` or `W − L − R ≤ 0`); the grid isn't clamped.
 */
export function layoutColumns(width: number, grid: LayoutGrid): readonly Column[] {
  const n = grid.columns;
  const g = grid.gutter;
  const inner = width - grid.margins.left - grid.margins.right;
  if (!(inner > 0) || !(n >= 1)) {
    return [];
  }
  const cw = (inner - (n - 1) * g) / n;
  if (!(cw > 0) || !Number.isFinite(cw)) {
    return [];
  }
  const out: Column[] = [];
  for (let i = 0; i < n; i += 1) {
    out.push({ x: grid.margins.left + i * (cw + g), width: cw });
  }
  return out;
}

// ---- Per-document cache (ADR 0009 §4) ----

interface ArtboardChrome {
  readonly id: NodeId;
  readonly m: Matrix;
  readonly width: number;
  readonly height: number;
  /** A visible, non-degenerate layout grid: its columns and its top and bottom (local units). */
  readonly layout: {
    readonly color: RGBA;
    readonly columns: readonly Column[];
    readonly top: number;
    readonly bottom: number;
  } | null;
  readonly square: { readonly size: number; readonly color: RGBA } | null;
  readonly guides: readonly Guide[];
}

// Documents are immutable once handed to the renderer (ADR 0004, ADR 0008 §2: Immer auto-freeze stays on), so the
// artboards that carry grids or guides are found once per document object and page.
const chromeCache = new WeakMap<BpDocument, Map<Id, readonly ArtboardChrome[]>>();

const NO_CHROME: readonly ArtboardChrome[] = Object.freeze([]);

function chromeOf(doc: BpDocument, pageId: Id): readonly ArtboardChrome[] {
  let byPage = chromeCache.get(doc);
  if (byPage === undefined) {
    byPage = new Map();
    chromeCache.set(doc, byPage);
  }
  let list = byPage.get(pageId);
  if (list === undefined) {
    list = buildChrome(doc, pageId);
    byPage.set(pageId, list);
  }
  return list;
}

function buildChrome(doc: BpDocument, pageId: Id): readonly ArtboardChrome[] {
  const page = doc.pages.find((p) => p.id === pageId);
  if (page === undefined) {
    return NO_CHROME;
  }
  const out: ArtboardChrome[] = [];
  for (const id of page.children) {
    const node = doc.nodes[id];
    // Artboards are always page roots (`artboard_not_root`), so their world matrix is their transform.
    if (node === undefined || node.type !== 'artboard' || !node.visible) {
      continue;
    }
    const { width, height } = node;
    if (!(width > 0) || !(height > 0) || !Number.isFinite(width + height) || !node.transform.every(Number.isFinite)) {
      continue;
    }
    const lg = node.grid?.layout;
    let layout: ArtboardChrome['layout'] = null;
    if (lg !== undefined && lg.visible) {
      const columns = layoutColumns(width, lg);
      const top = lg.margins.top;
      const bottom = height - lg.margins.bottom;
      if (columns.length > 0 && bottom > top) {
        layout = { color: parseColor(lg.color), columns, top, bottom };
      }
    }
    const sg = node.grid?.square;
    const square =
      sg !== undefined && sg.visible && sg.size > 0 && Number.isFinite(sg.size)
        ? { size: sg.size, color: parseColor(sg.color) }
        : null;
    const guides = node.guides ?? [];
    if (layout !== null || square !== null || guides.length > 0) {
      out.push({ id, m: node.transform, width, height, layout, square, guides });
    }
  }
  return out.length === 0 ? NO_CHROME : out;
}

// ---- Placement of one artboard in a frame ----

const AXIS_EPS = 1e-6;

interface Placed {
  /** view · transform, a b c d e f. */
  readonly t: Matrix;
  readonly axisAligned: boolean;
  /** The part of the artboard on the canvas (grown by a pixel), local units: x0 y0 x1 y1. */
  readonly vis: readonly [number, number, number, number];
  /** Screen px per local unit along the artboard's x and y. */
  readonly sx: number;
  readonly sy: number;
}

const mapX = (t: Matrix, x: number, y: number): number => t[0] * x + t[2] * y + t[4];
const mapY = (t: Matrix, x: number, y: number): number => t[1] * x + t[3] * y + t[5];

/** Where an artboard lands this frame; `null` when it is off the canvas or can't be placed. */
function place(c: ArtboardChrome, view: Matrix, frame: FrameInfo): Placed | null {
  const t = multiply(view, c.m);
  const { width: w, height: h } = c;
  const qx = [mapX(t, 0, 0), mapX(t, w, 0), mapX(t, w, h), mapX(t, 0, h)];
  const qy = [mapY(t, 0, 0), mapY(t, w, 0), mapY(t, w, h), mapY(t, 0, h)];
  const x0 = Math.min(...qx);
  const x1 = Math.max(...qx);
  const y0 = Math.min(...qy);
  const y1 = Math.max(...qy);
  if (!Number.isFinite(x0 + x1 + y0 + y1) || x1 < 0 || y1 < 0 || x0 > frame.cssWidth || y0 > frame.cssHeight) {
    return null;
  }
  const inv = invert(t);
  if (inv === null) {
    return null;
  }
  // The canvas in local units (its bounding box), grown by a pixel so a line on the canvas edge still draws.
  const cx = [-1, frame.cssWidth + 1, frame.cssWidth + 1, -1];
  const cy = [-1, -1, frame.cssHeight + 1, frame.cssHeight + 1];
  const lx = cx.map((x, i) => mapX(inv, x, cy[i] as number));
  const ly = cx.map((x, i) => mapY(inv, x, cy[i] as number));
  const vis = [
    Math.max(0, Math.min(...lx)),
    Math.max(0, Math.min(...ly)),
    Math.min(w, Math.max(...lx)),
    Math.min(h, Math.max(...ly)),
  ] as const;
  if (!(vis[2] >= vis[0]) || !(vis[3] >= vis[1])) {
    return null;
  }
  // Axis-aligned when two adjacent edges of the screen quad are parallel to the axes (ADR 0008 §2).
  const flat =
    Math.abs((qy[1] as number) - (qy[0] as number)) < AXIS_EPS &&
    Math.abs((qx[3] as number) - (qx[0] as number)) < AXIS_EPS;
  const turned =
    Math.abs((qx[1] as number) - (qx[0] as number)) < AXIS_EPS &&
    Math.abs((qy[3] as number) - (qy[0] as number)) < AXIS_EPS;
  return { t, axisAligned: flat || turned, vis, sx: Math.hypot(t[0], t[1]), sy: Math.hypot(t[2], t[3]) };
}

/** A line width in whole device pixels, at least one (ADR 0008 §4). */
export function deviceWidth(widthCss: number, dpr: number): number {
  return Math.max(1, Math.round(widthCss * dpr));
}

/**
 * The drawn rect of an axis-aligned screen line from (ax, ay) to (bx, by): `wd` device pixels thick, centered on the
 * device grid (odd widths half a pixel in, so the line fills whole pixels), its ends snapped, clipped to the canvas.
 * `null` when nothing of it is on the canvas.
 */
function lineRect(ax: number, ay: number, bx: number, by: number, wd: number, frame: FrameInfo): Rect | null {
  const { dpr, cssWidth, cssHeight } = frame;
  const vertical = Math.abs(bx - ax) <= Math.abs(by - ay);
  const p = vertical ? (ax + bx) / 2 : (ay + by) / 2;
  const s0 = vertical ? Math.min(ay, by) : Math.min(ax, bx);
  const s1 = vertical ? Math.max(ay, by) : Math.max(ax, bx);
  const center = Math.round(p * dpr) + (wd % 2 === 1 ? 0.5 : 0);
  const lo = (center - wd / 2) / dpr;
  const thick = wd / dpr;
  const across = vertical ? cssWidth : cssHeight;
  const along = vertical ? cssHeight : cssWidth;
  if (lo + thick <= 0 || lo >= across) {
    return null;
  }
  const a = Math.max(0, Math.round(s0 * dpr) / dpr);
  const b = Math.min(along, Math.round(s1 * dpr) / dpr);
  if (!(b > a)) {
    return null;
  }
  return vertical ? { x: lo, y: a, width: thick, height: b - a } : { x: a, y: lo, width: b - a, height: thick };
}

/** The first and last `k` with `0 < k·size < extent`, `k·size` in `[v0, v1]` and `k` a multiple of `step`. */
function lineRange(v0: number, v1: number, size: number, extent: number, step: number): [number, number] {
  let k0 = Math.max(1, Math.ceil(v0 / size));
  k0 = Math.ceil(k0 / step) * step;
  const k1 = Math.min(Math.floor(v1 / size), Math.ceil(extent / size) - 1);
  return [k0, k1];
}

/** The square-grid thinning for a cell of `cellPx` CSS px: the smallest power of two that makes it at least `SQUARE_GRID_MIN_CELL`, or 0 past 64 (hidden). */
export function squareGridStep(cellPx: number): number {
  if (!(cellPx >= SQUARE_GRID_HIDE_CELL)) {
    return 0;
  }
  let step = 1;
  while (cellPx * step < SQUARE_GRID_MIN_CELL && step < MAX_SQUARE_STEP) {
    step *= 2;
  }
  return step;
}

function layoutGridColumns(c: ArtboardChrome, p: Placed, frame: FrameInfo): GridLayout | null {
  const lay = c.layout;
  if (lay === null) {
    return null;
  }
  const { t, vis } = p;
  if (lay.bottom < vis[1] || lay.top > vis[3]) {
    return null;
  }
  const rects: number[] = [];
  const polygons: number[][] = [];
  const { dpr, cssWidth, cssHeight } = frame;
  for (const col of lay.columns) {
    const r = col.x + col.width;
    if (r < vis[0] || col.x > vis[2]) {
      continue;
    }
    if (p.axisAligned) {
      const ax = mapX(t, col.x, lay.top);
      const ay = mapY(t, col.x, lay.top);
      const bx = mapX(t, r, lay.bottom);
      const by = mapY(t, r, lay.bottom);
      // Each edge rounds to the device grid on its own, so gutters stay within a device pixel of each other.
      const x0 = Math.max(0, Math.round(Math.min(ax, bx) * dpr) / dpr);
      const x1 = Math.min(cssWidth, Math.round(Math.max(ax, bx) * dpr) / dpr);
      const y0 = Math.max(0, Math.round(Math.min(ay, by) * dpr) / dpr);
      const y1 = Math.min(cssHeight, Math.round(Math.max(ay, by) * dpr) / dpr);
      if (x1 > x0 && y1 > y0) {
        rects.push(x0, y0, x1 - x0, y1 - y0);
      }
    } else {
      polygons.push([
        mapX(t, col.x, lay.top),
        mapY(t, col.x, lay.top),
        mapX(t, r, lay.top),
        mapY(t, r, lay.top),
        mapX(t, r, lay.bottom),
        mapY(t, r, lay.bottom),
        mapX(t, col.x, lay.bottom),
        mapY(t, col.x, lay.bottom),
      ]);
    }
  }
  const count = rects.length / 4 + polygons.length;
  if (count === 0) {
    return null;
  }
  return {
    id: c.id,
    kind: 'layout',
    color: lay.color,
    count,
    step: 1,
    axisAligned: p.axisAligned,
    rects,
    polygons,
    lineWidth: 0,
  };
}

function layoutSquareGrid(c: ArtboardChrome, p: Placed, frame: FrameInfo): GridLayout | null {
  const sq = c.square;
  if (sq === null) {
    return null;
  }
  const { t, vis } = p;
  const { size } = sq;
  // One step for both axes (the smaller on-screen cell), so the thinned grid stays square and anchored at the origin.
  const step = squareGridStep(size * Math.min(p.sx, p.sy));
  if (step === 0) {
    return null;
  }
  const wd = deviceWidth(SQUARE_GRID_STROKE_WIDTH, frame.dpr);
  const rects: number[] = [];
  const polygons: number[][] = [];
  const { width: w, height: h } = c;
  const add = (ax: number, ay: number, bx: number, by: number): void => {
    if (p.axisAligned) {
      const r = lineRect(ax, ay, bx, by, wd, frame);
      if (r !== null) {
        rects.push(r.x, r.y, r.width, r.height);
      }
    } else {
      polygons.push([ax, ay, bx, by]);
    }
  };
  const [vx0, vx1] = lineRange(vis[0], vis[2], size, w, step);
  for (let k = vx0; k <= vx1; k += step) {
    const x = k * size;
    if (x >= w) {
      break;
    }
    add(mapX(t, x, 0), mapY(t, x, 0), mapX(t, x, h), mapY(t, x, h));
  }
  const [hy0, hy1] = lineRange(vis[1], vis[3], size, h, step);
  for (let k = hy0; k <= hy1; k += step) {
    const y = k * size;
    if (y >= h) {
      break;
    }
    add(mapX(t, 0, y), mapY(t, 0, y), mapX(t, w, y), mapY(t, w, y));
  }
  const count = rects.length / 4 + polygons.length;
  if (count === 0) {
    return null;
  }
  return {
    id: c.id,
    kind: 'square',
    color: sq.color,
    count,
    step,
    axisAligned: p.axisAligned,
    rects,
    polygons,
    lineWidth: wd / frame.dpr,
  };
}

const NO_GRIDS: readonly GridLayout[] = Object.freeze([]);
const NO_GUIDES: readonly GuideLayout[] = Object.freeze([]);

/**
 * The grids a frame draws, in draw order: every layout grid (artboard z-order), then every square grid (ADR 0009 §1,
 * §3). A grid draws when its model `visible` and the matching view option are on and its artboard is visible and on
 * the canvas. Past {@link MAX_GRID_RECTS_PER_FRAME} the remaining grids are skipped.
 */
export function layoutGrids(
  doc: BpDocument,
  pageId: Id,
  frame: FrameInfo,
  view: ViewOptions = DEFAULT_VIEW_OPTIONS,
): readonly GridLayout[] {
  if (!view.showLayoutGrids && !view.showSquareGrids) {
    return NO_GRIDS;
  }
  const chrome = chromeOf(doc, pageId);
  if (chrome.length === 0) {
    return NO_GRIDS;
  }
  const vm = viewMatrix(frame.viewport);
  const placed: (Placed | null)[] = chrome.map((c) =>
    (view.showLayoutGrids && c.layout !== null) || (view.showSquareGrids && c.square !== null)
      ? place(c, vm, frame)
      : null,
  );
  const out: GridLayout[] = [];
  let total = 0;
  const kinds: ('layout' | 'square')[] = [];
  if (view.showLayoutGrids) {
    kinds.push('layout');
  }
  if (view.showSquareGrids) {
    kinds.push('square');
  }
  for (const kind of kinds) {
    for (let i = 0; i < chrome.length; i += 1) {
      const p = placed[i];
      if (p === null || p === undefined) {
        continue;
      }
      const c = chrome[i] as ArtboardChrome;
      const g = kind === 'layout' ? layoutGridColumns(c, p, frame) : layoutSquareGrid(c, p, frame);
      if (g === null) {
        continue;
      }
      if (total + g.count > MAX_GRID_RECTS_PER_FRAME) {
        return out;
      }
      total += g.count;
      out.push(g);
    }
  }
  return out.length === 0 ? NO_GRIDS : out;
}

/**
 * The guides a frame draws, in draw order: artboard guides (artboard z-order, then index), then page guides (ADR 0009
 * §3). An artboard guide spans only its artboard and is skipped outside `[0, W]` / `[0, H]`; a page guide spans the
 * canvas. Off-canvas guides are left out. None when `view.showGuides` is off.
 */
export function layoutGuides(
  doc: BpDocument,
  pageId: Id,
  frame: FrameInfo,
  view: ViewOptions = DEFAULT_VIEW_OPTIONS,
): readonly GuideLayout[] {
  if (!view.showGuides) {
    return NO_GUIDES;
  }
  const page = doc.pages.find((p) => p.id === pageId);
  if (page === undefined) {
    return NO_GUIDES;
  }
  const chrome = chromeOf(doc, pageId);
  const pageGuides = page.guides ?? [];
  if (pageGuides.length === 0 && chrome.every((c) => c.guides.length === 0)) {
    return NO_GUIDES;
  }
  const wd = deviceWidth(GUIDE_STROKE_WIDTH, frame.dpr);
  const vm = viewMatrix(frame.viewport);
  const out: GuideLayout[] = [];
  for (const c of chrome) {
    if (c.guides.length === 0) {
      continue;
    }
    const p = place(c, vm, frame);
    if (p === null) {
      continue;
    }
    const { t, vis } = p;
    const { width: w, height: h } = c;
    c.guides.forEach((g, index) => {
      const pos = g.position;
      const vertical = g.orientation === 'vertical';
      const extent = vertical ? w : h;
      if (!(pos >= 0 && pos <= extent)) {
        return;
      }
      const lo = vertical ? vis[0] : vis[1];
      const hi = vertical ? vis[2] : vis[3];
      if (pos < lo || pos > hi) {
        return;
      }
      const points = vertical
        ? [mapX(t, pos, 0), mapY(t, pos, 0), mapX(t, pos, h), mapY(t, pos, h)]
        : [mapX(t, 0, pos), mapY(t, 0, pos), mapX(t, w, pos), mapY(t, w, pos)];
      const [ax, ay, bx, by] = points as [number, number, number, number];
      if (!p.axisAligned) {
        out.push({ scope: c.id, index, orientation: g.orientation, at: Number.NaN, rect: null, points });
        return;
      }
      const rect = lineRect(ax, ay, bx, by, wd, frame);
      if (rect === null) {
        return;
      }
      const onScreenVertical = Math.abs(bx - ax) <= Math.abs(by - ay);
      const at = onScreenVertical ? (ax + bx) / 2 : (ay + by) / 2;
      out.push({ scope: c.id, index, orientation: g.orientation, at, rect, points });
    });
  }
  const { zoom, panX, panY } = frame.viewport;
  pageGuides.forEach((g, index) => {
    const vertical = g.orientation === 'vertical';
    const at = vertical ? g.position * zoom + panX : g.position * zoom + panY;
    if (!Number.isFinite(at)) {
      return;
    }
    const points = vertical ? [at, 0, at, frame.cssHeight] : [0, at, frame.cssWidth, at];
    const rect = lineRect(
      points[0] as number,
      points[1] as number,
      points[2] as number,
      points[3] as number,
      wd,
      frame,
    );
    if (rect !== null) {
      out.push({ scope: 'page', index, orientation: g.orientation, at, rect, points });
    }
  });
  return out.length === 0 ? NO_GUIDES : out;
}
