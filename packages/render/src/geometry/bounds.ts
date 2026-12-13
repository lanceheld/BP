import { IDENTITY, type BpDocument, type Matrix, type Node, type NodeId, type Stroke } from '@bp/model';
import { matrixScale, multiply, transformRect, unionRect, type Rect } from '../matrix';
import { estimateTextSize, localOutline, type Outline, type TextMeasurer } from './outline';

/** Maps each node reachable from a page to its parent id (`null` for page roots). */
export type ParentIndex = ReadonlyMap<NodeId, NodeId | null>;

export function getNode(doc: BpDocument, id: NodeId): Node | undefined {
  return Object.hasOwn(doc.nodes, id) ? doc.nodes[id] : undefined;
}

/** Maps every node reachable from a page to its parent (`null` for page roots). O(n). */
export function buildParentIndex(doc: BpDocument): ParentIndex {
  const parents = new Map<NodeId, NodeId | null>();
  for (const page of doc.pages) {
    const stack: [NodeId, NodeId | null][] = page.children.map((id) => [id, null]);
    while (stack.length > 0) {
      const [id, parent] = stack.pop() as [NodeId, NodeId | null];
      const node = getNode(doc, id);
      if (node === undefined || parents.has(id)) {
        continue;
      }
      parents.set(id, parent);
      if ('children' in node) {
        for (const child of node.children) {
          stack.push([child, id]);
        }
      }
    }
  }
  return parents;
}

/** The node's transform to page coordinates: `parentWorld · node.transform`, composed from the root down. */
export function worldTransform(doc: BpDocument, parents: ParentIndex, id: NodeId): Matrix {
  const chain: Matrix[] = [];
  const seen = new Set<NodeId>();
  let cur: NodeId | null | undefined = id;
  while (cur !== null && cur !== undefined && !seen.has(cur)) {
    seen.add(cur);
    const node = getNode(doc, cur);
    if (node === undefined) {
      break;
    }
    chain.push(node.transform);
    cur = parents.get(cur);
  }
  let m: Matrix = IDENTITY;
  for (let i = chain.length - 1; i >= 0; i -= 1) {
    m = multiply(m, chain[i] as Matrix);
  }
  return m;
}

function visibleStrokes(node: Node): Stroke[] {
  return 'strokes' in node ? node.strokes.filter((s) => s.visible && s.width > 0) : [];
}

const extents = new WeakMap<Node, number>();

/**
 * How far visible strokes reach beyond the geometry, in local units, per contour: closed contours use each
 * stroke's alignment, open contours (and lines) are centered and a `square` cap reaches `w/2·√2`. With no
 * outline (boolean groups) every contour counts as closed.
 */
export function strokeExtent(node: Node, outline: Outline | null): number {
  const cached = extents.get(node);
  if (cached !== undefined) {
    return cached;
  }
  const extent = computeExtent(node, outline);
  extents.set(node, extent);
  return extent;
}

function computeExtent(node: Node, outline: Outline | null): number {
  const strokes = visibleStrokes(node);
  if (strokes.length === 0) {
    return 0;
  }
  const hasClosed = outline === null || outline.contours.some((c) => c.closed);
  const hasOpen = outline !== null && outline.contours.some((c) => !c.closed);
  let extent = 0;
  for (const stroke of strokes) {
    const w = stroke.width;
    if (hasClosed) {
      extent = Math.max(extent, stroke.align === 'center' ? w / 2 : stroke.align === 'outside' ? w : 0);
    }
    if (hasOpen) {
      extent = Math.max(extent, stroke.cap === 'square' ? (w / 2) * Math.SQRT2 : w / 2);
    }
  }
  return extent;
}

export interface Box {
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

const boxes = new WeakMap<Outline, Box | null>();

/** The axis-aligned box of an outline's points (no stroke), cached per outline object; `null` when empty. */
export function outlineBox(outline: Outline): Box | null {
  if (boxes.has(outline)) {
    return boxes.get(outline) ?? null;
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const contour of outline.contours) {
    const p = contour.points;
    for (let i = 0; i + 1 < p.length; i += 2) {
      const x = p[i] as number;
      const y = p[i + 1] as number;
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
  const box = minX === Infinity ? null : { minX, minY, maxX, maxY };
  boxes.set(outline, box);
  return box;
}

/** Flattened bounds can sit this far (target-space units) inside the true curve extent. */
export const BOUNDS_FLATTEN_TOLERANCE = 0.1;

function isCurved(node: Node): boolean {
  switch (node.type) {
    case 'ellipse':
      return true;
    case 'rectangle':
      return node.cornerRadius.some((r) => r > 0);
    case 'path':
      return /[CQ]/.test(node.d);
    default:
      return false;
  }
}

function expand(r: Rect, e: number): Rect {
  return e === 0 ? r : { x: r.x - e, y: r.y - e, width: r.width + 2 * e, height: r.height + 2 * e };
}

function rectIn(m: Matrix, x: number, y: number, width: number, height: number): Rect {
  return transformRect(m, { x, y, width, height });
}

/**
 * Bounds of `node` mapped through `m` (node local space to the target space); `node.transform` is the
 * caller's business. Geometry plus stroke extent, no effects.
 */
export function boundsInSpace(
  doc: BpDocument,
  node: Node,
  m: Matrix,
  measure: TextMeasurer = estimateTextSize,
  depth = 0,
): Rect | null {
  if (depth > 256) {
    return null;
  }
  const s = matrixScale(m);
  const childBounds = (id: NodeId): Rect | null => {
    const child = getNode(doc, id);
    return child === undefined ? null : boundsInSpace(doc, child, multiply(m, child.transform), measure, depth + 1);
  };
  const unionChildren = (ids: readonly NodeId[]): Rect | null =>
    ids.reduce<Rect | null>((acc, id) => {
      const child = getNode(doc, id);
      return child?.visible === true ? unionRect(acc, childBounds(id)) : acc;
    }, null);
  switch (node.type) {
    case 'artboard':
    case 'repeatGrid':
      return rectIn(m, 0, 0, node.width, node.height);
    case 'scrollGroup':
      return rectIn(m, node.viewport.x, node.viewport.y, node.viewport.width, node.viewport.height);
    case 'group': {
      if (node.maskId !== undefined && node.children.includes(node.maskId)) {
        return childBounds(node.maskId);
      }
      return unionChildren(node.children);
    }
    case 'symbolMaster':
    case 'symbolInstance':
      return unionChildren(node.children);
    case 'booleanGroup': {
      const union = unionChildren(node.children);
      return union === null ? null : expand(union, strokeExtent(node, null) * s);
    }
    default: {
      const outline = localOutline(node, BOUNDS_FLATTEN_TOLERANCE / (s > 0 ? s : 1), measure);
      if (outline === null) {
        return null;
      }
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const contour of outline.contours) {
        const p = contour.points;
        for (let i = 0; i + 1 < p.length; i += 2) {
          const x = p[i] as number;
          const y = p[i + 1] as number;
          const wx = m[0] * x + m[2] * y + m[4];
          const wy = m[1] * x + m[3] * y + m[5];
          minX = Math.min(minX, wx);
          maxX = Math.max(maxX, wx);
          minY = Math.min(minY, wy);
          maxY = Math.max(maxY, wy);
        }
      }
      if (minX === Infinity) {
        return null;
      }
      const pad = strokeExtent(node, outline) * s + (isCurved(node) ? BOUNDS_FLATTEN_TOLERANCE : 0);
      return expand({ x: minX, y: minY, width: maxX - minX, height: maxY - minY }, pad);
    }
  }
}

/** Bounds in the node's own local space (its `transform` is not applied), including stroke extent. */
export function localBounds(doc: BpDocument, id: NodeId, measure?: TextMeasurer): Rect | null {
  const node = getNode(doc, id);
  return node === undefined ? null : boundsInSpace(doc, node, IDENTITY, measure);
}

/** Bounds in page coordinates: the flattened outline through the world matrix (tight for rotated ellipses). */
export function worldBounds(doc: BpDocument, parents: ParentIndex, id: NodeId, measure?: TextMeasurer): Rect | null {
  const node = getNode(doc, id);
  return node === undefined ? null : boundsInSpace(doc, node, worldTransform(doc, parents, id), measure);
}

/** Where a repeat grid's cells go: the template's geometry bounds (stroke included) and the cell pitch. */
export interface RepeatGridLayout {
  /** Template bounds in the grid's local space: the first cell's box. */
  readonly x: number;
  readonly y: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  /** `cellWidth + colGap`, `cellHeight + rowGap`. */
  readonly pitchX: number;
  readonly pitchY: number;
}

/**
 * The cell layout of a repeat grid, shared by hit testing and drawing. Cell `(col, row)` is the template
 * shifted by `(col·pitchX, row·pitchY)`; cells paint in row-major order, so later cells are on top.
 * `null` when the grid has no template or the template has no geometry.
 */
export function repeatGridLayout(
  doc: BpDocument,
  grid: Node & { type: 'repeatGrid' },
  measure?: TextMeasurer,
): RepeatGridLayout | null {
  const templateId = grid.children[0];
  const template = templateId === undefined ? undefined : getNode(doc, templateId);
  const box = template === undefined ? null : boundsInSpace(doc, template, template.transform, measure);
  if (box === null) {
    return null;
  }
  return {
    x: box.x,
    y: box.y,
    cellWidth: box.width,
    cellHeight: box.height,
    pitchX: box.width + grid.colGap,
    pitchY: box.height + grid.rowGap,
  };
}

const leafBoxes = new WeakMap<Node, Rect | null>();

function boxOfOutline(node: Node, measure: TextMeasurer): Rect | null {
  const outline = localOutline(node, BOUNDS_FLATTEN_TOLERANCE, measure);
  const box = outline === null ? null : outlineBox(outline);
  return box === null ? null : { x: box.minX, y: box.minY, width: box.maxX - box.minX, height: box.maxY - box.minY };
}

function geometryBoxOf(doc: BpDocument, node: Node, measure: TextMeasurer, depth: number): Rect | null {
  if (depth > 256) {
    return null;
  }
  const unionChildren = (ids: readonly NodeId[]): Rect | null =>
    ids.reduce<Rect | null>((acc, id) => {
      const child = getNode(doc, id);
      if (child?.visible !== true) {
        return acc;
      }
      const box = geometryBoxOf(doc, child, measure, depth + 1);
      return unionRect(acc, box === null ? null : transformRect(child.transform, box));
    }, null);
  switch (node.type) {
    case 'artboard':
    case 'repeatGrid':
      return { x: 0, y: 0, width: node.width, height: node.height };
    case 'rectangle':
    case 'ellipse':
      return { x: 0, y: 0, width: node.width, height: node.height };
    case 'scrollGroup':
      return { ...node.viewport };
    case 'group': {
      if (node.maskId !== undefined && node.children.includes(node.maskId)) {
        const mask = getNode(doc, node.maskId);
        const box = mask === undefined ? null : geometryBoxOf(doc, mask, measure, depth + 1);
        return mask === undefined || box === null ? null : transformRect(mask.transform, box);
      }
      return unionChildren(node.children);
    }
    case 'booleanGroup':
    case 'symbolMaster':
    case 'symbolInstance':
      return unionChildren(node.children);
    case 'text':
      // The measurer may change, so text isn't cached.
      return boxOfOutline(node, measure);
    default: {
      if (leafBoxes.has(node)) {
        return leafBoxes.get(node) ?? null;
      }
      const box = boxOfOutline(node, measure);
      leafBoxes.set(node, box);
      return box;
    }
  }
}

/**
 * The geometric box of a node in its own local space (`transform` not applied), with no stroke extent, as the
 * inspector's W/H shows it (ADR 0008 §2). Rectangles, ellipses, artboards and repeat grids are exactly
 * `(0, 0, w, h)`; paths, polygons and lines the outline's box; text the measured box; scroll groups their viewport;
 * groups and the like the union of their visible children's boxes through each child's transform. `null` for a
 * missing node or an empty container. Leaf results are cached per node object.
 */
export function geometryBox(doc: BpDocument, id: NodeId, measure: TextMeasurer = estimateTextSize): Rect | null {
  const node = getNode(doc, id);
  return node === undefined ? null : geometryBoxOf(doc, node, measure, 0);
}
