import type { BpDocument, Id, Matrix, NodeId } from '@bp/model';
import { geometryBox, getNode, type ParentIndex } from '../geometry/bounds';
import type { TextMeasurer } from '../geometry/outline';
import { multiply } from '../matrix';

// The view-independent half of the overlay (ADR 0008 §2): what a node resolves to on the page and its oriented box on
// screen. A leaf module shared by the selection chrome (`overlay.ts`) and the prototype wires (`wires.ts`).

/** Quad corners as x,y pairs: nw, ne, se, sw. */
export type Pts = readonly number[];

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

export interface Member {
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
