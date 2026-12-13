import type { BpDocument, Id, NodeId } from '@bp/model';
import { getNode, type ParentIndex } from '../geometry/bounds';
import type { TextMeasurer } from '../geometry/outline';
import { viewMatrix, type Point } from '../viewport';
import type { DrawBackend, FrameInfo, RGBA } from './backend';
import { deviceWidth, type PrototypeWires } from './grids';
import { memberOf, pageRootSet, ptsBounds } from './overlay-base';
import { parseColor } from './paint';
import {
  WIRE_ALPHA_DIM,
  WIRE_ARROW_SIZE,
  WIRE_ARROW_WIDTH,
  WIRE_COLOR,
  WIRE_END_INSET,
  WIRE_MAX_TANGENT,
  WIRE_MIN_TANGENT,
  WIRE_START_DOT_RADIUS,
  WIRE_START_FILL,
  WIRE_START_STROKE,
  WIRE_START_STROKE_WIDTH,
  WIRE_WIDTH,
  WIRE_WIDTH_SELECTED,
} from './theme';

// Prototype wires (ADR 0010): pure layout in CSS px for the screen-space overlay pass. A wire is a cubic Bezier flattened
// to a polyline, so the backend needs no new primitive.

/** A frame-wide safety cap (not a token): past this many wires the remaining ones are not laid out. */
export const MAX_WIRES_PER_FRAME = 1024;

/** The curve is flattened to this many segments per 8 CSS px of control polygon, within these bounds. */
const SEGMENT_LENGTH = 8;
const MIN_SEGMENTS = 4;
const MAX_SEGMENTS = 64;
const DOT_SIDES = 12;

export type WireAction = 'transition' | 'autoAnimate' | 'overlay' | 'scrollTo';

export interface WireLayout {
  readonly sourceId: NodeId;
  readonly destinationId: NodeId;
  /** The first interaction with this source and destination. */
  readonly interactionId: Id;
  readonly action: WireAction;
  /** CSS px, unsnapped: the midpoint of the source's right edge. */
  readonly start: Point;
  /** The arrow tip, on the device grid. */
  readonly end: Point;
  /** The flattened curve, x,y pairs, from `start` to the arrow's base. */
  readonly points: readonly number[];
  /** The closed arrow triangle, x,y pairs: tip, then the two base corners. */
  readonly arrow: readonly number[];
  /** Whether the wire draws in the selected style (thicker, full alpha, with a start dot). */
  readonly selected: boolean;
  /** The curve's stroke width in CSS px (whole device pixels). */
  readonly width: number;
}

/** The four cubic control points of a wire from `start` to `end`, with horizontal tangents (ADR 0010 §3). */
export function wireCurve(start: Point, end: Point): readonly [Point, Point, Point, Point] {
  const d = Math.min(WIRE_MAX_TANGENT, Math.max(WIRE_MIN_TANGENT, Math.abs(end.x - start.x) / 2));
  return [start, { x: start.x + d, y: start.y }, { x: end.x - d, y: end.y }, end];
}

/** The curve as x,y pairs, `n + 1` points, the last exactly the end point. */
function flatten(c: readonly [Point, Point, Point, Point]): number[] {
  const [p0, p1, p2, p3] = c;
  const poly =
    Math.hypot(p1.x - p0.x, p1.y - p0.y) + Math.hypot(p2.x - p1.x, p2.y - p1.y) + Math.hypot(p3.x - p2.x, p3.y - p2.y);
  const n = Math.min(MAX_SEGMENTS, Math.max(MIN_SEGMENTS, Math.ceil(poly / SEGMENT_LENGTH)));
  const out: number[] = [p0.x, p0.y];
  for (let i = 1; i < n; i += 1) {
    const t = i / n;
    const u = 1 - t;
    const a = u * u * u;
    const b = 3 * u * u * t;
    const e = 3 * u * t * t;
    const f = t * t * t;
    out.push(a * p0.x + b * p1.x + e * p2.x + f * p3.x, a * p0.y + b * p1.y + e * p2.y + f * p3.y);
  }
  out.push(p3.x, p3.y);
  return out;
}

/** The start dot: a 12-gon of `WIRE_START_DOT_RADIUS` around `center`. */
export function wireStartDot(center: Point): number[] {
  const out: number[] = [];
  for (let i = 0; i < DOT_SIDES; i += 1) {
    const a = (i / DOT_SIDES) * 2 * Math.PI;
    out.push(center.x + WIRE_START_DOT_RADIUS * Math.cos(a), center.y + WIRE_START_DOT_RADIUS * Math.sin(a));
  }
  return out;
}

// ---- Per-document source list (ADR 0010 §3) ----

interface WireItem {
  readonly interactionId: Id;
  readonly action: WireAction;
  readonly destinationId: NodeId;
}

interface WireSource {
  readonly id: NodeId;
  /** The page root this node sits under (itself for a root). */
  readonly rootId: NodeId;
  readonly rootIsArtboard: boolean;
  /** One item per distinct destination, in interaction order, self-links left out. */
  readonly items: readonly WireItem[];
}

const sourceCache = new WeakMap<BpDocument, Map<Id, readonly WireSource[]>>();
const NO_SOURCES: readonly WireSource[] = Object.freeze([]);

// Documents are immutable once handed to the renderer (ADR 0004; Immer auto-freeze stays on), so the list is built once
// per document object and page.
function sourcesOf(doc: BpDocument, pageId: Id): readonly WireSource[] {
  let byPage = sourceCache.get(doc);
  if (byPage === undefined) {
    byPage = new Map();
    sourceCache.set(doc, byPage);
  }
  let list = byPage.get(pageId);
  if (list === undefined) {
    list = buildSources(doc, pageId);
    byPage.set(pageId, list);
  }
  return list;
}

function buildSources(doc: BpDocument, pageId: Id): readonly WireSource[] {
  const page = doc.pages.find((p) => p.id === pageId);
  if (page === undefined) {
    return NO_SOURCES;
  }
  const out: WireSource[] = [];
  const seen = new Set<NodeId>();
  for (const rootId of page.children) {
    const rootIsArtboard = getNode(doc, rootId)?.type === 'artboard';
    // Depth first in document order: children are pushed in reverse so they pop in order.
    const stack: NodeId[] = [rootId];
    while (stack.length > 0) {
      const id = stack.pop() as NodeId;
      const node = getNode(doc, id);
      if (node === undefined || seen.has(id)) {
        continue;
      }
      seen.add(id);
      const interactions = node.interactions;
      if (interactions !== undefined && interactions.length > 0) {
        const items: WireItem[] = [];
        for (const it of interactions) {
          const { action } = it;
          if (action.type === 'previous' || action.destinationId === id) {
            continue;
          }
          const dest = action.destinationId;
          if (items.some((x) => x.destinationId === dest)) {
            continue;
          }
          items.push({ interactionId: it.id, action: action.type, destinationId: dest });
        }
        if (items.length > 0) {
          out.push({ id, rootId, rootIsArtboard, items });
        }
      }
      if ('children' in node) {
        for (let i = node.children.length - 1; i >= 0; i -= 1) {
          stack.push(node.children[i] as NodeId);
        }
      }
    }
  }
  return out.length === 0 ? NO_SOURCES : out;
}

const roundTo = (v: number, dpr: number): number => Math.round(v * dpr) / dpr;

/**
 * The wires a frame draws, in page order (ADR 0010 §1-3). `'selection'` keeps wires whose source is selected, or inside
 * a selected artboard; `'all'` keeps every wire and marks those the selection would show as selected. Wires with a
 * missing, hidden, wrong-type or off-page end, and wires that miss the canvas, are left out.
 */
export function layoutWires(
  doc: BpDocument,
  parents: ParentIndex,
  pageId: Id,
  selection: readonly NodeId[],
  frame: FrameInfo,
  mode: PrototypeWires,
  measure?: TextMeasurer,
): WireLayout[] {
  if (mode === 'off') {
    return [];
  }
  if (mode === 'selection' && selection.length === 0) {
    return [];
  }
  const sources = sourcesOf(doc, pageId);
  if (sources.length === 0) {
    return [];
  }
  const picked = new Set(selection);
  const view = viewMatrix(frame.viewport);
  let roots: ReadonlySet<NodeId> | null = null;
  const pageRoots = (): ReadonlySet<NodeId> => (roots ??= pageRootSet(doc, pageId));
  const { dpr, cssWidth, cssHeight } = frame;
  const out: WireLayout[] = [];
  // Destinations are shared by many wires: their boxes are resolved once per frame.
  const targets = new Map<NodeId, { artboard: boolean; b: ReturnType<typeof ptsBounds> } | null>();
  for (const src of sources) {
    const selected = picked.has(src.id) || (src.rootIsArtboard && picked.has(src.rootId));
    if (mode === 'selection' && !selected) {
      continue;
    }
    const from = memberOf(doc, parents, pageRoots, pageId, src.id, view, measure);
    if (from === null) {
      continue;
    }
    const fb = ptsBounds(from.pts);
    const start = { x: fb.x1, y: (fb.y0 + fb.y1) / 2 };
    for (const item of src.items) {
      let to = targets.get(item.destinationId);
      if (to === undefined) {
        const m = memberOf(doc, parents, pageRoots, pageId, item.destinationId, view, measure);
        to = m === null ? null : { artboard: m.artboard, b: ptsBounds(m.pts) };
        targets.set(item.destinationId, to);
      }
      if (to === null || (item.action !== 'scrollTo' && !to.artboard)) {
        continue;
      }
      const tb = to.b;
      const landing =
        item.action === 'scrollTo' ? (tb.y0 + tb.y1) / 2 : tb.y0 + Math.min(WIRE_END_INSET, (tb.y1 - tb.y0) / 2);
      const tip = { x: roundTo(tb.x0, dpr), y: roundTo(landing, dpr) };
      const base = { x: tip.x - WIRE_ARROW_SIZE, y: tip.y };
      const curve = wireCurve(start, base);
      // The control points contain the curve; the arrow is within WIRE_ARROW_SIZE of the base.
      const [, c1, c2] = curve;
      const x0 = Math.min(start.x, c1.x, c2.x, tip.x);
      const x1 = Math.max(start.x, c1.x, c2.x, tip.x);
      const y0 = Math.min(start.y, c1.y, c2.y, tip.y);
      const y1 = Math.max(start.y, c1.y, c2.y, tip.y);
      if (
        !Number.isFinite(x0 + x1 + y0 + y1) ||
        x1 + WIRE_ARROW_SIZE < 0 ||
        y1 + WIRE_ARROW_SIZE < 0 ||
        x0 - WIRE_ARROW_SIZE > cssWidth ||
        y0 - WIRE_ARROW_SIZE > cssHeight
      ) {
        continue;
      }
      if (out.length >= MAX_WIRES_PER_FRAME) {
        return out;
      }
      const half = WIRE_ARROW_WIDTH / 2;
      out.push({
        sourceId: src.id,
        destinationId: item.destinationId,
        interactionId: item.interactionId,
        action: item.action,
        start,
        end: tip,
        points: flatten(curve),
        arrow: [tip.x, tip.y, base.x, base.y - half, base.x, base.y + half],
        selected,
        width: deviceWidth(selected ? WIRE_WIDTH_SELECTED : WIRE_WIDTH, dpr) / dpr,
      });
    }
  }
  return out;
}

const WIRE_RGBA = parseColor(WIRE_COLOR);
const WIRE_DIM_RGBA: RGBA = [WIRE_RGBA[0], WIRE_RGBA[1], WIRE_RGBA[2], WIRE_RGBA[3] * WIRE_ALPHA_DIM];
const DOT_FILL_RGBA = parseColor(WIRE_START_FILL);
const DOT_STROKE_RGBA = parseColor(WIRE_START_STROKE);

/**
 * Draws laid-out wires into an open overlay block (CSS px): not-selected wires first, then selected ones on top. Each
 * wire is its curve (one open stroked polygon), its arrow (one closed filled polygon) and, if selected, its start dot.
 */
export function drawWires(backend: DrawBackend, wires: readonly WireLayout[], dpr: number): void {
  for (const pass of [false, true]) {
    for (const w of wires) {
      if (w.selected !== pass) {
        continue;
      }
      const color = pass ? WIRE_RGBA : WIRE_DIM_RGBA;
      backend.drawOverlayPolygon(w.points, false, null, { color, width: w.width });
      backend.drawOverlayPolygon(w.arrow, true, color, null);
      if (pass) {
        backend.drawOverlayPolygon(wireStartDot(w.start), true, DOT_FILL_RGBA, {
          color: DOT_STROKE_RGBA,
          width: deviceWidth(WIRE_START_STROKE_WIDTH, dpr) / dpr,
        });
      }
    }
  }
}
