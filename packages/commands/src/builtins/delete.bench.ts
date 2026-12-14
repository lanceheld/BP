// Run with `pnpm vitest bench --run packages/commands --silent=false`. Not part of `pnpm test`.
// Budget from ADR 0011 §1 (#55): delete 100 nodes from a 10k-node document in under 16 ms. "Delete all" has no
// budget; it guards against per-child costs that grow with the parent's size. Measures the command and patch
// generation (what dispatch does with `validate: 'off'`), on a frozen document as the editor keeps it.
import { createDocument, createNode, sequentialIds, type BpDocument } from '@bp/model';
import { enablePatches, freeze, produceWithPatches } from 'immer';
import { describe, expect, test, type TestContext } from 'vitest';
import { emptySelection } from '../selection';
import { nodeDelete } from './delete';

enablePatches();

type BenchFn = TestContext['bench'];

// The commands package builds without DOM or Node types; the bench only needs `console.log`.
declare const console: { log(...args: unknown[]): void };

/** One page; `artboards` artboards with `perBoard` rectangles each, plus `roots` rectangles at the page root. */
function scene(artboards: number, perBoard: number, roots: number): BpDocument {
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
  for (let i = 0; i < roots; i += 1) {
    const rect = createNode('rectangle', { width: 10, height: 10 }, ids);
    doc.nodes[rect.id] = rect;
    page.children.push(rect.id);
  }
  return freeze(doc, true);
}

/** Runs the command; returns the number of patches (a sanity check that something was deleted). */
function deleteIds(doc: BpDocument, ids: string[]): number {
  const selection = emptySelection(doc);
  const [, patches] = produceWithPatches(doc, (draft) => {
    nodeDelete.run(draft, { ids }, { selection, setSelection: () => {}, ids: sequentialIds('x') });
  });
  return patches.length;
}

const every = (doc: BpDocument, step: number, count: number) => {
  const all = Object.keys(doc.nodes).filter((id) => doc.nodes[id]?.type === 'rectangle');
  return Array.from({ length: count }, (_, i) => all[(i * step) % all.length] as string);
};

/** Benches deleting `ids` from `doc` and logs the mean; returns the patch count of a warm-up run. */
async function measure(name: string, doc: BpDocument, ids: string[], bench: BenchFn): Promise<number> {
  const patches = deleteIds(doc, ids); // warm up
  const result = await bench(name, () => deleteIds(doc, ids)).run();
  console.log(`${name}: mean ${result.latency.mean.toFixed(3)} ms`);
  return patches;
}

describe('node.delete, 10k nodes', () => {
  const flat = scene(0, 0, 10_000);
  const boards = scene(100, 99, 0); // 100 artboards + 9,900 rectangles

  test('100 scattered page roots of 10k (budget 16 ms)', async ({ bench }) => {
    expect(await measure('100 scattered page roots of 10k', flat, every(flat, 97, 100), bench)).toBeGreaterThan(0);
  });

  test('100 scattered children of 100 artboards, 10k nodes (budget 16 ms)', async ({ bench }) => {
    expect(
      await measure('100 scattered children of 100 artboards', boards, every(boards, 97, 100), bench),
    ).toBeGreaterThan(0);
  });

  test('all 10k page roots', async ({ bench }) => {
    expect(await measure('all 10k page roots', flat, Object.keys(flat.nodes), bench)).toBeGreaterThan(0);
  });
});
