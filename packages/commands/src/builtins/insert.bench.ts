// Run with `pnpm vitest bench --run packages/commands --silent=false`. Not part of `pnpm test`.
// Budget from ADR 0011 §3 (#55): insert a 1k-node subtree into a 10k-node document in under 16 ms. Measures the
// command and patch generation (what dispatch does with `validate: 'off'`), on a frozen document as the editor keeps
// it. `isArgs` (schema parsing of every node, which dispatch runs first) is measured separately, without a budget.
// Inserting into a page-level artboard needs no parent scan; inserting deeper scans every container once (O(n)).
import { createDocument, createNode, sequentialIds, type BpDocument, type Node } from '@bp/model';
import { enablePatches, freeze, produceWithPatches } from 'immer';
import { describe, expect, test, type TestContext } from 'vitest';
import { emptySelection } from '../selection';
import { nodeInsert, type InsertArgs } from './insert';

enablePatches();

type BenchFn = TestContext['bench'];

// The commands package builds without DOM or Node types; the bench only needs `console.log`.
declare const console: { log(...args: unknown[]): void };

/** One page with `artboards` artboards of `perBoard` rectangles each. */
function scene(artboards: number, perBoard: number): BpDocument {
  const ids = sequentialIds('n');
  const doc = createDocument(sequentialIds('d'));
  const page = doc.pages[0] as BpDocument['pages'][number];
  for (let a = 0; a < artboards; a += 1) {
    const artboard = createNode('artboard', { width: 400, height: 400 }, ids);
    doc.nodes[artboard.id] = artboard;
    page.children.push(artboard.id);
    for (let i = 0; i < perBoard; i += 1) {
      const rect = createNode('rectangle', { width: 10, height: 10 }, ids);
      doc.nodes[rect.id] = rect;
      artboard.children.push(rect.id);
    }
  }
  // A group at the end of the last artboard (the last container a parent search reaches), to insert below a
  // non-root parent.
  const group = createNode('group', {}, () => 'deep');
  doc.nodes[group.id] = group;
  (doc.nodes[page.children[page.children.length - 1] as string] as { children: string[] }).children.push(group.id);
  return freeze(doc, true);
}

/** A group of `groups` groups with `perGroup` rectangles each: 1 + groups × (1 + perGroup) nodes. */
function subtree(groups: number, perGroup: number): InsertArgs {
  const ids = sequentialIds('s');
  const descendants: Node[] = [];
  const root = createNode('group', {}, ids);
  for (let g = 0; g < groups; g += 1) {
    const group = createNode('group', {}, ids);
    for (let i = 0; i < perGroup; i += 1) {
      const rect = createNode('rectangle', { width: 10, height: 10 }, ids);
      descendants.push(rect);
      group.children.push(rect.id);
    }
    descendants.push(group);
    root.children.push(group.id);
  }
  return { parentId: 'n1', node: root, descendants };
}

/** Runs the command; returns the number of patches (a sanity check that something was inserted). */
function insert(doc: BpDocument, args: InsertArgs): number {
  const selection = emptySelection(doc);
  const [, patches] = produceWithPatches(doc, (draft) => {
    nodeInsert.run(draft, args, { selection, setSelection: () => {}, ids: sequentialIds('x') });
  });
  return patches.length;
}

async function measure(name: string, fn: () => unknown, bench: BenchFn): Promise<void> {
  const result = await bench(name, fn).run();
  console.log(`${name}: mean ${result.latency.mean.toFixed(3)} ms`);
}

describe('node.insert, 10k nodes', () => {
  const doc = scene(100, 99); // 100 artboards + 9,900 rectangles + 1 group
  const args = subtree(9, 110); // 1 + 9 × 111 = 1,000 nodes

  test('1k-node subtree into an artboard of a 10k-node document (budget 16 ms)', async ({ bench }) => {
    expect(Object.keys(doc.nodes)).toHaveLength(10_001);
    expect(1 + (args.descendants?.length ?? 0)).toBe(1_000);
    expect(insert(doc, args)).toBe(1_001); // 1,000 node adds + the parent's children
    await measure('1k-node subtree into a 10k-node document', () => insert(doc, args), bench);
  });

  test('1k-node subtree into a group inside the last artboard, 10k nodes (budget 16 ms)', async ({ bench }) => {
    const deep = { ...args, parentId: 'deep' };
    expect(insert(doc, deep)).toBe(1_001);
    await measure('1k-node subtree into a nested group', () => insert(doc, deep), bench);
  });

  test('isArgs for the 1k-node subtree (no budget)', async ({ bench }) => {
    expect(nodeInsert.isArgs?.(args)).toBe(true);
    await measure('isArgs, 1k nodes', () => nodeInsert.isArgs?.(args), bench);
  });
});
