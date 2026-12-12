// Run with `pnpm vitest bench --run packages/render --silent=false` (the project filter does not match in bench
// mode, and the results are logged to the console). Not part of `pnpm test`.
// Budgets from ADR 0004: hitTest under 1 ms on 5k leaves (warm), buildParentIndex on 20k nodes under 5 ms.
import { describe, test } from 'vitest';
import { multiply, rotate, translate } from './matrix';
import { buildParentIndex } from './geometry/bounds';
import { hitTest } from './hit-test';
import { fill, makeDoc, PAGE, stroke } from './test-helpers';

function scene(clipContent: boolean, artboards = 50, perBoard = 100) {
  const t = makeDoc();
  for (let a = 0; a < artboards; a += 1) {
    const ab = `ab${a}`;
    t.add('artboard', ab, {
      width: 400,
      height: 400,
      clipContent,
      transform: translate((a % 10) * 450, Math.floor(a / 10) * 450),
    });
    for (let i = 0; i < perBoard; i += 1) {
      const id = `${ab}_${i}`;
      const m = multiply(translate((i % 10) * 38, Math.floor(i / 10) * 38), rotate(i * 0.3));
      const common = { transform: m, fills: fill(), strokes: [stroke(2)] };
      if (i % 3 === 0) {
        t.add('ellipse', id, { ...common, width: 30, height: 20 }, ab);
      } else if (i % 3 === 1) {
        t.add('rectangle', id, { ...common, width: 30, height: 30, cornerRadius: [6, 6, 6, 6] }, ab);
      } else {
        t.add('path', id, { ...common, d: 'M 0 20 C 0 -5 30 -5 30 20 Q 15 35 0 20 Z' }, ab);
      }
    }
  }
  return t;
}

const POINTS = {
  'point on a shape': { x: 2350, y: 940 },
  'point that misses everything': { x: -500, y: -500 },
};

for (const clip of [false, true]) {
  describe(`hitTest, 5k leaves, clipContent ${clip}`, () => {
    for (const [name, point] of Object.entries(POINTS)) {
      test(`${name}`, async ({ bench }) => {
        const t = scene(clip);
        const opts = { zoom: 1 };
        hitTest(t.doc, PAGE, point, opts); // warm the outline caches
        const result = await bench(name, () => {
          hitTest(t.doc, PAGE, point, opts);
        }).run();
        console.log(`${name}, clipContent ${clip}: mean ${result.latency.mean.toFixed(4)} ms`);
      });
    }
  });
}

describe('buildParentIndex, 20k nodes', () => {
  test('index', async ({ bench }) => {
    const t = scene(false, 200, 99);
    const result = await bench('buildParentIndex', () => {
      buildParentIndex(t.doc);
    }).run();
    console.log(
      `buildParentIndex, ${Object.keys(t.doc.nodes).length} nodes: mean ${result.latency.mean.toFixed(4)} ms`,
    );
  });
});
