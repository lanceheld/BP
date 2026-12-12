import { IDENTITY, type BpDocument, type Matrix, type Node, type NodeId, type Stroke } from '@bp/model';
import { matrixScale, multiply, transformRect, unionRect, type Rect } from '../matrix';
import { estimateTextSize, localOutline, type TextMeasurer } from './outline';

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

/** How far strokes reach beyond the geometry, in local units. `forceCenter` is for open contours. */
export function strokeExtent(node: Node, forceCenter: boolean): number {
  let extent = 0;
  for (const stroke of visibleStrokes(node)) {
    const w = stroke.width;
    if (node.type === 'line') {
      extent = Math.max(extent, stroke.cap === 'square' ? (w / 2) * Math.SQRT2 : w / 2);
    } else if (forceCenter || stroke.align === 'center') {
      extent = Math.max(extent, w / 2);
    } else if (stroke.align === 'outside') {
      extent = Math.max(extent, w);
    }
  }
  return extent;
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
      return union === null ? null : expand(union, strokeExtent(node, false) * s);
    }
    default: {
      const outline = localOutline(node, 0.1 / (s > 0 ? s : 1), measure);
      if (outline === null) {
        return null;
      }
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      let hasOpen = false;
      for (const contour of outline.contours) {
        hasOpen ||= !contour.closed;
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
      return expand({ x: minX, y: minY, width: maxX - minX, height: maxY - minY }, strokeExtent(node, hasOpen) * s);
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
