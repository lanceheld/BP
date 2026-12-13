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
import { DEFAULT_VIEW_OPTIONS, type PrototypeWires } from './grids';
import { drawOverlay, layoutSelection, type OverlayFont } from './overlay';
import { layoutWires } from './wires';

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
  drawOverlayRects() {},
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

// ---- Grids and guides (ADR 0009 §4) ----

const GRID_FRAMES: Record<string, FrameInfo> = {
  'fit to screen': FRAMES['fit to screen'] as FrameInfo,
  '100%': { viewport: { zoom: 1, panX: 0, panY: 0 }, dpr: 1, cssWidth: 1440, cssHeight: 900 },
};

/** The 5k-leaf scene with every artboard showing a layout grid, an 8 px square grid and 4 guides. */
function gridScene() {
  const t = scene();
  const doc = structuredClone(t.doc);
  for (let a = 0; a < 50; a += 1) {
    Object.assign(doc.nodes[`ab${a}`] as object, {
      grid: {
        layout: {
          visible: true,
          columns: 12,
          gutter: 20,
          margins: { top: 20, right: 20, bottom: 20, left: 20 },
          color: '#ff4d6d2e',
        },
        square: { visible: true, size: 8, color: '#00000014' },
      },
      guides: [
        { orientation: 'vertical', position: 100 },
        { orientation: 'vertical', position: 300 },
        { orientation: 'horizontal', position: 100 },
        { orientation: 'horizontal', position: 300 },
      ],
    });
  }
  return doc;
}

describe('grids and guides, no-op backend, warm caches', () => {
  const plain = scene().doc;
  const gridded = gridScene();
  for (const [name, frame] of Object.entries(GRID_FRAMES)) {
    test(`5k leaves, no grids, ${name} (+0.05 ms over 3c)`, async ({ bench }) => {
      const input = { doc: plain, pageId: PAGE, frame, font: null };
      const off = {
        ...input,
        view: { ...DEFAULT_VIEW_OPTIONS, showGuides: false, showLayoutGrids: false, showSquareGrids: false },
      };
      drawOverlay(noop, input);
      const without = await bench('off', () => {
        drawOverlay(noop, off);
      }).run();
      const result = await bench('on', () => {
        drawOverlay(noop, input);
      }).run();
      console.log(
        `no grids, ${name}: mean ${result.latency.mean.toFixed(4)} ms, all options off ${without.latency.mean.toFixed(4)} ms, ` +
          `added ${(result.latency.mean - without.latency.mean).toFixed(4)} ms (budget +0.05 ms)`,
      );
    });
    test(`50 artboards with grids and 4 guides, ${name} (+0.3 ms)`, async ({ bench }) => {
      const on = { doc: gridded, pageId: PAGE, frame, font: null };
      const off = {
        ...on,
        view: { ...DEFAULT_VIEW_OPTIONS, showGuides: false, showLayoutGrids: false, showSquareGrids: false },
      };
      drawOverlay(noop, on);
      const without = await bench('off', () => {
        drawOverlay(noop, off);
      }).run();
      const result = await bench('on', () => {
        drawOverlay(noop, on);
      }).run();
      console.log(
        `grids, ${name}: mean ${result.latency.mean.toFixed(4)} ms, added ${(result.latency.mean - without.latency.mean).toFixed(4)} ms (budget +0.3 ms)`,
      );
    });
  }

  test('one 10000 x 10000 artboard, 1 px square grid, zoom 0.02 to 64 (+0.5 ms)', async ({ bench }) => {
    const t = makeDoc();
    t.add('artboard', 'big', {
      width: 10_000,
      height: 10_000,
      grid: { square: { visible: true, size: 1, color: '#00000014' } },
    } as never);
    const zooms = [0.02, 0.05, 0.1, 0.25, 0.5, 1, 2, 4, 8, 16, 32, 64];
    const frames = zooms.map((zoom) => ({
      viewport: { zoom, panX: 0, panY: 0 },
      dpr: 1,
      cssWidth: 1440,
      cssHeight: 900,
    }));
    for (const frame of frames) {
      drawOverlay(noop, { doc: t.doc, pageId: PAGE, frame, font: null });
    }
    for (const frame of frames) {
      const result = await bench(`zoom ${frame.viewport.zoom}`, () => {
        drawOverlay(noop, { doc: t.doc, pageId: PAGE, frame, font: null });
      }).run();
      console.log(`LOD, zoom ${frame.viewport.zoom}: mean ${result.latency.mean.toFixed(4)} ms (budget +0.5 ms)`);
    }
  });
});

// ---- Prototype wires (ADR 0010 §8) ----

/** The 5k-leaf scene where the first 10 leaves of every artboard (20 in the first) link to the next artboard: ~500 wires. */
function wireScene() {
  const doc = structuredClone(scene().doc);
  for (let a = 0; a < 50; a += 1) {
    const target = `ab${(a + 1) % 50}`;
    for (let i = 0; i < (a === 0 ? 20 : 10); i += 1) {
      Object.assign(doc.nodes[`ab${a}_${i}`] as object, {
        interactions: [
          {
            id: `x${a}_${i}`,
            trigger: { type: 'tap' },
            action: { type: 'transition', destinationId: target, animation: 'none', easing: 'linear', duration: 0 },
          },
        ],
      });
    }
  }
  return doc;
}

describe('prototype wires, 5k leaves, about 500 interactions, no-op backend, warm caches', () => {
  const doc = wireScene();
  const font = fakeFont();
  const frame = FRAMES['fit to screen'] as FrameInfo;
  const parents = buildParentIndex(doc);
  const cases: Record<string, { mode: PrototypeWires; selection: string[]; budget: string }> = {
    "'off' (+0.01 ms)": { mode: 'off', selection: [], budget: '+0.01' },
    "'selection', one selected node (+0.05 ms)": { mode: 'selection', selection: ['ab3_2'], budget: '+0.05' },
    "'selection', an artboard with 20 linked nodes (+0.2 ms)": {
      mode: 'selection',
      selection: ['ab0'],
      budget: '+0.2',
    },
    "'all' at fit-to-screen (+0.5 ms)": { mode: 'all', selection: [], budget: '+0.5' },
  };
  for (const [name, c] of Object.entries(cases)) {
    test(name, async ({ bench }) => {
      const base = { doc, pageId: PAGE, frame, font, parents, selection: c.selection };
      const on = { ...base, view: { ...DEFAULT_VIEW_OPTIONS, prototypeWires: c.mode } };
      drawOverlay(noop, on); // warm the caches
      const without = await bench(`${name} (without)`, () => {
        drawOverlay(noop, base);
      }).run();
      const result = await bench(name, () => {
        drawOverlay(noop, on);
      }).run();
      console.log(
        `wires ${name}: mean ${result.latency.mean.toFixed(4)} ms, without ${without.latency.mean.toFixed(4)} ms, ` +
          `added ${(result.latency.mean - without.latency.mean).toFixed(4)} ms (budget ${c.budget} ms)`,
      );
    });
  }

  test('source list build on 5k nodes (1 ms)', async ({ bench }) => {
    // A fresh document object each run misses the per-document cache; nothing selected, so only the build runs.
    const result = await bench('build', () => {
      layoutWires({ ...doc }, parents, PAGE, [], frame, 'selection');
      layoutWires({ ...doc }, parents, PAGE, ['x'], frame, 'selection');
    }).run();
    console.log(`wire source list, 5k nodes: mean ${(result.latency.mean / 2).toFixed(4)} ms (budget 1 ms)`);
  });
});
