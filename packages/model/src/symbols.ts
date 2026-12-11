import { randomIds } from './ids';
import { isContainer, type BpDocument, type Node, type NodeId } from './schema';

/** Deep copy of plain JSON data (the model has no lib with `structuredClone`). */
export function cloneJson<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map(cloneJson) as T;
  }
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cloneJson(v)])) as T;
  }
  return value;
}

/** Copies of a master's subtree for one instance; see {@link materializeInstance}. */
export interface MaterializedInstance {
  /** The instance's new `children`: copies of the master's children, in order. */
  children: NodeId[];
  /** Every copy, keyed by its new id (pre-order). */
  nodes: Record<NodeId, Node>;
}

/**
 * Copies the subtree of symbol master `masterId` for instance `instanceId` (ADR 0002, slice 2a
 * notes). Pure: `doc` is not modified; the caller sets the instance's `children` and adds `nodes`.
 *
 * - Every copy gets a new id from `ids(originalId)`. A plain `IdGenerator` works; tests pass
 *   `(id) => \`${instanceId}_${id}\`` for readable ids.
 * - Each copy's `sourceId` is the original's `sourceId ?? id`: copies inside a nested instance
 *   keep pointing into the nested master.
 * - `children`, `maskId`, interaction ids and the keys of `overridden` (nested instances) and
 *   `overrides` (repeat grids) are rewritten through the id map; `destinationId` is kept.
 * - Values are copied as they are in the master (its default state). Applying a state's or the
 *   instance's overrides is the caller's job.
 *
 * Throws a `TypeError` if `masterId` is not a symbolMaster in `doc`, or if `instanceId` is inside
 * that master (the copy would contain itself: a `symbol_cycle`).
 */
export function materializeInstance(
  doc: BpDocument,
  masterId: NodeId,
  instanceId: NodeId,
  ids: (originalId: string) => string = randomIds,
): MaterializedInstance {
  const master = Object.hasOwn(doc.nodes, masterId) ? doc.nodes[masterId] : undefined;
  if (master?.type !== 'symbolMaster') {
    throw new TypeError(`materializeInstance: "${masterId}" is not a symbol master`);
  }
  // Pass 1: assign new ids to the whole subtree, so references can be rewritten in pass 2.
  const idMap = new Map<string, string>();
  const order: Node[] = [];
  const stack = [...master.children].reverse();
  while (stack.length > 0) {
    const id = stack.pop() as string;
    const node = Object.hasOwn(doc.nodes, id) ? doc.nodes[id] : undefined;
    if (node === undefined || idMap.has(id)) {
      continue;
    }
    idMap.set(id, ids(id));
    order.push(node);
    if (isContainer(node)) {
      for (let j = node.children.length - 1; j >= 0; j--) {
        stack.push(node.children[j] as string);
      }
    }
  }
  if (idMap.has(instanceId)) {
    throw new TypeError(
      `materializeInstance: instance "${instanceId}" is inside master "${masterId}" (a symbol cycle)`,
    );
  }
  const mapId = (id: string) => idMap.get(id) ?? id;
  const mapKeys = <V>(record: Record<string, V>): Record<string, V> =>
    Object.fromEntries(Object.entries(record).map(([k, v]) => [mapId(k), v]));

  // Pass 2: copy and rewrite.
  const nodes: Record<NodeId, Node> = {};
  for (const original of order) {
    const copy = cloneJson(original);
    copy.id = mapId(original.id);
    copy.sourceId = original.sourceId ?? original.id;
    if (isContainer(copy)) {
      copy.children = copy.children.map(mapId);
    }
    if (copy.interactions !== undefined) {
      copy.interactions = copy.interactions.map((it) => ({ ...it, id: ids(it.id) }));
    }
    switch (copy.type) {
      case 'group':
        if (copy.maskId !== undefined) {
          copy.maskId = mapId(copy.maskId);
        }
        break;
      case 'symbolInstance':
        copy.overridden = mapKeys(copy.overridden);
        break;
      case 'repeatGrid':
        copy.overrides = Object.fromEntries(
          Object.entries(copy.overrides).map(([cell, targets]) => [cell, mapKeys(targets)]),
        );
        break;
      default:
        break;
    }
    nodes[copy.id] = copy;
  }
  return { children: master.children.map(mapId), nodes };
}
