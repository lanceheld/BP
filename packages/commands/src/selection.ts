import type { BpDocument, Id, NodeId } from '@bp/model';
import { isContainer } from '@bp/model';

export interface Selection {
  /** Active page. */
  readonly pageId: Id;
  /** Ordered by selection order, unique. */
  readonly ids: readonly NodeId[];
  /** Deep-select scope (double-click into a group); null = top level. */
  readonly focusedGroupId: NodeId | null;
}

/** Missing fields keep their current value. */
export type SelectionInput = Partial<Selection>;

/** Own-property node lookup: ids like `__proto__` or `constructor` never reach `Object.prototype`. */
export function ownNode<T>(nodes: Record<string, T>, id: string): T | undefined {
  return Object.hasOwn(nodes, id) ? nodes[id] : undefined;
}

/** `base` with the defined fields of `input` applied (an explicit `undefined` keeps the current value). */
export function mergeSelection(base: Selection, input: SelectionInput): Selection {
  return {
    pageId: input.pageId ?? base.pageId,
    ids: input.ids ?? base.ids,
    focusedGroupId: input.focusedGroupId === undefined ? base.focusedGroupId : input.focusedGroupId,
  };
}

export function emptySelection(doc: BpDocument): Selection {
  const first = doc.pages[0];
  return Object.freeze({
    pageId: first ? first.id : '',
    ids: Object.freeze([]) as readonly NodeId[],
    focusedGroupId: null,
  });
}

/** Ids of every node reachable from the page's roots. */
export function reachableOnPage(doc: BpDocument, pageId: Id): Set<NodeId> {
  const seen = new Set<NodeId>();
  const page = doc.pages.find((p) => p.id === pageId);
  const stack: NodeId[] = page ? [...page.children] : [];
  while (stack.length > 0) {
    const id = stack.pop() as NodeId;
    const node = ownNode(doc.nodes, id);
    if (!node || seen.has(id)) {
      continue;
    }
    seen.add(id);
    if (isContainer(node)) {
      stack.push(...node.children);
    }
  }
  return seen;
}

/** The page a node or page id belongs to, searching the active page first. */
export function findPageId(doc: BpDocument, id: string, preferred?: Id): Id | undefined {
  if (doc.pages.some((p) => p.id === id)) {
    return id;
  }
  const order = [...doc.pages].sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred));
  return order.find((p) => reachableOnPage(doc, p.id).has(id))?.id;
}

export function sameSelection(a: Selection, b: Selection): boolean {
  return (
    a.pageId === b.pageId &&
    a.focusedGroupId === b.focusedGroupId &&
    a.ids.length === b.ids.length &&
    a.ids.every((id, i) => id === b.ids[i])
  );
}

/**
 * Drops ids that are missing, duplicated or not on `pageId`; clears a focused group that is gone;
 * falls back to the first page when the page is gone. Returns `sel` itself when nothing changed.
 */
export function normalizeSelection(doc: BpDocument, sel: Selection): Selection {
  const pageId = doc.pages.some((p) => p.id === sel.pageId) ? sel.pageId : (doc.pages[0]?.id ?? sel.pageId);
  let ids: readonly NodeId[] = sel.ids;
  let focused = sel.focusedGroupId;
  if (ids.length > 0 || focused !== null) {
    const onPage = reachableOnPage(doc, pageId);
    ids = [...new Set(ids)].filter((id) => onPage.has(id));
    if (focused !== null && !onPage.has(focused)) {
      focused = null;
    }
  }
  if (sameSelection(sel, { pageId, ids, focusedGroupId: focused }) && Object.isFrozen(sel)) {
    return sel;
  }
  return Object.freeze({ pageId, ids: Object.freeze([...ids]), focusedGroupId: focused });
}
