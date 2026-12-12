// Run with `pnpm vitest bench --run packages/render --silent=false`. Not part of `pnpm test`.
// Budgets from ADR 0005: under 2 ms per frame on the CPU side at fit-to-screen, under 0.5 ms zoomed in so that
// about 1% of the leaves are visible. The backend does nothing, so this measures the scene walk and the cull.
import { describe, test } from 'vitest';
import { multiply, rotate, translate } from '../matrix';
import { fill, makeDoc, PAGE, stroke } from '../test-helpers';
import type { DrawBackend, FrameInfo } from './backend';
import { drawScene } from './draw-scene';

const noop: DrawBackend = {
  save() {},
  restore() {},
  concat() {},
  clear() {},
  clipRect() {},
  clipShape() {},
  saveLayer() {},
  backdropBlur() {},
  drawShape() {},
};

function scene(artboards = 50, perBoard = 100) {
  const t = makeDoc();
  for (let a = 0; a < artboards; a += 1) {
    const ab = `ab${a}`;
    t.add('artboard', ab, {
      width: 400,
      height: 400,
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

const FRAMES: Record<string, FrameInfo> = {
  'fit to screen': { viewport: { zoom: 0.22, panX: 0, panY: 0 }, dpr: 1, cssWidth: 1440, cssHeight: 900 },
  'zoomed in, about 1% visible': {
    viewport: { zoom: 2, panX: -2000, panY: -900 },
    dpr: 1,
    cssWidth: 440,
    cssHeight: 420,
  },
};

describe('drawScene, 5k leaves, no-op backend', () => {
  for (const [name, frame] of Object.entries(FRAMES)) {
    test(name, async ({ bench }) => {
      const t = scene();
      drawScene(noop, t.doc, PAGE, frame); // warm the geometry caches
      const result = await bench(name, () => {
        drawScene(noop, t.doc, PAGE, frame);
      }).run();
      console.log(`${name}: mean ${result.latency.mean.toFixed(4)} ms`);
    });
  }
});
