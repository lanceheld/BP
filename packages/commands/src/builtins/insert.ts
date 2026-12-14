import {
  checkInserted,
  isContainer,
  NodeSchema,
  REF_FIELDS,
  RESOURCE_FIELDS,
  type BpDocument,
  type ParentLookup,
  type CheckContext,
  type Id,
  type Node,
  type NodeId,
} from '@bp/model';
import { current, isDraft, type Draft } from 'immer';
import { CommandError } from '../command';
import { defineCommand, type CommandContext } from '../registry';
import { ownNode } from '../selection';

export interface InsertArgs {
  /** A node (container) or a page. */
  parentId: NodeId | Id;
  /** Defaults to the end (top of the z-order). */
  index?: number;
  /** The root of the inserted subtree. */
  node: Node;
  /**
   * Every other node of the subtree, in any order (ADR 0011 §3). Each must be reached from `node`
   * through `children`. Omit it (or pass `[]`) to insert a single node or an empty container.
   */
  descendants?: Node[];
}

declare module '../command' {
  interface CommandArgsMap {
    'node.insert': InsertArgs;
  }
}

/** {@link REF_FIELDS} rows whose keys are override targets: they must point inside the subtree. */
const OVERRIDE_ROWS: ReadonlySet<string> = new Set(['states', 'overridden', 'overrides']);

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

function fail(code: string, message: string): never {
  throw new CommandError(code, message);
}

type Container = Node & { children: NodeId[] };
type StackParent = { children: NodeId[]; layout?: { stack?: { spacing: number; gaps?: number[] } } };

/**
 * §3 step 1: ids are new, not prototype keys, and unique within the subtree; interaction ids are
 * unique within the subtree and the document. Returns the subtree by id.
 */
function checkIds(doc: BpDocument, nodes: readonly Node[]): Map<NodeId, Node> {
  const subtree = new Map<NodeId, Node>();
  for (const node of nodes) {
    if (ownNode(doc.nodes, node.id)) {
      fail('duplicate_id', `node "${node.id}" already exists`);
    }
    if (node.id in doc.nodes) {
      fail('invalid_args', `"${node.id}" is a reserved id`);
    }
    if (subtree.has(node.id)) {
      fail('duplicate_id', `node "${node.id}" is given more than once`);
    }
    subtree.set(node.id, node);
  }
  const interactions = new Set<string>();
  for (const node of nodes) {
    for (const { id } of node.interactions ?? []) {
      if (interactions.has(id)) {
        fail('duplicate_id', `interaction id "${id}" is used more than once`);
      }
      interactions.add(id);
    }
  }
  if (interactions.size > 0) {
    for (const key of Object.keys(doc.nodes)) {
      for (const { id } of (doc.nodes[key] as Node).interactions ?? []) {
        if (interactions.has(id)) {
          fail('duplicate_id', `interaction id "${id}" is already used by "${key}"`);
        }
      }
    }
  }
  return subtree;
}

/**
 * §3 step 2: `children` from the root reach every descendant exactly once and only subtree
 * nodes; artboards only as the root.
 */
function checkShape(doc: BpDocument, root: Node, subtree: ReadonlyMap<NodeId, Node>): void {
  const visited = new Set<NodeId>([root.id]);
  const stack: Node[] = [root];
  while (stack.length > 0) {
    const node = stack.pop() as Node;
    if (!isContainer(node)) {
      continue;
    }
    for (const id of node.children) {
      const child = subtree.get(id);
      if (child === undefined) {
        fail(
          ownNode(doc.nodes, id) ? 'multiple_parents' : 'dangling_ref',
          ownNode(doc.nodes, id)
            ? `"${node.id}" lists "${id}", which is already in the document`
            : `child "${id}" of "${node.id}" is not in the inserted subtree`,
        );
      }
      if (visited.has(id)) {
        fail('multiple_parents', `"${id}" is listed more than once in the inserted subtree`);
      }
      if ((child as Node).type === 'artboard') {
        fail('artboard_not_root', `artboard "${id}" must be a page root, not inside "${node.id}"`);
      }
      visited.add(id);
      stack.push(child as Node);
    }
  }
  for (const id of subtree.keys()) {
    if (!visited.has(id)) {
      fail('orphan', `"${id}" is not reached from the inserted root "${root.id}"`);
    }
  }
}

/**
 * §3 step 3: every {@link REF_FIELDS} target is in the subtree or the document, with an allowed
 * type; override keys point inside the subtree; every {@link RESOURCE_FIELDS} entry exists with
 * the right kind.
 */
function checkRefs(doc: BpDocument, subtree: ReadonlyMap<NodeId, Node>): void {
  const lookup = (id: string): Node | undefined => subtree.get(id) ?? ownNode(doc.nodes, id);
  const unavailable = (): never => {
    throw new Error('insert: only hasNode/nodeAt are available before the subtree is placed');
  };
  // Resource rows only look nodes up; the tree queries need the placed subtree (step 5).
  const lookupContext: CheckContext = {
    hasNode: (id) => lookup(id) !== undefined,
    nodeAt: (id) => lookup(id) as Node,
    reached: unavailable,
    isDescendant: unavailable,
    nearest: unavailable,
  };
  for (const node of subtree.values()) {
    for (const row of REF_FIELDS) {
      for (const ref of row.collect(node)) {
        const target = lookup(ref.id);
        if (target === undefined) {
          fail('dangling_ref', `"${node.id}" refers to "${ref.id}", which does not exist`);
        }
        if (ref.allowed && !ref.allowed.includes((target as Node).type)) {
          fail(
            'wrong_ref_type',
            `"${node.id}" needs ${ref.allowed.join(' or ')} at ${row.field}, but "${ref.id}" is ${(target as Node).type}`,
          );
        }
        if (OVERRIDE_ROWS.has(row.field) && !subtree.has(ref.id)) {
          fail('override_target_outside', `override target "${ref.id}" of "${node.id}" is not in the inserted subtree`);
        }
      }
    }
    for (const row of RESOURCE_FIELDS) {
      for (const ref of row.collect(node, lookupContext)) {
        const resource = Object.hasOwn(doc.resources, ref.id) ? doc.resources[ref.id] : undefined;
        if (resource === undefined) {
          fail('missing_resource', `resource "${ref.id}" of "${node.id}" does not exist`);
        }
        if (ref.kind !== undefined && resource?.kind !== ref.kind) {
          fail('wrong_resource_kind', `"${node.id}" needs ${ref.kind} resource "${ref.id}", not ${resource?.kind}`);
        }
      }
    }
  }
}

/** Parent lookups answered by a search before {@link Parents} scans the whole document. */
const TARGETED_LOOKUPS = 8;

/**
 * Each listed node's parent (page roots: `null`), filled lazily. Page roots, the inserted subtree
 * and the subtrees of masters the subtree instantiates ({@link seedSubtree}) are known up front.
 * Other lookups search the containers top-down, one depth level at a time (native `includes`),
 * so a node near the page roots, like most parents and masters, is found after reading only the
 * levels above it; levels are kept for later lookups. After {@link TARGETED_LOOKUPS} searches,
 * every level is read once and every parent recorded (O(n)). The document was valid before the
 * insert, so every node has one parent and this is the map {@link checkInserted} would build.
 */
class Parents implements ParentLookup {
  private readonly known = new Map<NodeId, NodeId | null>();
  /** Containers by depth: page roots first. Grown on demand; empty last level = done. */
  private readonly levels: Container[][] = [];
  private lookups = 0;
  private scanned = false;

  constructor(private readonly doc: BpDocument) {
    const roots: Container[] = [];
    for (const page of doc.pages) {
      for (const id of page.children) {
        this.known.set(id, null);
        const node = ownNode(doc.nodes, id);
        if (node !== undefined && isContainer(node)) {
          roots.push(node);
        }
      }
    }
    this.levels.push(roots);
  }

  get(id: NodeId): NodeId | null | undefined {
    const parent = this.known.get(id);
    if (parent !== undefined || this.scanned) {
      return parent;
    }
    if (++this.lookups > TARGETED_LOOKUPS) {
      this.scanned = true;
      for (let depth = 0; this.level(depth) !== undefined; depth++) {
        for (const container of this.level(depth) as Container[]) {
          for (const child of container.children) {
            if (!this.known.has(child)) {
              this.known.set(child, container.id);
            }
          }
        }
      }
      return this.known.get(id);
    }
    for (let depth = 0; this.level(depth) !== undefined; depth++) {
      const found = (this.level(depth) as Container[]).find((container) => container.children.includes(id));
      if (found !== undefined) {
        this.known.set(id, found.id);
        return found.id;
      }
    }
    return undefined;
  }

  /** The containers at `depth` (computed from the level above), or undefined below the deepest. */
  private level(depth: number): Container[] | undefined {
    while (this.levels.length <= depth) {
      const above = this.levels[this.levels.length - 1] as Container[];
      if (above.length === 0) {
        return undefined;
      }
      const next: Container[] = [];
      for (const container of above) {
        for (const child of container.children) {
          const node = ownNode(this.doc.nodes, child);
          if (node !== undefined && isContainer(node)) {
            next.push(node);
          }
        }
      }
      this.levels.push(next);
    }
    const level = this.levels[depth] as Container[];
    return level.length > 0 ? level : undefined;
  }

  /** Records a parent the document doesn't have yet (the inserted nodes). */
  set(id: NodeId, parent: NodeId | null): void {
    this.known.set(id, parent);
  }

  /**
   * Records the parents inside the document node `rootId`, walking down (O(its size)). Used for
   * the masters of inserted instances, whose nodes `source_not_in_master` looks up.
   */
  seedSubtree(rootId: NodeId): void {
    const stack = [rootId];
    while (stack.length > 0) {
      const node = ownNode(this.doc.nodes, stack.pop() as NodeId);
      if (node !== undefined && isContainer(node)) {
        for (const child of node.children) {
          if (!this.known.has(child)) {
            this.known.set(child, node.id);
            stack.push(child);
          }
        }
      }
    }
  }
}

/**
 * §3 step 4: the parent exists and may take `root` at `at`; it is not an instance, inside one, a
 * repeat grid, or in a master that has instances. Returns the parent and its page (if a page).
 */
function checkParent(
  doc: BpDocument,
  parentOf: Parents,
  parentId: string,
  root: Node,
  index: number | undefined,
): { page: BpDocument['pages'][number] | undefined; at: number } {
  const page = doc.pages.find((p) => p.id === parentId);
  const parent = page ?? ownNode(doc.nodes, parentId);
  if (parent === undefined) {
    return fail('not_found', `parent "${parentId}" not found`);
  }
  if (page === undefined) {
    const node = parent as Node;
    if (!isContainer(node) || node.type === 'repeatGrid') {
      fail(
        'not_container',
        node.type === 'repeatGrid'
          ? `repeat grid "${parentId}" has exactly one child, its template cell`
          : `"${parentId}" cannot have children`,
      );
    }
    if (root.type === 'artboard') {
      fail('artboard_not_root', `artboard "${root.id}" must be a page root, not inside "${parentId}"`);
    }
    for (let id: NodeId | null | undefined = parentId; typeof id === 'string'; id = parentOf.get(id)) {
      const ancestor = doc.nodes[id] as Node;
      if (ancestor.type === 'symbolInstance') {
        fail(
          'inside_instance',
          `"${parentId}" is ${id === parentId ? 'a component instance' : `inside component instance "${id}"`}; edit the main component instead`,
        );
      }
      if (ancestor.type === 'symbolMaster') {
        const used = Object.values(doc.nodes).find((n) => n.type === 'symbolInstance' && n.masterId === id)?.id;
        if (used !== undefined) {
          fail('master_in_use', `main component "${id}" has instances (such as "${used}"); they would no longer match`);
        }
      }
    }
  }
  const length = (parent as Container).children.length;
  const at = index ?? length;
  if (at > length) {
    fail('bad_index', `index ${at} is past the end (${length})`);
  }
  return { page, at };
}

/**
 * Inserts `node` and its `descendants` under `parentId` (ADR 0011 §3) and selects the root. Every
 * check runs before the draft is touched (ids, tree shape, references, parent), except the
 * context-dependent rows ({@link checkInserted}), which run on the placed subtree and throw, so the
 * producer discards the draft. Shared by `node.insert` and, later, paste and duplicate.
 *
 * Reads the document with `current(draft)`, which is O(1) only while the draft is unmodified
 * (Immer returns the base). Called after other mutations in the same producer, or several times
 * in one, each call copies the document: batch into one subtree, or insert first.
 */
export function insertSubtree(draft: Draft<BpDocument>, args: InsertArgs, ctx: CommandContext): void {
  const { parentId, index, node: root, descendants = [] } = args;
  const doc = isDraft(draft) ? current(draft) : (draft as BpDocument);
  const subtree = checkIds(doc, [root, ...descendants]);
  checkShape(doc, root, subtree);
  checkRefs(doc, subtree);
  const parentOf = new Parents(doc);
  const { page, at } = checkParent(doc, parentOf, parentId, root, index);

  // Clone so Immer's auto-freeze doesn't freeze the caller's objects. Frozen clones are skipped by
  // Immer's finalize walk, which keeps a 1k-node insert within budget.
  const clones = new Map<NodeId, Node>();
  for (const node of subtree.values()) {
    const clone = frozenClone(node);
    clones.set(node.id, clone);
    draft.nodes[node.id] = clone;
  }
  const parent = (page ? draft.pages.find((p) => p.id === parentId) : draft.nodes[parentId]) as StackParent;
  const stack = parent.layout?.stack;
  if (stack?.gaps && parent.children.length > 0) {
    stack.gaps.splice(at, 0, stack.spacing); // keep gaps.length === children - 1
  }
  parent.children.splice(at, 0, root.id);

  // §3 step 5 on the placed subtree, read through a view of the draft: the document before with
  // the clones and the parent as it is now on top, and the parent map updated to match. Copying
  // the draft (`current`) or even spreading `nodes` would cost several ms on 10k nodes.
  const changed = new Map<NodeId, Node>(clones);
  for (const clone of clones.values()) {
    if (isContainer(clone)) {
      for (const child of clone.children) {
        parentOf.set(child, clone.id);
      }
    }
  }
  parentOf.set(root.id, page ? null : parentId);
  const now = (isDraft(parent) ? current(parent) : parent) as never;
  const placed = [...clones.keys()];
  if (!page) {
    changed.set(parentId, now);
    placed.push(parentId);
  }
  const view: BpDocument = {
    ...doc,
    nodes: overlay(doc.nodes, changed),
    pages: page ? doc.pages.map((p) => (p.id === parentId ? now : p)) : doc.pages,
  };
  // Step 4 rejected any master ancestor with instances, and inserted masters are new, so the only
  // instances of an affected master are inserted ones. This avoids an O(n) scan of the view.
  const instancesOf = new Map<NodeId, NodeId[]>();
  for (const clone of clones.values()) {
    if (clone.type === 'symbolInstance') {
      const list = instancesOf.get(clone.masterId);
      if (list === undefined) {
        instancesOf.set(clone.masterId, [clone.id]);
        parentOf.seedSubtree(clone.masterId); // its copies' sources are looked up
      } else {
        list.push(clone.id);
      }
    }
  }
  const issue = checkInserted(view, placed, {
    parentOf,
    instancesOf: (masterId) => instancesOf.get(masterId) ?? [],
  })[0];
  if (issue !== undefined) {
    fail(issue.code, `${issue.message} (at ${issue.path})`);
  }
  let top: NodeId = parentId;
  for (let p = parentOf.get(top); typeof p === 'string'; p = parentOf.get(p)) {
    top = p;
  }
  const pageId = page ? page.id : doc.pages.find((p) => p.children.includes(top))?.id;
  ctx.setSelection({ pageId, ids: [root.id] });
}

/**
 * A read-only record of `base` with `changed` on top, without copying `base`: lookups, `in`,
 * `Object.hasOwn` and `Object.keys` see the merged entries (inherited keys such as `__proto__`
 * are not own and read as undefined). The proxy target is a fresh object, so the merged entries
 * can be reported as own properties of a frozen `base`.
 */
function overlay<T>(base: Readonly<Record<string, T>>, changed: ReadonlyMap<string, T>): Record<string, T> {
  const own = (key: string | symbol): key is string =>
    typeof key === 'string' && (changed.has(key) || Object.hasOwn(base, key));
  const read = (key: string) => (changed.has(key) ? changed.get(key) : base[key]);
  return new Proxy({} as Record<string, T>, {
    get: (_, key) => (own(key) ? read(key) : undefined),
    has: (_, key) => own(key),
    ownKeys: () => [...Object.keys(base).filter((key) => !changed.has(key)), ...changed.keys()],
    getOwnPropertyDescriptor: (_, key) =>
      own(key) ? { value: read(key), writable: false, enumerable: true, configurable: true } : undefined,
    set: () => false,
    defineProperty: () => false,
    deleteProperty: () => false,
  });
}

/** A deep, frozen copy of plain JSON data. */
function frozenClone<T>(value: T): T {
  if (Array.isArray(value)) {
    return Object.freeze(value.map(frozenClone)) as T;
  }
  if (typeof value === 'object' && value !== null) {
    const copy: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      const item = frozenClone((value as Record<string, unknown>)[key]);
      if (key === '__proto__') {
        // A plain assignment would set the prototype; keep it an own key, as JSON.parse does.
        Object.defineProperty(copy, key, { value: item, enumerable: true, writable: true, configurable: true });
      } else {
        copy[key] = item;
      }
    }
    return Object.freeze(copy) as T;
  }
  return value;
}

/** "Rectangle", "Symbol Master": the node type as a Title Case noun phrase. */
function labelFor(type: string): string {
  const words = type.replace(/([A-Z])/g, ' $1').trim();
  return words.charAt(0).toUpperCase() + words.slice(1).replace(/ ([a-z])/g, (_, c: string) => ' ' + c.toUpperCase());
}

/**
 * Inserts a node, or a subtree (`descendants`), and selects its root (ADR 0011 §3). Errors:
 * `invalid_args`, `not_found`, `not_container`, `bad_index`, `inside_instance`, `master_in_use`,
 * and the validator's codes (`duplicate_id`, `dangling_ref`, `wrong_ref_type`, `multiple_parents`,
 * `orphan`, `artboard_not_root`, `missing_resource`, `wrong_resource_kind`, any
 * `PLACEMENT_CHECKS` code, `symbol_cycle`, `instance_structure_mismatch`).
 */
export const nodeInsert = defineCommand<InsertArgs>({
  type: 'node.insert',
  label: (args) => labelFor(args.node.type),
  isArgs: (a): a is InsertArgs =>
    isObject(a) &&
    typeof a.parentId === 'string' &&
    (a.index === undefined || (Number.isInteger(a.index) && (a.index as number) >= 0)) &&
    NodeSchema.safeParse(a.node).success &&
    (a.descendants === undefined ||
      (Array.isArray(a.descendants) && a.descendants.every((d) => NodeSchema.safeParse(d).success))),
  run: insertSubtree,
});
