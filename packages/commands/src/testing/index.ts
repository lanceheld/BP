import { createNode, isContainer, type BpDocument, type IdGenerator, type NodeId } from '@bp/model';
import fc from 'fast-check';
import { coreCommands } from '../builtins';
import { CommandError, type Command } from '../command';
import { CommandRegistry, defineCommand } from '../registry';
import { reachableOnPage, type SelectionInput } from '../selection';

/** A command that changes nothing: exercises the "no-op is not recorded" path. */
export const testNoop = defineCommand({ type: 'test.noop', label: 'Nothing', run() {} });
/** A command that always refuses. */
export const testFail = defineCommand({
  type: 'test.fail',
  label: 'Fail',
  run() {
    throw new CommandError('test_failure', 'always fails');
  },
});

/** The core commands plus `test.noop` and `test.fail`. */
export function testRegistry(): CommandRegistry {
  const registry = new CommandRegistry();
  registry.register(...coreCommands, testNoop, testFail);
  return registry;
}

/**
 * A step of a random editing session, with picks as plain numbers so they can be resolved against
 * whatever the document looks like when the step runs (see {@link resolveStep}).
 */
export type Step =
  | { kind: 'insert'; parent: number; index: number; width: number; height: number }
  | { kind: 'move'; picks: number[]; dx: number; dy: number }
  | { kind: 'rename'; pick: number; name: string }
  | { kind: 'select'; picks: number[] }
  /**
   * `node.delete` of 1–3 nodes from {@link editable} (`whole: false`), or (`whole: true`) from the
   * strict parts of the page: masters, instances, grids, boolean groups and everything inside them,
   * copies included (anywhere on the page when it has none).
   */
  | { kind: 'delete'; picks: number[]; whole: boolean }
  | { kind: 'noop' }
  | { kind: 'fail' };

export const arbStep = (): fc.Arbitrary<Step> =>
  fc.oneof(
    {
      arbitrary: fc.record({
        kind: fc.constant('insert' as const),
        parent: fc.nat(),
        index: fc.nat(),
        width: fc.integer({ min: 1, max: 500 }),
        height: fc.integer({ min: 1, max: 500 }),
      }),
      weight: 4,
    },
    {
      arbitrary: fc.record({
        kind: fc.constant('move' as const),
        picks: fc.array(fc.nat(), { minLength: 1, maxLength: 4 }),
        dx: fc.integer({ min: -50, max: 50 }),
        dy: fc.integer({ min: -50, max: 50 }),
      }),
      weight: 4,
    },
    {
      arbitrary: fc.record({ kind: fc.constant('rename' as const), pick: fc.nat(), name: fc.string({ maxLength: 8 }) }),
      weight: 2,
    },
    {
      arbitrary: fc.record({ kind: fc.constant('select' as const), picks: fc.array(fc.nat(), { maxLength: 4 }) }),
      weight: 2,
    },
    {
      arbitrary: fc.record({
        kind: fc.constant('delete' as const),
        picks: fc.array(fc.nat(), { minLength: 1, maxLength: 3 }),
        whole: fc.constant(false),
      }),
      weight: 2,
    },
    {
      // Masters, instances, copies, grids and booleans: exercises cascades and the rejections.
      arbitrary: fc.record({
        kind: fc.constant('delete' as const),
        picks: fc.array(fc.nat(), { minLength: 1, maxLength: 3 }),
        whole: fc.constant(true),
      }),
      weight: 3,
    },
    { arbitrary: fc.constant({ kind: 'noop' as const }), weight: 1 },
    { arbitrary: fc.constant({ kind: 'fail' as const }), weight: 1 },
  );

/** Everything under a symbol, instance, grid or boolean group is left alone: its placement rules are strict. */
function editable(doc: BpDocument, pageId: string): { containers: string[]; nodes: NodeId[] } {
  const containers: string[] = [pageId];
  const nodes: NodeId[] = [];
  const page = doc.pages.find((p) => p.id === pageId);
  const stack = [...(page?.children ?? [])].reverse();
  while (stack.length > 0) {
    const id = stack.pop() as NodeId;
    const node = doc.nodes[id];
    if (!node) {
      continue;
    }
    nodes.push(id);
    if (node.type === 'artboard' || node.type === 'group' || node.type === 'scrollGroup') {
      containers.push(id);
    }
    if (isContainer(node) && (node.type === 'artboard' || node.type === 'group' || node.type === 'scrollGroup')) {
      stack.push(...[...node.children].reverse());
    }
  }
  return { containers, nodes };
}

const STRICT: ReadonlySet<string> = new Set(['symbolMaster', 'symbolInstance', 'repeatGrid', 'booleanGroup']);

/** Masters, instances, grids and boolean groups on the page with their subtrees; every node if none. */
function strictNodes(doc: BpDocument, pageId: string): NodeId[] {
  const all = [...reachableOnPage(doc, pageId)];
  const out = new Set<NodeId>();
  const stack = all.filter((id) => STRICT.has(doc.nodes[id]?.type ?? ''));
  while (stack.length > 0) {
    const id = stack.pop() as NodeId;
    const node = doc.nodes[id];
    if (node && !out.has(id)) {
      out.add(id);
      if (isContainer(node)) {
        stack.push(...node.children);
      }
    }
  }
  return out.size > 0 ? all.filter((id) => out.has(id)) : all;
}

const pick = <T>(items: readonly T[], n: number): T | undefined => (items.length ? items[n % items.length] : undefined);

/**
 * Turns a step into a command or a selection change for the document as it is now. Steps with
 * nothing to act on (an empty page, say) become `test.noop`. Inserted nodes get ids from `ids`.
 */
export function resolveStep(
  doc: BpDocument,
  pageId: string,
  step: Step,
  ids: IdGenerator,
): { command: Command } | { selection: SelectionInput } {
  const { containers, nodes } = editable(doc, pageId);
  const noop = { command: { type: 'test.noop' } };
  switch (step.kind) {
    case 'insert': {
      const parentId = pick(containers, step.parent) as string;
      const parent = doc.nodes[parentId] ?? doc.pages.find((p) => p.id === parentId);
      const length = (parent as { children: string[] }).children.length;
      const node = createNode('rectangle', { width: step.width, height: step.height }, ids);
      return { command: { type: 'node.insert', args: { parentId, index: step.index % (length + 1), node } } };
    }
    case 'move': {
      const picked = [...new Set(step.picks.map((n) => pick(nodes, n)).filter((id) => id !== undefined))];
      return picked.length ? { command: { type: 'node.move', args: { ids: picked, dx: step.dx, dy: step.dy } } } : noop;
    }
    case 'rename': {
      const id = pick(nodes, step.pick);
      return id ? { command: { type: 'node.rename', args: { id, name: step.name } } } : noop;
    }
    case 'select': {
      const onPage = [...reachableOnPage(doc, pageId)];
      return {
        selection: { ids: [...new Set(step.picks.map((n) => pick(onPage, n)).filter((id) => id !== undefined))] },
      };
    }
    case 'delete': {
      const from = step.whole ? strictNodes(doc, pageId) : nodes;
      const picked = [...new Set(step.picks.map((n) => pick(from, n)).filter((id) => id !== undefined))];
      return picked.length ? { command: { type: 'node.delete', args: { ids: picked } } } : noop;
    }
    case 'noop':
      return noop;
    case 'fail':
      return { command: { type: 'test.fail' } };
  }
}
