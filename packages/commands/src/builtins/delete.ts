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
 * Containers deleted once all their children are deleted (ADR 0011 §1 step 2). A boolean group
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

/** One O(n + refs) scan of the document: parents, child counts and `deleteOwner` back-references. */
interface Index {
  parentOf: Map<NodeId, Parent>;
  /** Owners of `deleteOwner` references, by target (`sourceId` → its copies). */
  ownersOf: Map<NodeId, NodeId[]>;
}

function buildIndex(doc: BpDocument): Index {
  const parentOf = new Map<NodeId, Parent>();
  const ownersOf = new Map<NodeId, NodeId[]>();
  doc.pages.forEach((page, index) => {
    for (const id of page.children) {
      parentOf.set(id, { kind: 'page', index });
    }
  });
  const ownerRows = REF_FIELDS.filter((row) => row.onDelete.kind === 'deleteOwner');
  for (const [key, node] of Object.entries(doc.nodes)) {
    if (isContainer(node)) {
      for (const id of node.children) {
        parentOf.set(id, { kind: 'node', id: key });
      }
    }
    for (const row of ownerRows) {
      for (const ref of row.collect(node)) {
        const owners = ownersOf.get(ref.id);
        if (owners === undefined) {
          ownersOf.set(ref.id, [key]);
        } else {
          owners.push(key);
        }
      }
    }
  }
  return { parentOf, ownersOf };
}

/**
 * The closure `D` (ADR 0011 §1 step 2): the requested nodes and their subtrees, plus the owners of
 * `deleteOwner` references into `D` (master propagation), plus containers in
 * {@link CASCADE_WHEN_EMPTY} once every child is in `D`; repeated until nothing changes.
 */
function closure(doc: BpDocument, requested: readonly NodeId[], { parentOf, ownersOf }: Index): Set<NodeId> {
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
    ownersOf.get(id)?.forEach(add);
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

/** `inside_instance` (ADR 0011 §1 step 1): a requested node whose nearest instance survives. */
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
  root: 'doc' | NodeId;
  container: PathSegment[];
  key: PathSegment;
  pruneEmpty: boolean;
}

/**
 * Applies the delete policies of {@link REF_FIELDS} and {@link DOC_REF_FIELDS} to every reference
 * into `deleted` held outside it (ADR 0011 §1 steps 3–4). `reject` rows throw before anything is
 * changed; `remove` rows are returned for {@link applyRemovals}. `deleteOwner` rows were handled by
 * {@link closure}, so their owners are all in `deleted`.
 */
function planCleanup(doc: BpDocument, deleted: ReadonlySet<NodeId>): Removal[] {
  const removals: Removal[] = [];
  const plan = (root: Removal['root'], ref: Ref, policy: RefCleanup) => {
    if (!deleted.has(ref.id)) {
      return;
    }
    switch (policy.kind) {
      case 'reject':
        throw new CommandError(
          policy.code,
          root === 'doc'
            ? `"${ref.id}" is still referenced by the document`
            : `"${ref.id}" is still used by "${root}"; delete or detach its instances first`,
        );
      case 'remove': {
        const target = ref.path.slice(0, policy.depth);
        removals.push({
          root,
          container: target.slice(0, -1),
          key: target[target.length - 1] as PathSegment,
          pruneEmpty: policy.pruneEmpty === true,
        });
        return;
      }
      case 'deleteOwner':
        return; // unreachable for an owner outside `deleted`: the closure added it
    }
  };
  for (const [key, node] of Object.entries(doc.nodes)) {
    if (!deleted.has(key)) {
      for (const row of REF_FIELDS) {
        for (const ref of row.collect(node)) {
          plan(key, ref, row.onDelete);
        }
      }
    }
  }
  for (const row of DOC_REF_FIELDS) {
    for (const ref of row.collect(doc)) {
      plan('doc', ref, row.onDelete);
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
 * Applies removals grouped by the array or object they hit; array elements go from the highest
 * index down so the others stay valid. Then drops `pruneEmpty` containers left with no keys.
 */
function applyRemovals(draft: Draft<BpDocument>, removals: readonly Removal[]): void {
  const groups = new Map<string, { removal: Removal; keys: Set<PathSegment> }>();
  for (const removal of removals) {
    const id = JSON.stringify([removal.root, ...removal.container.map(String)]);
    const group = groups.get(id);
    if (group === undefined) {
      groups.set(id, { removal, keys: new Set([removal.key]) });
    } else {
      group.keys.add(removal.key);
    }
  }
  for (const { removal, keys } of groups.values()) {
    const rootValue = removal.root === 'doc' ? draft : draft.nodes[removal.root];
    const container = at(rootValue, removal.container);
    if (Array.isArray(container)) {
      for (const i of [...keys].map(Number).sort((a, b) => b - a)) {
        container.splice(i, 1);
      }
      continue;
    }
    for (const key of keys) {
      delete container[key];
    }
    if (removal.pruneEmpty && Object.keys(container).length === 0) {
      const parent = at(rootValue, removal.container.slice(0, -1)) as Record<PropertyKey, unknown>;
      delete parent[removal.container[removal.container.length - 1] as PathSegment];
    }
  }
}

type StackParent = { children: NodeId[]; layout?: { stack?: { gaps?: number[] } } };

/**
 * Removes deleted children from every surviving parent, from the highest index down. Each removed
 * index `i` also removes `gaps[min(i, gaps.length - 1)]`, keeping `gaps.length === children - 1`.
 */
function unlink(draft: Draft<BpDocument>, deleted: ReadonlySet<NodeId>, { parentOf }: Index): void {
  const parents = new Map<string, Parent>();
  for (const id of deleted) {
    const parent = parentOf.get(id);
    if (parent !== undefined && !(parent.kind === 'node' && deleted.has(parent.id))) {
      parents.set(parent.kind === 'page' ? `page:${parent.index}` : `node:${parent.id}`, parent);
    }
  }
  for (const parent of parents.values()) {
    const target: StackParent =
      parent.kind === 'page'
        ? (draft.pages[parent.index] as StackParent)
        : (draft.nodes[parent.id] as unknown as StackParent);
    const { children } = target;
    const gaps = target.layout?.stack?.gaps;
    for (let i = children.length - 1; i >= 0; i--) {
      if (deleted.has(children[i] as NodeId)) {
        children.splice(i, 1);
        if (gaps !== undefined && gaps.length > 0) {
          gaps.splice(Math.min(i, gaps.length - 1), 1);
        }
      }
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
    const removals = planCleanup(doc, deleted); // throws for `reject` rows, before any change
    applyRemovals(draft, removals);
    unlink(draft, deleted, index);
    for (const id of deleted) {
      delete draft.nodes[id];
    }
    ctx.setSelection({ ids: [] });
  },
});
