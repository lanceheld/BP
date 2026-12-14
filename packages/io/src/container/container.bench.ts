// Run with `pnpm vitest bench --run packages/io --silent=false`. Not part of `pnpm test`.
// Budget from ADR 0012 (#55): the container overhead of a 20k-node document with 100 small images (inflate, hashing,
// checks; `deserialize` excluded) under 300 ms, toward #55's 3 s open budget. `deserialize` alone is measured too, so
// the overhead is `readBp - deserialize`.
import { createDocument, createNode, deserialize, sequentialIds, serialize, type BpDocument } from '@bp/model';
import { describe, expect, test, type TestContext } from 'vitest';
import { fakeResourceBytes } from '../testing/zip';
import { sha256Hex } from './hash';
import { readBp } from './read';
import { writeBp } from './write';

type BenchFn = TestContext['bench'];

/** 100 artboards, each with 198 rectangles and one image of its own: 20,000 nodes, 100 resources of ~1 KiB. */
async function scene(): Promise<{ doc: BpDocument; resources: Map<string, Uint8Array> }> {
  const ids = sequentialIds('n');
  const doc = createDocument(sequentialIds('d'));
  const page = doc.pages[0] as BpDocument['pages'][number];
  const resources = new Map<string, Uint8Array>();
  for (let a = 0; a < 100; a += 1) {
    const bytes = fakeResourceBytes('image/png', a, 1024);
    const id = await sha256Hex(bytes);
    resources.set(id, bytes);
    doc.resources[id] = { id, kind: 'image', mime: 'image/png', byteLength: bytes.length, width: 32, height: 32 };
    const artboard = createNode('artboard', { width: 400, height: 400 }, ids);
    doc.nodes[artboard.id] = artboard;
    page.children.push(artboard.id);
    const image = createNode('image', { resourceId: id, width: 32, height: 32 }, ids);
    doc.nodes[image.id] = image;
    artboard.children.push(image.id);
    for (let i = 0; i < 198; i += 1) {
      const rect = createNode('rectangle', { width: 10, height: 10 }, ids);
      doc.nodes[rect.id] = rect;
      artboard.children.push(rect.id);
    }
  }
  return { doc, resources };
}

async function measure(name: string, fn: () => unknown, bench: BenchFn): Promise<number> {
  // A few iterations: each one takes hundreds of milliseconds.
  const result = await bench(name, fn).run({ iterations: 10, time: 0, warmupIterations: 2, warmupTime: 0 });
  console.log(`${name}: mean ${result.latency.mean.toFixed(3)} ms`);
  return result.latency.mean;
}

describe('.bp container, 20k nodes and 100 images', () => {
  const setup = scene();
  const timeout = 120_000;
  const means: Record<string, number> = {};

  test('writeBp', { timeout }, async ({ bench }) => {
    const { doc, resources } = await setup;
    expect(Object.keys(doc.nodes)).toHaveLength(20_000);
    const file = await writeBp(doc, resources);
    console.log(
      `file ${(file.length / 1024).toFixed(0)} KiB, document.json ${(serialize(doc).length / 1024).toFixed(0)} KiB`,
    );
    await measure('writeBp', () => writeBp(doc, resources), bench);
  });

  test('deserialize alone (no budget)', { timeout }, async ({ bench }) => {
    const json = serialize((await setup).doc);
    expect(deserialize(json).ok).toBe(true);
    means.deserialize = await measure('deserialize', () => deserialize(json), bench);
  });

  test('readBp (container overhead = readBp - deserialize, budget 300 ms)', { timeout }, async ({ bench }) => {
    const { doc, resources } = await setup;
    const file = await writeBp(doc, resources);
    expect((await readBp(file)).resources.size).toBe(100);
    means.readBp = await measure('readBp', () => readBp(file), bench);
    if (means.deserialize !== undefined) {
      console.log(`container overhead: ${(means.readBp - means.deserialize).toFixed(3)} ms`);
    }
  });
});
