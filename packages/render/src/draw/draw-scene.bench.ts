// Run with `pnpm vitest bench --run packages/render --silent=false`. Not part of `pnpm test`.
// Budgets from ADR 0005: under 2 ms per frame on the CPU side at fit-to-screen, under 0.5 ms zoomed in so that
// about 1% of the leaves are visible. The backend does nothing, so this measures the scene walk and the cull.
// Overlay budgets from ADR 0007: drawOverlay at most 0.2 ms at fit-to-screen with warm caches, and at most 1 ms on a
// zoom frame where every visible title is truncated again (advances cached, arithmetic only).
import { describe, test } from 'vitest';
import { multiply, rotate, translate } from '../matrix';
import { fill, makeDoc, PAGE, stroke } from '../test-helpers';
import type { DrawBackend, FrameInfo } from './backend';
import { drawScene } from './draw-scene';
import { buildParentIndex } from '../geometry/bounds';
import { drawOverlay, layoutSelection, type OverlayFont } from './overlay';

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
  drawText() {},
  drawOverlayRect() {},
  drawOverlayPolygon() {},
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

/** Like ChromeFont: advances cached per string, so warm frames only do arithmetic. */
function fakeFont(): OverlayFont {
  const cache = new Map<string, Float32Array>();
  return {
    advances(text) {
      let a = cache.get(text);
      if (a === undefined) {
        a = Float32Array.from(Array.from(text, () => 6));
        cache.set(text, a);
      }
      return a;
    },
  };
}

describe('drawOverlay (artboard titles), fake font, no-op backend', () => {
  const cases = {
    '50 artboards, fit to screen': { boards: 50, frame: FRAMES['fit to screen'] as FrameInfo },
    '500 artboards, fit to screen': {
      boards: 500,
      frame: { viewport: { zoom: 0.07, panX: 0, panY: 0 }, dpr: 1, cssWidth: 1440, cssHeight: 900 },
    },
  };
  for (const [name, { boards, frame }] of Object.entries(cases)) {
    test(name, async ({ bench }) => {
      const t = scene(boards, 0);
      const font = fakeFont();
      const input = { doc: t.doc, pageId: PAGE, frame, font };
      drawOverlay(noop, input); // warm the caches
      const result = await bench(name, () => {
        drawOverlay(noop, input);
      }).run();
      console.log(`${name}: mean ${result.latency.mean.toFixed(4)} ms`);
    });
    const zooming = `${name}, zooming (every title truncated again)`;
    test(zooming, async ({ bench }) => {
      const t = scene(boards, 0);
      const font = fakeFont();
      drawOverlay(noop, { doc: t.doc, pageId: PAGE, frame, font });
      let step = 0;
      const result = await bench(name, () => {
        step = (step + 1) % 50;
        // A different width every frame; the titles stay visible and too long, so each one is cut again.
        const zoom = frame.viewport.zoom * (1 + step * 0.004);
        drawOverlay(noop, {
          doc: t.doc,
          pageId: PAGE,
          frame: { ...frame, viewport: { ...frame.viewport, zoom } },
          font,
        });
      }).run();
      console.log(`${name}, zooming: mean ${result.latency.mean.toFixed(4)} ms`);
    });
  }
});

// ---- Selection overlay (ADR 0008 §6) ----

describe('selection overlay, fake font, no-op backend', () => {
  const t = scene();
  const font = fakeFont();
  const frame = FRAMES['fit to screen'] as FrameInfo;
  const parents = buildParentIndex(t.doc);
  const leaves = Object.keys(t.doc.nodes).filter((id) => !id.startsWith('ab') || id.includes('_'));
  const cases: Record<string, { selection: string[]; hoverId: string | null; budget: string }> = {
    'single selection and hover (+0.1 ms)': { selection: ['ab0_1'], hoverId: 'ab0_2', budget: '+0.1' },
    'rotated single selection (+0.1 ms)': { selection: ['ab0_7'], hoverId: null, budget: '+0.1' },
    '100 selected nodes (+0.3 ms)': { selection: leaves.slice(0, 100), hoverId: null, budget: '+0.3' },
    'select all 5k leaves (+2 ms)': { selection: leaves, hoverId: null, budget: '+2' },
  };
  for (const [name, c] of Object.entries(cases)) {
    test(name, async ({ bench }) => {
      const base = { doc: t.doc, pageId: PAGE, frame, font, parents };
      drawOverlay(noop, { ...base, selection: c.selection, hoverId: c.hoverId }); // warm the caches
      const without = await bench(`${name} (without)`, () => {
        drawOverlay(noop, base);
      }).run();
      const result = await bench(name, () => {
        drawOverlay(noop, { ...base, selection: c.selection, hoverId: c.hoverId });
      }).run();
      console.log(
        `${name}: mean ${result.latency.mean.toFixed(4)} ms, without ${without.latency.mean.toFixed(4)} ms, ` +
          `added ${(result.latency.mean - without.latency.mean).toFixed(4)} ms (budget ${c.budget} ms)`,
      );
    });
  }

  test('layoutSelection of 100 nodes alone', async ({ bench }) => {
    const ids = leaves.slice(0, 100);
    layoutSelection(t.doc, parents, PAGE, ids, frame);
    const result = await bench('layout 100', () => {
      layoutSelection(t.doc, parents, PAGE, ids, frame);
    }).run();
    console.log(`layoutSelection, 100 nodes: mean ${result.latency.mean.toFixed(4)} ms`);
  });

  test('parent index rebuild on 5k nodes (1 ms)', async ({ bench }) => {
    const result = await bench('parents', () => {
      buildParentIndex(t.doc);
    }).run();
    console.log(`buildParentIndex, 5k nodes: mean ${result.latency.mean.toFixed(4)} ms (budget 1 ms)`);
  });
});
