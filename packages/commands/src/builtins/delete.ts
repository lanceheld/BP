import {
  DOC_REF_FIELDS,
  isContainer,
  REF_FIELDS,
  type BpDocument,
  type Node,
  type NodeId,
  type NodeType,
  type PathSegment,
  type Ref,
  type RefCleanup,
} from '@bp/model';
import { original, type Draft } from 'immer';
import { CommandError } from '../command';
import { defineCommand } from '../registry';
import { ownNode } from '../selection';

export interface DeleteArgs {
  /** Nodes to delete, each with its subtree. Pages are not nodes (`not_found`). */
  ids: NodeId[];
}

declare module '../command' {
  interface CommandArgsMap {
    'node.delete': DeleteArgs;
  }
}

/**
 * Containers deleted once all their children are deleted (ADR 0011 §1 step 1). A boolean group
 * needs an operand and a repeat grid its template; XD doesn't keep empty groups. Artboards,
 * masters and instances stay when emptied.
 */
const CASCADE_WHEN_EMPTY: ReadonlySet<NodeType> = new Set<NodeType>([
  'booleanGroup',
  'repeatGrid',
  'group',
  'scrollGroup',
]);

type Parent = { kind: 'page'; index: number } | { kind: 'node'; id: NodeId };

/** Who holds a reference: the document itself or a node. Never a bare string, since `doc` is a valid node id. */
type Owner = { kind: 'doc' } | { kind: 'node'; id: NodeId };

/** A reference into a node, with who holds it and the policy of its table row. */
interface Incoming {
  owner: Owner;
  ref: Ref;
  policy: RefCleanup;
}

/** One O(n + refs) scan of the document: parents and every reference, by target. */
interface Index {
  parentOf: Map<NodeId, Parent>;
  /** Every {@link REF_FIELDS} / {@link DOC_REF_FIELDS} reference, by target (`sourceId` → its copies, ...). */
  refsTo: Map<NodeId, Incoming[]>;
}

const DOC_OWNER: Owner = { kind: 'doc' };

function buildIndex(doc: BpDocument): Index {
  const parentOf = new Map<NodeId, Parent>();
  const refsTo = new Map<NodeId, Incoming[]>();
  const addRef = (owner: Owner, ref: Ref, policy: RefCleanup) => {
    const list = refsTo.get(ref.id);
    if (list === undefined) {
      refsTo.set(ref.id, [{ owner, ref, policy }]);
    } else {
      list.push({ owner, ref, policy });
    }
  };
  doc.pages.forEach((page, index) => {
    for (const id of page.children) {
      parentOf.set(id, { kind: 'page', index });
    }
  });
  for (const key of Object.keys(doc.nodes)) {
    const node = doc.nodes[key] as Node;
    if (isContainer(node)) {
      const parent: Parent = { kind: 'node', id: key };
      for (const id of node.children) {
        parentOf.set(id, parent);
      }
    }
    let owner: Owner | undefined;
    for (const row of REF_FIELDS) {
      for (const ref of row.collect(node)) {
        owner ??= { kind: 'node', id: key };
        addRef(owner, ref, row.onDelete);
      }
    }
  }
  for (const row of DOC_REF_FIELDS) {
    for (const ref of row.collect(doc)) {
      addRef(DOC_OWNER, ref, row.onDelete);
    }
  }
  return { parentOf, refsTo };
}

/**
 * The closure `D` (ADR 0011 §1 step 1): the requested nodes and their subtrees, plus the owners of
 * `deleteOwner` references into `D` (master propagation), plus containers in
 * {@link CASCADE_WHEN_EMPTY} when their last remaining child joins `D` (a container that was
 * already empty is left alone); repeated until nothing changes.
 */
function closure(doc: BpDocument, requested: readonly NodeId[], { parentOf, refsTo }: Index): Set<NodeId> {
  const deleted = new Set<NodeId>();
  const remaining = new Map<NodeId, number>();
  const work: NodeId[] = [];
  const add = (id: NodeId) => {
    if (!deleted.has(id) && ownNode(doc.nodes, id)) {
      deleted.add(id);
      work.push(id);
    }
  };
  requested.forEach(add);
  while (work.length > 0) {
    const id = work.pop() as NodeId;
    const node = doc.nodes[id] as Node;
    if (isContainer(node)) {
      node.children.forEach(add);
    }
    for (const { owner, policy } of refsTo.get(id) ?? []) {
      if (policy.kind === 'deleteOwner' && owner.kind === 'node') {
        add(owner.id);
      }
    }
    const parent = parentOf.get(id);
    if (parent?.kind === 'node' && !deleted.has(parent.id)) {
      const container = doc.nodes[parent.id] as Node & { children: NodeId[] };
      const left = (remaining.get(parent.id) ?? container.children.length) - 1;
      remaining.set(parent.id, left);
      if (left === 0 && CASCADE_WHEN_EMPTY.has(container.type)) {
        add(parent.id);
      }
    }
  }
  return deleted;
}

/**
 * `inside_instance` (ADR 0011 §1 step 2): a requested node whose nearest instance is not in the
 * final closure `D`. Checked after the closure, before the draft is touched.
 */
function checkInsideInstance(
  doc: BpDocument,
  requested: readonly NodeId[],
  deleted: ReadonlySet<NodeId>,
  index: Index,
) {
  for (const id of requested) {
    for (let p = index.parentOf.get(id); p?.kind === 'node'; p = index.parentOf.get(p.id)) {
      if ((doc.nodes[p.id] as Node).type === 'symbolInstance') {
        if (!deleted.has(p.id)) {
          throw new CommandError(
            'inside_instance',
            `"${id}" is inside component instance "${p.id}"; edit the main component or delete the instance`,
          );
        }
        break;
      }
    }
  }
}

/** A `remove` cleanup: the key or array index `key` of the object at `container` (from `root`). */
interface Removal {
  root: Owner;
  container: PathSegment[];
  key: PathSegment;
  pruneEmpty: boolean;
}

/**
 * Applies the delete policies of {@link REF_FIELDS} and {@link DOC_REF_FIELDS} to every reference
 * into `deleted` held outside it (ADR 0011 §1 steps 2–3). `reject` rows throw before anything is
 * changed; `remove` rows are returned for {@link applyRemovals}. `deleteOwner` rows were handled by
 * {@link closure}, so their owners are all in `deleted`. O(references into `deleted`).
 */
function planCleanup(deleted: ReadonlySet<NodeId>, { refsTo }: Index): Removal[] {
  const removals: Removal[] = [];
  for (const id of deleted) {
    for (const { owner, ref, policy } of refsTo.get(id) ?? []) {
      if (owner.kind === 'node' && deleted.has(owner.id)) {
        continue;
      }
      if (policy.kind === 'reject') {
        throw new CommandError(
          policy.code,
          owner.kind === 'doc'
            ? `"${ref.id}" is still referenced by the document`
            : `"${ref.id}" is still used by "${owner.id}"; delete or detach its instances first`,
        );
      }
      if (policy.kind === 'remove') {
        const target = ref.path.slice(0, policy.depth);
        removals.push({
          root: owner,
          container: target.slice(0, -1),
          key: target[target.length - 1] as PathSegment,
          pruneEmpty: policy.pruneEmpty === true,
        });
      }
    }
  }
  return removals;
}

type Json = Record<PropertyKey, unknown> | unknown[];

function at(root: unknown, path: readonly PathSegment[]): Json {
  let value = root;
  for (const segment of path) {
    value = (value as Record<PropertyKey, unknown>)[segment];
  }
  return value as Json;
}

/**
 * Applies removals grouped by the array or object they hit. Arrays are rebuilt in one pass from the
 * original and assigned (one patch, no per-index shifting on the draft); object keys are deleted.
 * Then drops `pruneEmpty` containers left with no keys.
 */
function applyRemovals(draft: Draft<BpDocument>, doc: BpDocument, removals: readonly Removal[]): void {
  const groups = new Map<string, { removal: Removal; keys: Set<string> }>();
  for (const removal of removals) {
    const { root } = removal;
    const id = JSON.stringify([root.kind, root.kind === 'node' ? root.id : '', ...removal.container.map(String)]);
    const group = groups.get(id);
    if (group === undefined) {
      groups.set(id, { removal, keys: new Set([String(removal.key)]) });
    } else {
      group.keys.add(String(removal.key));
    }
  }
  for (const { removal, keys } of groups.values()) {
    const { root, container: path } = removal;
    const draftRoot = root.kind === 'doc' ? draft : draft.nodes[root.id];
    const originalRoot = root.kind === 'doc' ? doc : doc.nodes[root.id];
    const before = at(originalRoot, path);
    const parent = at(draftRoot, path.slice(0, -1)) as Record<PropertyKey, unknown>;
    const key = path[path.length - 1] as PathSegment;
    if (Array.isArray(before)) {
      parent[key] = before.filter((_, i) => !keys.has(String(i)));
      continue;
    }
    const container = at(draftRoot, path) as Record<PropertyKey, unknown>;
    for (const k of keys) {
      delete container[k];
    }
    if (removal.pruneEmpty && Object.keys(container).length === 0) {
      delete parent[key];
    }
  }
}

type StackParent = { children: NodeId[]; layout?: { stack?: { gaps?: number[] } } };

/**
 * Removes deleted children from every surviving parent. Each removed index `i` (highest first) also
 * removes `gaps[min(i, gaps.length - 1)]`, keeping `gaps.length === children - 1`. The new arrays
 * are built from the original and assigned, so a parent costs one pass and one patch per array.
 */
function unlink(draft: Draft<BpDocument>, doc: BpDocument, deleted: ReadonlySet<NodeId>, { parentOf }: Index): void {
  const parents = new Map<string, Parent>();
  for (const id of deleted) {
    const parent = parentOf.get(id);
    if (parent !== undefined && !(parent.kind === 'node' && deleted.has(parent.id))) {
      parents.set(parent.kind === 'page' ? `page:${parent.index}` : `node:${parent.id}`, parent);
    }
  }
  for (const parent of parents.values()) {
    const [before, target] =
      parent.kind === 'page'
        ? [doc.pages[parent.index] as StackParent, draft.pages[parent.index] as StackParent]
        : [doc.nodes[parent.id] as unknown as StackParent, draft.nodes[parent.id] as unknown as StackParent];
    target.children = before.children.filter((id) => !deleted.has(id));
    const gaps = before.layout?.stack?.gaps;
    if (gaps !== undefined && gaps.length > 0) {
      const kept = [...gaps]; // a plain array: splicing it is cheap, unlike a draft
      for (let i = before.children.length - 1; i >= 0 && kept.length > 0; i--) {
        if (deleted.has(before.children[i] as NodeId)) {
          kept.splice(Math.min(i, kept.length - 1), 1);
        }
      }
      (target.layout as { stack: { gaps?: number[] } }).stack.gaps = kept;
    }
  }
}

/**
 * Deletes nodes with their subtrees and cleans up every reference to them (ADR 0011 §1). Errors:
 * `not_found` (unknown id or a page id), `inside_instance` (a copy inside a surviving instance),
 * `master_in_use` (a main component that still has instances). Leaves nothing selected.
 */
export const nodeDelete = defineCommand<DeleteArgs>({
  type: 'node.delete',
  label: 'Delete',
  isArgs: (a): a is DeleteArgs =>
    typeof a === 'object' &&
    a !== null &&
    Array.isArray((a as { ids?: unknown }).ids) &&
    (a as { ids: unknown[] }).ids.length > 0 &&
    (a as { ids: unknown[] }).ids.every((id) => typeof id === 'string'),
  run(draft, { ids }, ctx) {
    const doc = original(draft) as BpDocument;
    const requested = [...new Set(ids)];
    for (const id of requested) {
      if (!ownNode(doc.nodes, id)) {
        throw new CommandError('not_found', `node "${id}" not found`);
      }
    }
    const index = buildIndex(doc);
    const deleted = closure(doc, requested, index);
    checkInsideInstance(doc, requested, deleted, index);
    const removals = planCleanup(deleted, index); // throws for `reject` rows, before any change
    applyRemovals(draft, doc, removals);
    unlink(draft, doc, deleted, index);
    for (const id of deleted) {
      delete draft.nodes[id];
    }
    ctx.setSelection({ ids: [] });
  },
});
