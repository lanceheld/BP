import type { BpDocument, Id, Matrix, Node, NodeId } from '@bp/model';
import { boundsInSpace, getNode, repeatGridLayout } from '../geometry/bounds';
import { invert, multiply, transformRect, translate, type Rect } from '../matrix';
import { deviceMatrix, screenToDocument } from '../viewport';
import type { DrawBackend, FrameInfo, PaintSpec, ShapeSpec } from './backend';
import { leafGeometry, type LeafGeometry } from './geometry';
import { fillSpec, parseColor, strokeSpec } from './paint';
import { PASTEBOARD_COLOR } from './theme';

const MAX_DEPTH = 256;
const IDENTITY_M: Matrix = [1, 0, 0, 1, 0, 0];

interface Ctx {
  readonly backend: DrawBackend;
  readonly doc: BpDocument;
  /** The area on screen, in page coordinates, grown a little for antialiasing. */
  readonly visible: Rect;
}

/** Whether the axis-aligned box of `local` mapped through `world` misses the visible area (no allocation). */
function culled(ctx: Ctx, world: Matrix, local: Rect): boolean {
  const [a, b, c, d, e, f] = world;
  const x0 = local.x;
  const y0 = local.y;
  const x1 = x0 + local.width;
  const y1 = y0 + local.height;
  const xa = a * x0 + c * y0 + e;
  const xb = a * x1 + c * y0 + e;
  const xc = a * x1 + c * y1 + e;
  const xd = a * x0 + c * y1 + e;
  const ya = b * x0 + d * y0 + f;
  const yb = b * x1 + d * y0 + f;
  const yc = b * x1 + d * y1 + f;
  const yd = b * x0 + d * y1 + f;
  const v = ctx.visible;
  return (
    Math.max(xa, xb, xc, xd) < v.x ||
    Math.min(xa, xb, xc, xd) > v.x + v.width ||
    Math.max(ya, yb, yc, yd) < v.y ||
    Math.min(ya, yb, yc, yd) > v.y + v.height
  );
}

/** The mask child and the remaining children of a group, or no mask (same rule as hit testing). */
function splitMask(node: Node): { mask: NodeId | undefined; rest: readonly NodeId[] } {
  if (node.type === 'group' && node.maskId !== undefined && node.children.includes(node.maskId)) {
    return { mask: node.maskId, rest: node.children.filter((c) => c !== node.maskId) };
  }
  return { mask: undefined, rest: 'children' in node ? node.children : [] };
}

interface Step {
  readonly shape: ShapeSpec;
  readonly paint: PaintSpec;
  /** Set for inside and outside strokes: the shape clips the stroke first. */
  readonly clip?: 'intersect' | 'difference';
}

/** The draws of a leaf in paint order: fills, then strokes, each in array order. */
function leafSteps(node: Node, g: LeafGeometry, opacity: number): Step[] {
  const steps: Step[] = [];
  if (!('fills' in node) && !('strokes' in node)) {
    return steps;
  }
  if ('fills' in node && g.fill !== null) {
    for (const fill of node.fills) {
      const paint = fillSpec(fill, g.box, opacity);
      if (paint !== null) {
        steps.push({ shape: g.fill, paint });
      }
    }
  }
  if ('strokes' in node) {
    for (const stroke of node.strokes) {
      const w = stroke.width;
      if (g.open !== null) {
        const paint = strokeSpec(stroke, g.box, opacity, w);
        if (paint !== null) {
          steps.push({ shape: g.open, paint });
        }
      }
      if (g.closed !== null) {
        const aligned = stroke.align !== 'center';
        const paint = strokeSpec(stroke, g.box, opacity, aligned ? 2 * w : w);
        if (paint !== null) {
          steps.push({
            shape: g.closed,
            paint,
            ...(aligned ? { clip: stroke.align === 'inside' ? ('intersect' as const) : ('difference' as const) } : {}),
          });
        }
      }
    }
  }
  return steps;
}

interface LeafPlan {
  readonly steps: readonly Step[];
  /** Several paints at partial opacity: draw them in one layer instead of folding the opacity into each. */
  readonly layer: boolean;
}

const plans = new WeakMap<Node, LeafPlan>();

/** Nodes are immutable, so the plan is built once per node object. */
function planFor(node: Node, g: LeafGeometry): LeafPlan {
  let plan = plans.get(node);
  if (plan === undefined) {
    const folded = leafSteps(node, g, node.opacity);
    const layer = node.opacity < 1 && folded.length > 1;
    plan = { steps: layer ? leafSteps(node, g, 1) : folded, layer };
    plans.set(node, plan);
  }
  return plan;
}

function drawLeaf(ctx: Ctx, node: Node, world: Matrix): void {
  const g = leafGeometry(node);
  if (g === null || culled(ctx, world, g.paintBox)) {
    return;
  }
  const { steps, layer } = planFor(node, g);
  if (steps.length === 0) {
    return;
  }
  const { backend } = ctx;
  backend.save();
  backend.concat(node.transform);
  if (layer) {
    backend.saveLayer(node.opacity, g.paintBox);
  }
  for (const step of steps) {
    if (step.clip === undefined) {
      backend.drawShape(step.shape, step.paint);
    } else {
      backend.save();
      backend.clipShape(step.shape, step.clip);
      backend.drawShape(step.shape, step.paint);
      backend.restore();
    }
  }
  if (layer) {
    backend.restore();
  }
  backend.restore();
}

/** Clips to a mask node's geometry (its fill shape), or to its bounds when it has none. Runs under the mask's transform. */
function clipToMask(ctx: Ctx, mask: Node): void {
  const g = leafGeometry(mask);
  if (g?.fill != null) {
    ctx.backend.clipShape(g.fill, 'intersect');
    return;
  }
  const b = boundsInSpace(ctx.doc, mask, IDENTITY_M);
  ctx.backend.clipRect(b ?? { x: 0, y: 0, width: 0, height: 0 });
}

function drawChildren(ctx: Ctx, ids: readonly NodeId[], world: Matrix, depth: number): void {
  for (const id of ids) {
    drawNode(ctx, id, world, depth);
  }
}

/**
 * Runs `body` inside `save`/`concat(transform)`, in an opacity layer when the node is translucent.
 * `layerBounds` is the layer's local-space hint.
 */
function inContainer(ctx: Ctx, node: Node, layerBounds: Rect | null, body: () => void): void {
  const { backend } = ctx;
  backend.save();
  backend.concat(node.transform);
  const layer = node.opacity < 1;
  if (layer) {
    backend.saveLayer(node.opacity, layerBounds);
  }
  body();
  if (layer) {
    backend.restore();
  }
  backend.restore();
}

function drawGroup(ctx: Ctx, node: Node, world: Matrix, depth: number): void {
  const { mask, rest } = splitMask(node);
  inContainer(ctx, node, null, () => {
    if (mask !== undefined) {
      const maskNode = getNode(ctx.doc, mask);
      const inverse = maskNode === undefined ? null : invert(maskNode.transform);
      if (maskNode === undefined || inverse === null) {
        return;
      }
      ctx.backend.concat(maskNode.transform);
      clipToMask(ctx, maskNode);
      ctx.backend.concat(inverse);
    }
    drawChildren(ctx, rest, world, depth + 1);
  });
}

function drawArtboard(ctx: Ctx, node: Node & { type: 'artboard' }, world: Matrix, depth: number): void {
  const box = { x: 0, y: 0, width: node.width, height: node.height };
  // Without clipping, children may overflow the artboard, so only a clipping artboard is culled by its own rect.
  if (node.clipContent && culled(ctx, world, box)) {
    return;
  }
  inContainer(ctx, node, box, () => {
    const shape: ShapeSpec = { kind: 'rect', width: node.width, height: node.height, radii: [0, 0, 0, 0] };
    for (const fill of node.fills) {
      const paint = fillSpec(fill, box, 1);
      if (paint !== null) {
        ctx.backend.drawShape(shape, paint);
      }
    }
    if (node.clipContent) {
      ctx.backend.clipRect(box);
    }
    drawChildren(ctx, node.children, world, depth + 1);
  });
}

function drawScrollGroup(ctx: Ctx, node: Node & { type: 'scrollGroup' }, world: Matrix, depth: number): void {
  const v = node.viewport;
  if (culled(ctx, world, v)) {
    return;
  }
  inContainer(ctx, node, v, () => {
    ctx.backend.clipRect(v);
    drawChildren(ctx, node.children, world, depth + 1);
  });
}

/** The inclusive range of cells whose box can touch `[lo, hi]` along one axis. */
function cellRange(
  lo: number,
  hi: number,
  origin: number,
  size: number,
  pitch: number,
  count: number,
): [number, number] {
  if (!(pitch > 0)) {
    return [0, count - 1];
  }
  return [Math.max(0, Math.ceil((lo - origin - size) / pitch)), Math.min(count - 1, Math.floor((hi - origin) / pitch))];
}

function drawRepeatGrid(ctx: Ctx, node: Node & { type: 'repeatGrid' }, world: Matrix, depth: number): void {
  const box = { x: 0, y: 0, width: node.width, height: node.height };
  const templateId = node.children[0];
  const layout = repeatGridLayout(ctx.doc, node);
  const inverse = invert(world);
  if (templateId === undefined || layout === null || inverse === null || culled(ctx, world, box)) {
    return;
  }
  // The visible area in the grid's own space decides which cells to draw.
  const local = transformRect(inverse, ctx.visible);
  const [c0, c1] = cellRange(local.x, local.x + local.width, layout.x, layout.cellWidth, layout.pitchX, node.columns);
  const [r0, r1] = cellRange(local.y, local.y + local.height, layout.y, layout.cellHeight, layout.pitchY, node.rows);
  inContainer(ctx, node, box, () => {
    ctx.backend.clipRect(box);
    for (let row = r0; row <= r1; row += 1) {
      for (let col = c0; col <= c1; col += 1) {
        const shift = translate(col * layout.pitchX, row * layout.pitchY);
        ctx.backend.save();
        ctx.backend.concat(shift);
        drawNode(ctx, templateId, multiply(world, shift), depth + 1);
        ctx.backend.restore();
      }
    }
  });
}

function drawNode(ctx: Ctx, id: NodeId, parentWorld: Matrix, depth: number): void {
  const node = getNode(ctx.doc, id);
  if (node === undefined || !node.visible || depth > MAX_DEPTH || !(node.opacity > 0)) {
    return;
  }
  const world = multiply(parentWorld, node.transform);
  const det = world[0] * world[3] - world[1] * world[2];
  if (det === 0 || !Number.isFinite(det)) {
    return;
  }
  switch (node.type) {
    case 'group':
    case 'symbolMaster':
    case 'symbolInstance':
      drawGroup(ctx, node, world, depth);
      return;
    case 'artboard':
      drawArtboard(ctx, node, world, depth);
      return;
    case 'scrollGroup':
      drawScrollGroup(ctx, node, world, depth);
      return;
    case 'repeatGrid':
      drawRepeatGrid(ctx, node, world, depth);
      return;
    case 'booleanGroup':
    case 'text':
    case 'image':
    case 'video':
    case 'lottie':
      return;
    default:
      drawLeaf(ctx, node, world);
  }
}

/**
 * Draws one frame of a page: pasteboard, then the nodes bottom first. `doc` may be `null` (just the pasteboard).
 * See ADR 0005 §3 for the rules; slice 2 draws full frames with no effects or blend modes.
 */
export function drawScene(backend: DrawBackend, doc: BpDocument | null, pageId: Id, frame: FrameInfo): void {
  backend.clear(parseColor(PASTEBOARD_COLOR));
  const page = doc?.pages.find((p) => p.id === pageId);
  if (doc === null || page === undefined) {
    return;
  }
  const topLeft = screenToDocument(frame.viewport, { x: 0, y: 0 });
  const bottomRight = screenToDocument(frame.viewport, { x: frame.cssWidth, y: frame.cssHeight });
  const pad = 2 / frame.viewport.zoom;
  const visible: Rect = {
    x: topLeft.x - pad,
    y: topLeft.y - pad,
    width: bottomRight.x - topLeft.x + 2 * pad,
    height: bottomRight.y - topLeft.y + 2 * pad,
  };
  backend.save();
  backend.concat(deviceMatrix(frame.viewport, frame.dpr));
  drawChildren({ backend, doc, visible }, page.children, IDENTITY_M, 0);
  backend.restore();
}
