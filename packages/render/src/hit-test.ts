import type { BpDocument, BooleanGroupNode, Id, Matrix, Node, NodeId } from '@bp/model';
import { getNode, boundsInSpace } from './geometry/bounds';
import { outlineDistances, pointInOutline } from './geometry/distance';
import { estimateTextSize, localOutline, type TextMeasurer } from './geometry/outline';
import { applyToPoint, invert, matrixScale } from './matrix';
import { clampZoom, type Point } from './viewport';

export const DEFAULT_HIT_TOLERANCE_PX = 3;

export interface HitOptions {
  /** The view zoom; the tolerance is `tolerancePx / zoom` in document units. */
  readonly zoom: number;
  readonly tolerancePx?: number;
  /** Also hit locked layers (a hover lock badge). Hidden layers are never hit. */
  readonly includeLocked?: boolean;
  readonly measureText?: TextMeasurer;
}

export interface HitResult {
  readonly id: NodeId;
  /** From the root (artboard or pasteboard object) down to `id`, both included. */
  readonly path: readonly NodeId[];
  readonly part: 'fill' | 'stroke' | 'background';
  readonly cell?: { readonly col: number; readonly row: number };
}

interface Ctx {
  readonly doc: BpDocument;
  readonly zoom: number;
  readonly tolDoc: number;
  readonly includeLocked: boolean;
  readonly measure: TextMeasurer;
}

/** Point in a node's coordinate space plus the accumulated uniform scale to page space. */
interface Local {
  readonly p: Point;
  readonly s: number;
}

type Part = 'fill' | 'stroke';

function toLocal(transform: Matrix, at: Local): Local | null {
  const inv = invert(transform);
  const k = matrixScale(transform);
  if (inv === null || !(k > 0)) {
    return null;
  }
  return { p: applyToPoint(inv, at.p), s: at.s * k };
}

function inRect(p: Point, x: number, y: number, w: number, h: number, pad = 0): boolean {
  return p.x >= x - pad && p.x <= x + w + pad && p.y >= y - pad && p.y <= y + h + pad;
}

function outlineOf(ctx: Ctx, node: Node, s: number) {
  return localOutline(node, 0.25 / (ctx.zoom * s), ctx.measure);
}

function isFilled(node: Node): boolean {
  switch (node.type) {
    case 'line':
      return false;
    case 'text':
    case 'image':
    case 'video':
    case 'lottie':
      return true;
    default:
      return 'fills' in node && node.fills.some((f) => f.visible);
  }
}

/** The mask child and the remaining children of a group, or no mask. */
function splitMask(node: Node): { mask: NodeId | undefined; rest: readonly NodeId[] } {
  if (node.type === 'group' && node.maskId !== undefined && node.children.includes(node.maskId)) {
    return { mask: node.maskId, rest: node.children.filter((c) => c !== node.maskId) };
  }
  return { mask: undefined, rest: 'children' in node ? node.children : [] };
}

/** Is the point strictly inside the fill area of `node` (local space), no tolerance and no stroke? */
function containsFill(ctx: Ctx, node: Node, at: Local): boolean {
  const { p, s } = at;
  switch (node.type) {
    case 'artboard':
    case 'repeatGrid':
      return inRect(p, 0, 0, node.width, node.height);
    case 'booleanGroup':
      return booleanContains(ctx, node, at);
    case 'line':
      return false;
    case 'group':
    case 'symbolMaster':
    case 'symbolInstance':
    case 'scrollGroup': {
      if (
        node.type === 'scrollGroup' &&
        !inRect(p, node.viewport.x, node.viewport.y, node.viewport.width, node.viewport.height)
      ) {
        return false;
      }
      const { mask, rest } = splitMask(node);
      if (mask !== undefined && !insideMask(ctx, mask, at)) {
        return false;
      }
      return rest.some((id) => childContains(ctx, id, at));
    }
    default: {
      const outline = outlineOf(ctx, node, s);
      return outline !== null && pointInOutline(outline, p.x, p.y, node.type === 'path' ? node.fillRule : 'nonzero');
    }
  }
}

function childContains(ctx: Ctx, id: NodeId, at: Local): boolean {
  const child = getNode(ctx.doc, id);
  if (child?.visible !== true) {
    return false;
  }
  const local = toLocal(child.transform, at);
  return local !== null && containsFill(ctx, child, local);
}

/** A mask is never painted, so its own `visible` and `locked` flags are ignored. */
function insideMask(ctx: Ctx, maskId: NodeId, at: Local): boolean {
  const mask = getNode(ctx.doc, maskId);
  if (mask === undefined) {
    return false;
  }
  const local = toLocal(mask.transform, at);
  return local !== null && containsFill(ctx, mask, local);
}

function booleanContains(ctx: Ctx, group: BooleanGroupNode, at: Local): boolean {
  const operands = group.children.filter((id) => getNode(ctx.doc, id)?.visible === true);
  const flags = operands.map((id) => childContains(ctx, id, at));
  switch (group.op) {
    case 'union':
      return flags.some(Boolean);
    case 'intersect':
      return flags.length > 0 && flags.every(Boolean);
    case 'subtract':
      return flags[0] === true && !flags.slice(1).some(Boolean);
    case 'exclude':
      return flags.filter(Boolean).length % 2 === 1;
  }
}

/** Distance to the nearest outline of a (container) node's operands, in the node's local units. */
function operandDistance(ctx: Ctx, node: Node, at: Local): number {
  if ('children' in node && node.type !== 'repeatGrid') {
    let best = Infinity;
    for (const id of node.children) {
      const child = getNode(ctx.doc, id);
      if (child?.visible !== true) {
        continue;
      }
      const local = toLocal(child.transform, at);
      if (local !== null) {
        best = Math.min(best, (operandDistance(ctx, child, local) * local.s) / at.s);
      }
    }
    return best;
  }
  const outline = outlineOf(ctx, node, at.s);
  return outline === null ? Infinity : outlineDistances(outline, at.p.x, at.p.y, 'round', 0).fill;
}

function strokeHit(inside: () => boolean, align: string, w: number, d: number, tol: number): boolean {
  if (align === 'center') {
    return d <= w / 2 + tol;
  }
  const isInside = inside();
  const bandSide = align === 'inside' ? isInside : !isInside;
  return bandSide ? d <= w + tol : d <= tol;
}

function hitLeaf(ctx: Ctx, node: Node, at: Local): Part | null {
  const outline = outlineOf(ctx, node, at.s);
  if (outline === null || outline.contours.length === 0) {
    return null;
  }
  const { p, s } = at;
  const tol = ctx.tolDoc / s;
  const rule = node.type === 'path' ? node.fillRule : 'nonzero';
  let cached: boolean | undefined;
  const inside = (): boolean => (cached ??= pointInOutline(outline, p.x, p.y, rule));
  const strokes = 'strokes' in node ? node.strokes.filter((st) => st.visible && st.width > 0) : [];
  for (const stroke of strokes) {
    const d = outlineDistances(outline, p.x, p.y, stroke.cap, tol);
    const w = stroke.width;
    if (d.open <= w / 2 + tol || strokeHit(inside, stroke.align, w, d.closed, tol)) {
      return 'stroke';
    }
  }
  if (isFilled(node) && (inside() || outlineDistances(outline, p.x, p.y, 'round', tol).fill <= tol)) {
    return 'fill';
  }
  return null;
}

function hitBooleanGroup(ctx: Ctx, node: BooleanGroupNode, at: Local): Part | null {
  const tol = ctx.tolDoc / at.s;
  const contains = (): boolean => booleanContains(ctx, node, at);
  const d = operandDistance(ctx, node, at);
  for (const stroke of node.strokes) {
    if (stroke.visible && stroke.width > 0 && strokeHit(contains, stroke.align, stroke.width, d, tol)) {
      return 'stroke';
    }
  }
  return node.fills.some((f) => f.visible) && contains() ? 'fill' : null;
}

function hitList(ctx: Ctx, ids: readonly NodeId[], at: Local, path: readonly NodeId[]): HitResult | null {
  for (let i = ids.length - 1; i >= 0; i -= 1) {
    const hit = hitChild(ctx, ids[i] as NodeId, at, path);
    if (hit !== null) {
      return hit;
    }
  }
  return null;
}

function hitChild(ctx: Ctx, id: NodeId, at: Local, path: readonly NodeId[]): HitResult | null {
  const node = getNode(ctx.doc, id);
  if (node === undefined || !node.visible || (node.locked && !ctx.includeLocked)) {
    return null;
  }
  const local = toLocal(node.transform, at);
  return local === null ? null : hitNode(ctx, node, local, path);
}

function hitRepeatGrid(
  ctx: Ctx,
  node: Node & { type: 'repeatGrid' },
  at: Local,
  path: readonly NodeId[],
): HitResult | null {
  const { p } = at;
  const tol = ctx.tolDoc / at.s;
  const templateId = node.children[0];
  const template = templateId === undefined ? undefined : getNode(ctx.doc, templateId);
  if (template === undefined || !inRect(p, 0, 0, node.width, node.height, tol)) {
    return null;
  }
  const box = boundsInSpace(ctx.doc, template, template.transform, ctx.measure);
  if (box === null) {
    return null;
  }
  const pitchX = box.width + node.colGap;
  const pitchY = box.height + node.rowGap;
  const axis = (v: number, origin: number, pitch: number, count: number): number[] => {
    const k = pitch > 0 ? Math.floor((v - origin) / pitch) : 0;
    return [k + 1, k].filter((c) => c >= 0 && c < count);
  };
  const cols = axis(p.x, box.x, pitchX, node.columns);
  const rows = axis(p.y, box.y, pitchY, node.rows);
  // Later cells are painted on top, so test them first.
  const cells = rows.flatMap((row) => cols.map((col) => ({ col, row }))).sort((a, b) => b.row - a.row || b.col - a.col);
  for (const { col, row } of cells) {
    const shifted: Local = { p: { x: p.x - col * pitchX, y: p.y - row * pitchY }, s: at.s };
    const hit = hitChild(ctx, template.id, shifted, path);
    if (hit !== null) {
      return { ...hit, cell: { col, row } };
    }
  }
  return null;
}

function hitNode(ctx: Ctx, node: Node, at: Local, parentPath: readonly NodeId[]): HitResult | null {
  const path = [...parentPath, node.id];
  const { p } = at;
  switch (node.type) {
    case 'group':
    case 'symbolMaster':
    case 'symbolInstance': {
      const { mask, rest } = splitMask(node);
      if (mask !== undefined && !insideMask(ctx, mask, at)) {
        return null;
      }
      return hitList(ctx, rest, at, path);
    }
    case 'artboard': {
      const inside = inRect(p, 0, 0, node.width, node.height);
      if (node.clipContent && !inside) {
        return null;
      }
      const hit = hitList(ctx, node.children, at, path);
      return hit ?? (inside ? { id: node.id, path, part: 'background' } : null);
    }
    case 'scrollGroup': {
      const v = node.viewport;
      return inRect(p, v.x, v.y, v.width, v.height) ? hitList(ctx, node.children, at, path) : null;
    }
    case 'repeatGrid':
      return hitRepeatGrid(ctx, node, at, path);
    case 'booleanGroup': {
      const part = hitBooleanGroup(ctx, node, at);
      return part === null ? null : { id: node.id, path, part };
    }
    default: {
      const part = hitLeaf(ctx, node, at);
      return part === null ? null : { id: node.id, path, part };
    }
  }
}

/**
 * The topmost node under `point` (document coordinates) on a page, or `null`. See ADR 0004 §4 for the rules
 * on strokes, tolerance, masks, locked and hidden layers, artboards, boolean groups and repeat grids.
 */
export function hitTest(doc: BpDocument, pageId: Id, point: Point, options: HitOptions): HitResult | null {
  const page = doc.pages.find((pg) => pg.id === pageId);
  if (page === undefined) {
    return null;
  }
  const zoom = clampZoom(options.zoom);
  const ctx: Ctx = {
    doc,
    zoom,
    tolDoc: (options.tolerancePx ?? DEFAULT_HIT_TOLERANCE_PX) / zoom,
    includeLocked: options.includeLocked ?? false,
    measure: options.measureText ?? estimateTextSize,
  };
  return hitList(ctx, page.children, { p: point, s: 1 }, []);
}
