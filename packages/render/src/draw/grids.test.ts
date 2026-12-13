import type { Guide, LayoutGrid, SquareGrid } from '@bp/model';
import { describe, expect, it } from 'vitest';
import { multiply, rotate } from '../matrix';
import { makeDoc, PAGE, RecordingBackend, translateM, type TestDoc } from '../test-helpers';
import type { FrameInfo } from './backend';
import { drawScene } from './draw-scene';
import {
  DEFAULT_VIEW_OPTIONS,
  layoutColumns,
  layoutGrids,
  layoutGuides,
  MAX_GRID_RECTS_PER_FRAME,
  squareGridStep,
  type GridLayout,
} from './grids';
import { drawOverlay, hitTestOverlay, type OverlayFont } from './overlay';
import { parseColor } from './paint';
import { GUIDE_COLOR, SQUARE_GRID_HIDE_CELL, SQUARE_GRID_MIN_CELL } from './theme';

const font: OverlayFont = { advances: (text) => Array.from(text, () => 6) };

function frame(zoom = 1, panX = 0, panY = 0, dpr = 1, cssWidth = 1000, cssHeight = 800): FrameInfo {
  return { viewport: { zoom, panX, panY }, dpr, cssWidth, cssHeight };
}

const LAYOUT_COLOR = '#ff000040';
const SQUARE_COLOR = '#0000ff30';

function layout(p: Partial<LayoutGrid> = {}): LayoutGrid {
  return {
    visible: true,
    columns: 4,
    gutter: 10,
    margins: { top: 0, right: 0, bottom: 0, left: 0 },
    color: LAYOUT_COLOR,
    ...p,
  };
}

function square(p: Partial<SquareGrid> = {}): SquareGrid {
  return { visible: true, size: 8, color: SQUARE_COLOR, ...p };
}

interface BoardProps {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
  layout?: LayoutGrid;
  square?: SquareGrid;
  guides?: Guide[];
  transform?: readonly number[];
  visible?: boolean;
  name?: string;
}

function board(t: TestDoc, id: string, p: BoardProps = {}): void {
  t.add('artboard', id, {
    name: p.name ?? '',
    width: p.width ?? 96,
    height: p.height ?? 64,
    transform: p.transform ?? translateM(p.x ?? 0, p.y ?? 0),
    visible: p.visible ?? true,
    grid: { ...(p.layout ? { layout: p.layout } : {}), ...(p.square ? { square: p.square } : {}) },
    ...(p.guides ? { guides: p.guides } : {}),
  } as never);
}

/** The rects of a grid as {x, y, width, height}. */
function rectsOf(g: GridLayout | undefined): { x: number; y: number; width: number; height: number }[] {
  const out = [];
  const r = g?.rects ?? [];
  for (let i = 0; i < r.length; i += 4) {
    out.push({ x: r[i] as number, y: r[i + 1] as number, width: r[i + 2] as number, height: r[i + 3] as number });
  }
  return out;
}

const isDeviceAligned = (v: number, dpr: number) => Math.abs(v * dpr - Math.round(v * dpr)) < 1e-9;

describe('layoutColumns', () => {
  it('follows the formula: 12 columns on 1440 with margins and a gutter', () => {
    const grid = layout({ columns: 12, gutter: 20, margins: { top: 0, right: 60, bottom: 0, left: 60 } });
    const cols = layoutColumns(1440, grid);
    const cw = (1440 - 60 - 60 - 11 * 20) / 12;
    expect(cols).toHaveLength(12);
    cols.forEach((c, i) => {
      expect(c.x).toBeCloseTo(60 + i * (cw + 20), 9);
      expect(c.width).toBeCloseTo(cw, 9);
    });
    const last = cols[11] as { x: number; width: number };
    expect(last.x + last.width).toBeCloseTo(1440 - 60, 9);
  });

  it('handles one column and no gutter', () => {
    const margins = { top: 0, right: 10, bottom: 0, left: 30 };
    expect(layoutColumns(200, layout({ columns: 1, gutter: 50, margins }))).toEqual([{ x: 30, width: 160 }]);
    expect(layoutColumns(120, layout({ columns: 3, gutter: 0 }))).toEqual([
      { x: 0, width: 40 },
      { x: 40, width: 40 },
      { x: 80, width: 40 },
    ]);
  });

  it('gives nothing when the columns do not fit (no clamping)', () => {
    // cw = (100 - 11 * 20) / 12 < 0
    expect(layoutColumns(100, layout({ columns: 12, gutter: 20 }))).toEqual([]);
    // cw exactly 0
    expect(layoutColumns(30, layout({ columns: 4, gutter: 10 }))).toEqual([]);
    // W − L − R ≤ 0
    expect(layoutColumns(100, layout({ margins: { top: 0, right: 50, bottom: 0, left: 50 } }))).toEqual([]);
    expect(layoutColumns(100, layout({ margins: { top: 0, right: 80, bottom: 0, left: 50 } }))).toEqual([]);
  });
});

describe('layoutGrids: layout grid', () => {
  it('fills each column from the top margin to the bottom margin, in the model color', () => {
    const t = makeDoc();
    board(t, 'ab', {
      x: 100,
      y: 50,
      width: 200,
      height: 100,
      layout: layout({ columns: 2, gutter: 20, margins: { top: 10, right: 20, bottom: 30, left: 20 } }),
    });
    const [g] = layoutGrids(t.doc, PAGE, frame());
    expect(g).toMatchObject({ id: 'ab', kind: 'layout', count: 2, step: 1, axisAligned: true, polygons: [] });
    expect(g?.color).toEqual(parseColor(LAYOUT_COLOR));
    // cw = (200 - 40 - 20) / 2 = 70
    expect(rectsOf(g)).toEqual([
      { x: 120, y: 60, width: 70, height: 60 },
      { x: 210, y: 60, width: 70, height: 60 },
    ]);
  });

  it('snaps every column edge to the device grid at DPR 1, 1.5 and 2', () => {
    for (const dpr of [1, 1.5, 2]) {
      const t = makeDoc();
      board(t, 'ab', {
        x: 10.3,
        y: 20.7,
        width: 145,
        height: 61.1,
        layout: layout({ columns: 3, gutter: 7.3, margins: { top: 3.3, right: 4.4, bottom: 5.5, left: 6.6 } }),
      });
      const rects = rectsOf(layoutGrids(t.doc, PAGE, frame(1, 0, 0, dpr))[0]);
      expect(rects).toHaveLength(3);
      for (const r of rects) {
        for (const v of [r.x, r.y, r.x + r.width, r.y + r.height]) {
          expect(isDeviceAligned(v, dpr)).toBe(true);
        }
      }
    }
  });

  it('draws nothing for a degenerate grid: columns that do not fit, or margins taller than the artboard', () => {
    const t = makeDoc();
    board(t, 'a', { width: 100, layout: layout({ columns: 12, gutter: 20 }) });
    board(t, 'b', { width: 100, layout: layout({ margins: { top: 0, right: 60, bottom: 0, left: 40 } }) });
    board(t, 'c', { height: 64, layout: layout({ margins: { top: 40, right: 0, bottom: 24, left: 0 } }) });
    expect(layoutGrids(t.doc, PAGE, frame())).toEqual([]);
  });
});

describe('layoutGrids: square grid', () => {
  it('anchors lines at the artboard origin, skips the edge lines, and snaps them on k + 0.5 at DPR 1', () => {
    const t = makeDoc();
    board(t, 'ab', { x: 100, y: 50, width: 96, height: 64, square: square({ size: 8 }) });
    const [g] = layoutGrids(t.doc, PAGE, frame());
    expect(g).toMatchObject({ kind: 'square', step: 1, count: 11 + 7, axisAligned: true });
    const rects = rectsOf(g);
    const vertical = rects.filter((r) => r.width === 1);
    const horizontal = rects.filter((r) => r.height === 1);
    // Line centers on k + 0.5: the 1 px line fills the pixel column at 100 + 8k.
    expect(vertical.map((r) => r.x + r.width / 2)).toEqual(Array.from({ length: 11 }, (_, i) => 108.5 + 8 * i));
    expect(vertical.every((r) => r.y === 50 && r.height === 64)).toBe(true);
    expect(horizontal.map((r) => r.y + r.height / 2)).toEqual(Array.from({ length: 7 }, (_, i) => 58.5 + 8 * i));
    expect(horizontal.every((r) => r.x === 100 && r.width === 96)).toBe(true);
    // No line on the edges (x = 100, x = 196).
    expect(vertical.some((r) => r.x === 100 || r.x === 196)).toBe(false);
  });

  it('centers lines on whole CSS px at DPR 2, two device pixels thick, and on device pixels at DPR 1.5', () => {
    const t = makeDoc();
    board(t, 'ab', { x: 100, y: 50, width: 96, height: 64, square: square({ size: 8 }) });
    const at2 = rectsOf(layoutGrids(t.doc, PAGE, frame(1, 0, 0, 2))[0]);
    expect(at2[0]).toEqual({ x: 107.5, y: 50, width: 1, height: 64 });
    const at15 = rectsOf(layoutGrids(t.doc, PAGE, frame(1, 0, 0, 1.5))[0]);
    for (const r of at15) {
      expect(isDeviceAligned(r.x, 1.5) && isDeviceAligned(r.y, 1.5)).toBe(true);
      expect(Math.min(r.width, r.height) * 1.5).toBeCloseTo(2, 9);
    }
  });

  it('picks the LOD step just above and below each power of two, and hides past 64', () => {
    for (let k = 0; k <= 6; k += 1) {
      const at = SQUARE_GRID_MIN_CELL / 2 ** k;
      expect(squareGridStep(at)).toBe(2 ** k);
      expect(squareGridStep(at * 1.001)).toBe(2 ** k);
      expect(squareGridStep(at * 0.999)).toBe(k === 6 ? 0 : 2 ** (k + 1));
    }
    expect(squareGridStep(SQUARE_GRID_HIDE_CELL)).toBe(64);
    expect(squareGridStep(SQUARE_GRID_HIDE_CELL * 0.999)).toBe(0);
    expect(squareGridStep(100)).toBe(1);
    expect(squareGridStep(0)).toBe(0);
    expect(squareGridStep(Number.NaN)).toBe(0);
  });

  it('thins the grid when zoomed out, keeping it anchored at the origin, and hides it past step 64', () => {
    const t = makeDoc();
    board(t, 'ab', { x: 13, y: 0, width: 1000, height: 1000, square: square({ size: 1 }) });
    // 1 px cells: every 8th line.
    const [g] = layoutGrids(t.doc, PAGE, frame(1, 0, 0, 1, 2000, 2000));
    expect(g?.step).toBe(8);
    const xs = rectsOf(g)
      .filter((r) => r.width === 1)
      .map((r) => r.x);
    expect(xs[0]).toBe(13 + 8);
    expect(xs.every((x) => (x - 13) % 8 === 0)).toBe(true);
    // Zoom 0.5 with 8 px cells: 4 px on screen, step 2.
    const t2 = makeDoc();
    board(t2, 'ab', { width: 1000, height: 1000, square: square({ size: 8 }) });
    expect(layoutGrids(t2.doc, PAGE, frame(0.5))[0]?.step).toBe(2);
    // 0.1 px cells: hidden.
    expect(layoutGrids(t.doc, PAGE, frame(0.1))).toEqual([]);
  });

  it('starts a thinned, partly visible grid on a multiple of the step', () => {
    const t = makeDoc();
    board(t, 'ab', { width: 4000, height: 100, square: square({ size: 1 }) });
    // Visible from local x = 37: the first drawn line is at 40 (step 8).
    const g = layoutGrids(t.doc, PAGE, frame(1, -37, 0, 1, 200, 100))[0];
    const xs = rectsOf(g)
      .filter((r) => r.width === 1)
      .map((r) => r.x + 37);
    expect(xs[0]).toBe(40);
    expect(xs.every((x) => x % 8 === 0)).toBe(true);
  });

  it('judges the cell by the artboard scale too', () => {
    const t = makeDoc();
    board(t, 'ab', { width: 500, height: 500, transform: [0.5, 0, 0, 0.5, 0, 0], square: square({ size: 8 }) });
    expect(layoutGrids(t.doc, PAGE, frame())[0]?.step).toBe(2);
  });
});

describe('layoutGrids: culling and visibility', () => {
  it('generates only the lines that cross the canvas, and skips off-canvas artboards', () => {
    const t = makeDoc();
    board(t, 'big', { width: 100_000, height: 100_000, square: square({ size: 10 }) });
    board(t, 'far', { x: 5000, y: 5000, square: square(), layout: layout(), guides: [vertical(10)] });
    const grids = layoutGrids(t.doc, PAGE, frame(1, -50_000, -50_000, 1, 200, 100));
    expect(grids).toHaveLength(1);
    const g = grids[0] as GridLayout;
    expect(g.id).toBe('big');
    expect(g.count).toBeLessThanOrEqual(22 + 12);
    for (const r of rectsOf(g)) {
      expect(r.x >= 0 && r.y >= 0 && r.x + r.width <= 200 && r.y + r.height <= 100).toBe(true);
    }
    expect(layoutGuides(t.doc, PAGE, frame(1, -50_000, -50_000, 1, 200, 100))).toEqual([]);
  });

  it('draws nothing for a hidden grid, a hidden artboard, or a view option that is off', () => {
    const t = makeDoc();
    board(t, 'a', { layout: layout({ visible: false }), square: square({ visible: false }) });
    board(t, 'b', { x: 200, visible: false, layout: layout(), square: square(), guides: [vertical(10)] });
    expect(layoutGrids(t.doc, PAGE, frame())).toEqual([]);
    expect(layoutGuides(t.doc, PAGE, frame())).toEqual([]);

    const u = makeDoc();
    board(u, 'ab', { layout: layout(), square: square(), guides: [vertical(10)] });
    u.doc.pages[0]!.guides = [vertical(500)];
    const all = layoutGrids(u.doc, PAGE, frame());
    expect(all.map((g) => g.kind)).toEqual(['layout', 'square']);
    const off = (o: object) => ({ ...DEFAULT_VIEW_OPTIONS, ...o });
    expect(layoutGrids(u.doc, PAGE, frame(), off({ showLayoutGrids: false })).map((g) => g.kind)).toEqual(['square']);
    expect(layoutGrids(u.doc, PAGE, frame(), off({ showSquareGrids: false })).map((g) => g.kind)).toEqual(['layout']);
    expect(layoutGrids(u.doc, PAGE, frame(), off({ showLayoutGrids: false, showSquareGrids: false }))).toEqual([]);
    expect(layoutGuides(u.doc, PAGE, frame())).toHaveLength(2);
    expect(layoutGuides(u.doc, PAGE, frame(), off({ showGuides: false }))).toEqual([]);
    // Guides are independent of the grid switches.
    expect(layoutGuides(u.doc, PAGE, frame(), off({ showLayoutGrids: false, showSquareGrids: false }))).toHaveLength(2);
  });

  it('orders all layout grids before all square grids, each in artboard order', () => {
    const t = makeDoc();
    board(t, 'a', { layout: layout(), square: square() });
    board(t, 'b', { x: 200, layout: layout(), square: square() });
    expect(layoutGrids(t.doc, PAGE, frame()).map((g) => `${g.kind}:${g.id}`)).toEqual([
      'layout:a',
      'layout:b',
      'square:a',
      'square:b',
    ]);
  });

  it(`stops at ${MAX_GRID_RECTS_PER_FRAME} rects per frame`, () => {
    const t = makeDoc();
    for (let i = 0; i < 50; i += 1) {
      board(t, `ab${i}`, { x: (i % 10) * 900, y: Math.floor(i / 10) * 900, width: 800, height: 800, square: square() });
    }
    const grids = layoutGrids(t.doc, PAGE, frame(1, 0, 0, 1, 10_000, 10_000));
    const total = grids.reduce((n, g) => n + g.count, 0);
    // 99 + 99 lines each: 41 artboards fit.
    expect(grids[0]?.count).toBe(198);
    expect(total).toBeLessThanOrEqual(MAX_GRID_RECTS_PER_FRAME);
    expect(grids).toHaveLength(Math.floor(MAX_GRID_RECTS_PER_FRAME / 198));
  });

  it('follows a new document object', () => {
    const t = makeDoc();
    board(t, 'ab', { square: square() });
    expect(layoutGrids(t.doc, PAGE, frame())).toHaveLength(1);
    const next = structuredClone(t.doc);
    (next.nodes.ab as { grid: object }).grid = {};
    expect(layoutGrids(next, PAGE, frame())).toEqual([]);
    expect(layoutGrids(t.doc, PAGE, frame())).toHaveLength(1);
    expect(layoutGrids(t.doc, 'no-such-page', frame())).toEqual([]);
  });
});

describe('layoutGrids and layoutGuides: rotated artboards', () => {
  const turn = (radians: number, x: number, y: number) => multiply(translateM(x, y), rotate(radians));

  it('takes the snapped path for a quarter turn: local vertical lines run horizontally on screen', () => {
    const t = makeDoc();
    // 90°: local (x, y) goes to (300 − y, 100 + x).
    board(t, 'ab', {
      width: 96,
      height: 64,
      transform: turn(Math.PI / 2, 300, 100),
      square: square({ size: 32 }),
      layout: layout({ columns: 2, gutter: 16 }),
      guides: [vertical(20)],
    });
    const [lay, sq] = layoutGrids(t.doc, PAGE, frame());
    expect(lay?.axisAligned).toBe(true);
    expect(lay?.polygons).toEqual([]);
    // Columns x 0..40 and 56..96 become rows y 100..140 and 156..196, across x 236..300.
    expect(rectsOf(lay)).toEqual([
      { x: 236, y: 100, width: 64, height: 40 },
      { x: 236, y: 156, width: 64, height: 40 },
    ]);
    // Local x = 32, 64 → screen y = 132, 164 (horizontal); local y = 32 → screen x = 268 (vertical).
    expect(rectsOf(sq)).toEqual([
      { x: 236, y: 132, width: 64, height: 1 },
      { x: 236, y: 164, width: 64, height: 1 },
      { x: 268, y: 100, width: 1, height: 96 },
    ]);
    const [g] = layoutGuides(t.doc, PAGE, frame());
    expect(g).toMatchObject({ scope: 'ab', index: 0, orientation: 'vertical', rect: { x: 236, y: 120, width: 64 } });
    expect(g?.at).toBeCloseTo(120, 9);
  });

  it('draws polygons, unsnapped, for a 30° turn', () => {
    const t = makeDoc();
    board(t, 'ab', {
      width: 96,
      height: 64,
      transform: turn(Math.PI / 6, 300, 100),
      square: square({ size: 32 }),
      layout: layout({ columns: 2, gutter: 16 }),
      guides: [vertical(20), horizontal(10)],
    });
    const [lay, sq] = layoutGrids(t.doc, PAGE, frame(1, 0, 0, 2));
    expect(lay).toMatchObject({ axisAligned: false, rects: [], count: 2 });
    expect(lay?.polygons.every((p) => p.length === 8)).toBe(true);
    expect(sq).toMatchObject({ axisAligned: false, rects: [], count: 3, lineWidth: 1 });
    expect(sq?.polygons.every((p) => p.length === 4)).toBe(true);
    // The first column's first corner is the artboard origin.
    expect(lay?.polygons[0]?.[0]).toBeCloseTo(300, 9);
    expect(lay?.polygons[0]?.[1]).toBeCloseTo(100, 9);
    const guides = layoutGuides(t.doc, PAGE, frame());
    expect(guides).toHaveLength(2);
    expect(guides.every((g) => g.rect === null && Number.isNaN(g.at) && g.points.length === 4)).toBe(true);
  });
});

function vertical(position: number): Guide {
  return { orientation: 'vertical', position };
}
function horizontal(position: number): Guide {
  return { orientation: 'horizontal', position };
}

describe('layoutGuides', () => {
  it('spans a page guide across the canvas and an artboard guide across its artboard only', () => {
    const t = makeDoc();
    board(t, 'ab', { x: 100, y: 50, width: 96, height: 64, guides: [vertical(20), horizontal(10)] });
    t.doc.pages[0]!.guides = [vertical(400), horizontal(300)];
    const f = frame(1, 0, 0, 1, 600, 400);
    const guides = layoutGuides(t.doc, PAGE, f);
    expect(guides.map((g) => `${g.scope}:${g.index}`)).toEqual(['ab:0', 'ab:1', 'page:0', 'page:1']);
    expect(guides[0]).toEqual({
      scope: 'ab',
      index: 0,
      orientation: 'vertical',
      at: 120,
      rect: { x: 120, y: 50, width: 1, height: 64 },
      points: [120, 50, 120, 114],
    });
    expect(guides[1]?.rect).toEqual({ x: 100, y: 60, width: 96, height: 1 });
    expect(guides[2]).toEqual({
      scope: 'page',
      index: 0,
      orientation: 'vertical',
      at: 400,
      rect: { x: 400, y: 0, width: 1, height: 400 },
      points: [400, 0, 400, 400],
    });
    expect(guides[3]?.rect).toEqual({ x: 0, y: 300, width: 600, height: 1 });
  });

  it('follows pan and zoom and snaps at DPR 2 (centered on whole CSS px, two device pixels thick)', () => {
    const t = makeDoc();
    t.doc.pages[0]!.guides = [vertical(100.3)];
    const [g] = layoutGuides(t.doc, PAGE, frame(2, 10, 0, 2, 600, 400));
    expect(g?.at).toBeCloseTo(210.6, 9);
    expect(g?.rect).toEqual({ x: 210, y: 0, width: 1, height: 400 });
    const [g1] = layoutGuides(t.doc, PAGE, frame(2, 10, 0, 1, 600, 400));
    expect(g1?.rect).toEqual({ x: 211, y: 0, width: 1, height: 400 });
  });

  it('skips artboard guides outside the artboard, keeps those on its edges, and culls off-canvas page guides', () => {
    const t = makeDoc();
    board(t, 'ab', {
      width: 96,
      height: 64,
      guides: [vertical(-1), vertical(0), vertical(96), vertical(97), horizontal(65)],
    });
    t.doc.pages[0]!.guides = [vertical(-15), vertical(5000), horizontal(Number.POSITIVE_INFINITY)];
    const guides = layoutGuides(t.doc, PAGE, frame(1, 10, 10, 1, 600, 400));
    expect(guides.map((g) => `${g.scope}:${g.index}`)).toEqual(['ab:1', 'ab:2']);
  });

  it('is never hit by hitTestOverlay', () => {
    const t = makeDoc();
    board(t, 'ab', { x: 100, y: 50, guides: [vertical(20)], square: square() });
    t.doc.pages[0]!.guides = [vertical(400)];
    const layout = drawOverlay(new RecordingBackend(), { doc: t.doc, pageId: PAGE, frame: frame(), font: null });
    expect(layout.guides).toHaveLength(2);
    expect(hitTestOverlay(layout, { x: 120.5, y: 60 })).toBeNull();
    expect(hitTestOverlay(layout, { x: 400.5, y: 600 })).toBeNull();
  });
});

describe('drawOverlay: grids and guides', () => {
  function scene() {
    const t = makeDoc();
    board(t, 'ab', {
      x: 20,
      y: 40,
      width: 300,
      height: 200,
      name: 'Home',
      layout: layout({ columns: 3 }),
      square: square({ size: 50 }),
      guides: [vertical(100), horizontal(20)],
    });
    t.add(
      'rectangle',
      'r',
      { width: 60, height: 40, transform: translateM(30, 30), fills: [], strokes: [] } as never,
      'ab',
    );
    t.doc.pages[0]!.guides = [vertical(500), horizontal(10)];
    return t;
  }

  it('draws columns, square lines, artboard guides, page guides, titles, hover, selection, handles in one block', () => {
    const t = scene();
    const rec = new RecordingBackend();
    const f = frame(1, 0, 0, 1, 600, 400);
    drawScene(rec, t.doc, PAGE, f);
    const sceneOps = rec.calls.length;
    const layout = drawOverlay(rec, { doc: t.doc, pageId: PAGE, frame: f, font, selection: ['r'], hoverId: 'ab' });
    const ops = rec.calls.slice(sceneOps).map((c) => c.op);
    expect(ops).toEqual([
      'save',
      'concat',
      'drawOverlayRects', // layout columns
      'drawOverlayRects', // square lines
      'drawOverlayRects', // artboard guides
      'drawOverlayRects', // page guides
      'drawText',
      'drawOverlayRect', // hover
      'drawOverlayRect', // selection box
      ...Array(8).fill('drawOverlayRect'), // handles
      'restore',
    ]);
    expect(rec.balanced).toBe(true);
    const overlay = rec.calls.slice(sceneOps);
    expect(overlay.some((c) => c.op === 'drawShape' || c.op === 'clipRect' || c.op === 'clipShape')).toBe(false);
    const batches = overlay.filter((c) => c.op === 'drawOverlayRects') as Extract<
      (typeof rec.calls)[number],
      { op: 'drawOverlayRects' }
    >[];
    expect(batches[0]?.fill).toEqual(parseColor(LAYOUT_COLOR));
    expect(batches[0]?.rects).toHaveLength(3 * 4);
    expect(batches[1]?.fill).toEqual(parseColor(SQUARE_COLOR));
    expect(batches[1]?.rects).toHaveLength((5 + 3) * 4);
    expect(batches[2]?.fill).toEqual(parseColor(GUIDE_COLOR));
    expect(batches[2]?.rects).toHaveLength(2 * 4);
    expect(batches[3]?.fill).toEqual(parseColor(GUIDE_COLOR));
    expect(batches[3]?.rects).toHaveLength(2 * 4);
    expect(layout.grids).toHaveLength(2);
    expect(layout.guides).toHaveLength(4);
  });

  it('draws one batch per grid across artboards', () => {
    const t = makeDoc();
    board(t, 'a', { layout: layout(), square: square() });
    board(t, 'b', { x: 200, layout: layout(), square: square() });
    const rec = new RecordingBackend();
    drawOverlay(rec, { doc: t.doc, pageId: PAGE, frame: frame(), font: null });
    expect(rec.calls.filter((c) => c.op === 'drawOverlayRects')).toHaveLength(4);
  });

  it('draws a rotated artboard grid and guides as polygons in CSS px with the DPR scale', () => {
    const t = makeDoc();
    board(t, 'ab', {
      width: 96,
      height: 64,
      transform: multiply(translateM(300, 100), rotate(0.5)),
      layout: layout({ columns: 2 }),
      square: square({ size: 32 }),
      guides: [vertical(20)],
    });
    const rec = new RecordingBackend();
    drawOverlay(rec, { doc: t.doc, pageId: PAGE, frame: frame(1, 0, 0, 2), font: null });
    expect(rec.calls[1]).toEqual({ op: 'concat', m: [2, 0, 0, 2, 0, 0] });
    expect(rec.calls.some((c) => c.op === 'drawOverlayRects')).toBe(false);
    const polys = rec.calls.filter((c) => c.op === 'drawOverlayPolygon') as Extract<
      (typeof rec.calls)[number],
      { op: 'drawOverlayPolygon' }
    >[];
    // 2 columns (filled), 3 lines and 1 guide (stroked, 1 CSS px = 2 device px).
    expect(polys).toHaveLength(2 + 3 + 1);
    expect(polys.slice(0, 2).every((p) => p.closed && p.fill !== null && p.stroke === null)).toBe(true);
    expect(polys.slice(2).every((p) => !p.closed && p.fill === null && p.stroke?.width === 1)).toBe(true);
    expect(polys[5]?.stroke?.color).toEqual(parseColor(GUIDE_COLOR));
  });

  it('draws nothing extra for a document without grids or guides, or with every view option off', () => {
    const plain = makeDoc();
    board(plain, 'ab', { name: 'Home' });
    const a = new RecordingBackend();
    const b = new RecordingBackend();
    drawOverlay(a, { doc: plain.doc, pageId: PAGE, frame: frame(), font });
    drawOverlay(b, { doc: plain.doc, pageId: PAGE, frame: frame(), font, view: DEFAULT_VIEW_OPTIONS });
    expect(b.calls).toEqual(a.calls);

    const t = scene();
    const off = new RecordingBackend();
    const layout = drawOverlay(off, {
      doc: t.doc,
      pageId: PAGE,
      frame: frame(),
      font: null,
      view: { ...DEFAULT_VIEW_OPTIONS, showGuides: false, showLayoutGrids: false, showSquareGrids: false },
    });
    expect(off.calls).toEqual([]);
    expect(layout.grids).toEqual([]);
    expect(layout.guides).toEqual([]);
  });
});
