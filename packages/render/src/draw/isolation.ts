import type { BpDocument, Node, NodeId } from '@bp/model';

const MAX_DEPTH = 256;

/** Whether the node blends with what is below it (anything but `normal` and `passThrough`). */
export function blends(node: Node): boolean {
  return node.blendMode !== 'normal' && node.blendMode !== 'passThrough';
}

const cache = new WeakMap<BpDocument, ReadonlySet<NodeId>>();
const NONE: ReadonlySet<NodeId> = new Set();

function visit(doc: BpDocument, id: NodeId, out: Set<NodeId>, depth: number): boolean {
  const node = doc.nodes[id];
  if (node === undefined || depth > MAX_DEPTH) {
    return false;
  }
  let below = false;
  if ('children' in node) {
    for (const child of node.children) {
      // Visit every child: a short-circuit would leave later subtrees out of the set.
      if (visit(doc, child, out, depth + 1)) {
        below = true;
      }
    }
  }
  if (below && node.blendMode === 'normal' && 'children' in node) {
    out.add(id);
  }
  return below || blends(node);
}

/**
 * The containers (groups, artboards, ...) with `normal` blend that need an isolating layer, because a
 * descendant uses a real blend mode. Without it the descendant would blend with what lies below the container.
 * One O(n) pass per document object; documents with no blend mode at all take a fast path.
 */
export function isolatingContainers(doc: BpDocument): ReadonlySet<NodeId> {
  let set = cache.get(doc);
  if (set === undefined) {
    set = compute(doc);
    cache.set(doc, set);
  }
  return set;
}

function compute(doc: BpDocument): ReadonlySet<NodeId> {
  let any = false;
  for (const id in doc.nodes) {
    const node = doc.nodes[id];
    if (node !== undefined && blends(node)) {
      any = true;
      break;
    }
  }
  if (!any) {
    return NONE;
  }
  const out = new Set<NodeId>();
  for (const page of doc.pages) {
    for (const child of page.children) {
      visit(doc, child, out, 0);
    }
  }
  return out;
}
