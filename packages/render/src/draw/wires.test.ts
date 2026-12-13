import type { Interaction } from '@bp/model';
import { describe, expect, it } from 'vitest';
import { buildParentIndex } from '../geometry/bounds';
import { multiply, rotate, translate } from '../matrix';
import { makeDoc, PAGE, RecordingBackend, translateM, type Call, type TestDoc } from '../test-helpers';
import type { FrameInfo } from './backend';
import { DEFAULT_VIEW_OPTIONS, type PrototypeWires } from './grids';
import { drawOverlay, hitTestOverlay, type OverlayLayout } from './overlay';
import { parseColor } from './paint';
import {
  WIRE_ALPHA_DIM,
  WIRE_ARROW_SIZE,
  WIRE_ARROW_WIDTH,
  WIRE_COLOR,
  WIRE_END_INSET,
  WIRE_MAX_TANGENT,
  WIRE_MIN_TANGENT,
  WIRE_START_DOT_RADIUS,
  WIRE_START_FILL,
  WIRE_START_STROKE,
  WIRE_WIDTH,
  WIRE_WIDTH_SELECTED,
} from './theme';
import { layoutWires, MAX_WIRES_PER_FRAME, wireCurve, type WireLayout } from './wires';

function frame(zoom = 1, panX = 0, panY = 0, dpr = 1, cssWidth = 1000, cssHeight = 800): FrameInfo {
  return { viewport: { zoom, panX, panY }, dpr, cssWidth, cssHeight };
}

let nextId = 0;
function link(
  destinationId: string,
  type: 'transition' | 'autoAnimate' | 'overlay' | 'scrollTo' | 'previous' = 'transition',
): Interaction {
  const id = `i${(nextId += 1)}`;
  const trigger = { type: 'tap' as const };
  if (type === 'previous') {
    return { id, trigger, action: { type } };
  }
  if (type === 'scrollTo') {
    return { id, trigger, action: { type, destinationId } };
  }
  return { id, trigger, action: { type, destinationId, animation: 'none', easing: 'linear', duration: 0 } };
}

function board(
  t: TestDoc,
  id: string,
  x: number,
  y: number,
  w = 200,
  h = 300,
  props: Record<string, unknown> = {},
): void {
  t.add('artboard', id, { name: id, width: w, height: h, transform: translateM(x, y), ...props } as never);
}

function rectIn(
  t: TestDoc,
  id: string,
  parent: string,
  x: number,
  y: number,
  w: number,
  h: number,
  props: Record<string, unknown> = {},
): void {
  t.add(
    'rectangle',
    id,
    { width: w, height: h, transform: translateM(x, y), fills: [], strokes: [], ...props } as never,
    parent,
  );
}

function wiresOf(t: TestDoc, mode: PrototypeWires, selection: string[] = [], f: FrameInfo = frame()): WireLayout[] {
  return layoutWires(t.doc, buildParentIndex(t.doc), PAGE, selection, f, mode);
}

/** Two artboards a (0,0) and b (400,100), and a button on a at (150, 40) 40 x 20 linking to b. */
function pair(extra: (t: TestDoc) => void = () => {}): TestDoc {
  const t = makeDoc();
  board(t, 'a', 0, 0);
  board(t, 'b', 400, 100);
  rectIn(t, 'btn', 'a', 150, 40, 40, 20, { interactions: [link('b')] });
  extra(t);
  return t;
}

describe('wireCurve', () => {
  it('leaves and arrives horizontally, with the handle at half the horizontal distance', () => {
    const [p0, c1, c2, p3] = wireCurve({ x: 100, y: 50 }, { x: 500, y: 300 });
    expect(c1).toEqual({ x: 300, y: 50 });
    expect(c2).toEqual({ x: 300, y: 300 });
    expect(p0).toEqual({ x: 100, y: 50 });
    expect(p3).toEqual({ x: 500, y: 300 });
  });

  it('clamps the handle at both bounds', () => {
    const near = wireCurve({ x: 0, y: 0 }, { x: 10, y: 0 });
    expect(near[1].x).toBe(WIRE_MIN_TANGENT);
    expect(near[2].x).toBe(10 - WIRE_MIN_TANGENT);
    const far = wireCurve({ x: 0, y: 0 }, { x: 5000, y: 0 });
    expect(far[1].x).toBe(WIRE_MAX_TANGENT);
    expect(far[2].x).toBe(5000 - WIRE_MAX_TANGENT);
  });

  it('loops out the right and in from the left when the destination is behind the source', () => {
    const [p0, c1, c2, p3] = wireCurve({ x: 500, y: 100 }, { x: 100, y: 200 });
    expect(c1.x).toBeGreaterThan(p0.x);
    expect(c2.x).toBeLessThan(p3.x);
  });
});

describe('layoutWires: endpoints', () => {
  it('starts at the right-edge midpoint of the source and lands inset below the artboard top', () => {
    const [w] = wiresOf(pair(), 'all');
    expect(w?.start).toEqual({ x: 190, y: 50 });
    expect(w?.end).toEqual({ x: 400, y: 100 + WIRE_END_INSET });
    expect(w).toMatchObject({ sourceId: 'btn', destinationId: 'b', action: 'transition' });
  });

  it('follows pan and zoom, with a constant landing inset in screen px', () => {
    const [w] = wiresOf(pair(), 'all', [], frame(0.5, 10, 20));
    expect(w?.start).toEqual({ x: 105, y: 45 });
    expect(w?.end).toEqual({ x: 210, y: 70 + WIRE_END_INSET });
  });

  it('clamps the landing to half the height of a tiny artboard', () => {
    const t = pair();
    t.doc.nodes.b = { ...(t.doc.nodes.b as object), height: 30 } as never;
    const [w] = wiresOf(t, 'all');
    expect(w?.end.y).toBe(100 + 15);
  });

  it('starts from the visual right edge of a rotated source and a nested one', () => {
    const t = pair((u) => {
      rectIn(u, 'turned', 'a', 0, 0, 60, 20, {
        transform: multiply(translate(100, 150), multiply(rotate(Math.PI / 6), translate(-30, -10))),
        interactions: [link('b')],
      });
      u.add('group', 'g', { transform: translateM(20, 200) } as never, 'a');
      rectIn(u, 'deep', 'g', 10, 10, 30, 30, { interactions: [link('b')] });
    });
    const ws = wiresOf(t, 'all');
    const turned = ws.find((w) => w.sourceId === 'turned');
    const half = Math.cos(Math.PI / 6) * 30 + Math.sin(Math.PI / 6) * 10;
    expect(turned?.start.x).toBeCloseTo(100 + half, 6);
    expect(turned?.start.y).toBeCloseTo(150, 6);
    const deep = ws.find((w) => w.sourceId === 'deep');
    expect(deep?.start).toEqual({ x: 60, y: 225 });
  });

  it('ends a scrollTo at the left-edge midpoint of its target', () => {
    const t = pair((u) => {
      rectIn(u, 'target', 'b', 30, 60, 80, 40);
      rectIn(u, 'jump', 'a', 10, 10, 20, 20, { interactions: [link('target', 'scrollTo')] });
    });
    const w = wiresOf(t, 'all').find((x) => x.sourceId === 'jump');
    expect(w).toMatchObject({ action: 'scrollTo', destinationId: 'target' });
    expect(w?.end).toEqual({ x: 430, y: 100 + 60 + 20 });
  });

  it('puts the polyline end at the arrow base and the tip on the device grid', () => {
    for (const dpr of [1, 1.5, 2]) {
      const t = makeDoc();
      board(t, 'a', 0.3, 0.3);
      board(t, 'b', 400.37, 100.41, 200, 300);
      rectIn(t, 'btn', 'a', 150, 40, 40, 20, { interactions: [link('b')] });
      const [w] = wiresOf(t, 'all', [], frame(1, 0, 0, dpr));
      const pts = w?.points as number[];
      expect(pts.slice(-2)).toEqual([(w?.end.x as number) - WIRE_ARROW_SIZE, w?.end.y]);
      expect(Math.abs((w?.end.x as number) * dpr - Math.round((w?.end.x as number) * dpr))).toBeLessThan(1e-9);
      expect(Math.abs((w?.end.y as number) * dpr - Math.round((w?.end.y as number) * dpr))).toBeLessThan(1e-9);
      expect(w?.arrow.slice(0, 2)).toEqual([w?.end.x, w?.end.y]);
      expect(w?.arrow[3]).toBe((w?.end.y as number) - WIRE_ARROW_WIDTH / 2);
      expect(w?.arrow[5]).toBe((w?.end.y as number) + WIRE_ARROW_WIDTH / 2);
      expect(pts.slice(0, 2)).toEqual([w?.start.x, w?.start.y]);
    }
  });

  it('flattens longer curves into more segments, within bounds', () => {
    const near = makeDoc();
    board(near, 'a', 0, 0, 20, 20);
    board(near, 'b', 30, 0, 20, 20);
    near.doc.nodes.a = { ...(near.doc.nodes.a as object), interactions: [link('b')] } as never;
    const short = wiresOf(near, 'all')[0]?.points.length as number;
    expect(short / 2 - 1).toBeGreaterThanOrEqual(4);
    const long = pair();
    const mid = wiresOf(long, 'all', [], frame(0.5))[0]?.points.length as number;
    const far = wiresOf(long, 'all', [], frame(0.05))[0]?.points.length as number;
    expect(mid).toBeGreaterThan(short);
    expect(far).toBeLessThan(mid);
    expect(mid / 2 - 1).toBeLessThanOrEqual(64);
  });
});

describe('layoutWires: which interactions draw', () => {
  it('draws nothing for previous, or for a missing, hidden, non-artboard or other-page destination', () => {
    const t = makeDoc();
    board(t, 'a', 0, 0);
    board(t, 'hidden', 300, 0, 200, 300, { visible: false });
    board(t, 'ok', 600, 0);
    rectIn(t, 'notBoard', 'ok', 0, 0, 10, 10);
    board(t, 'elsewhere', 0, 0);
    // `elsewhere` lives on a second page.
    t.doc.pages[0]?.children.splice(t.doc.pages[0].children.indexOf('elsewhere'), 1);
    t.doc.pages.push({ id: 'p2', name: 'Page 2', children: ['elsewhere'] });
    rectIn(t, 'btn', 'a', 10, 10, 20, 20, {
      interactions: [
        link('', 'previous'),
        link('missing'),
        link('hidden'),
        link('notBoard'),
        link('elsewhere'),
        link('hasOwnProperty'),
        link('toString', 'scrollTo'),
        link('missing', 'scrollTo'),
      ],
    });
    expect(wiresOf(t, 'all')).toEqual([]);
  });

  it('still draws a valid link that sits next to broken ones', () => {
    const t = pair((u) => {
      u.doc.nodes.btn = {
        ...(u.doc.nodes.btn as object),
        interactions: [link('missing'), link('b', 'overlay'), link('', 'previous')],
      } as never;
    });
    expect(wiresOf(t, 'all').map((w) => [w.destinationId, w.action])).toEqual([['b', 'overlay']]);
  });

  it('draws nothing when the source or one of its ancestors is hidden', () => {
    const hiddenBoard = pair((u) => {
      u.doc.nodes.a = { ...(u.doc.nodes.a as object), visible: false } as never;
    });
    expect(wiresOf(hiddenBoard, 'all')).toEqual([]);
    const hiddenSource = pair((u) => {
      u.doc.nodes.btn = { ...(u.doc.nodes.btn as object), visible: false } as never;
    });
    expect(wiresOf(hiddenSource, 'all')).toEqual([]);
  });

  it('skips an artboard linking to itself, but draws a node linking to its own artboard', () => {
    const t = makeDoc();
    board(t, 'a', 0, 0, 200, 300, { interactions: [link('a')] });
    rectIn(t, 'btn', 'a', 150, 40, 40, 20, { interactions: [link('a')] });
    const ws = wiresOf(t, 'all');
    expect(ws.map((w) => w.sourceId)).toEqual(['btn']);
    expect(ws[0]?.end.x).toBe(0);
    expect(ws[0]?.start.x).toBeGreaterThan(ws[0]?.end.x as number);
  });

  it('collapses interactions with the same source and destination into the first', () => {
    const t = pair((u) => {
      const btn = u.doc.nodes.btn as { interactions: Interaction[] };
      btn.interactions.push(link('b', 'overlay'));
    });
    const ws = wiresOf(t, 'all');
    expect(ws).toHaveLength(1);
    expect(ws[0]?.interactionId).toBe((t.doc.nodes.btn as { interactions: Interaction[] }).interactions[0]?.id);
    expect(ws[0]?.action).toBe('transition');
  });

  it('draws the interactions of nodes inside a symbol instance, and a repeat-grid template once', () => {
    const t = pair((u) => {
      u.add('symbolInstance', 'inst', { masterId: 'm', stateId: 's', transform: translateM(10, 100) } as never, 'a');
      rectIn(u, 'inInst', 'inst', 5, 5, 30, 30, { sourceId: 'm1', interactions: [link('b')] });
      // The template cell is created on the page first: a repeat grid needs its one child at creation.
      rectIn(u, 'cell', 'a', 0, 0, 20, 20, { interactions: [link('b')] });
      (u.doc.nodes.a as { children: string[] }).children.splice(
        (u.doc.nodes.a as { children: string[] }).children.indexOf('cell'),
        1,
      );
      u.add(
        'repeatGrid',
        'grid',
        {
          width: 100,
          height: 100,
          colGap: 10,
          rowGap: 10,
          children: ['cell'],
          transform: translateM(50, 200),
        } as never,
        'a',
      );
    });
    const ws = wiresOf(t, 'all');
    expect(ws.filter((w) => w.sourceId === 'inInst')).toHaveLength(1);
    expect(ws.filter((w) => w.sourceId === 'cell')).toHaveLength(1);
    expect(ws.find((w) => w.sourceId === 'inInst')?.start).toEqual({ x: 45, y: 120 });
    expect(ws.find((w) => w.sourceId === 'cell')?.start).toEqual({ x: 70, y: 210 });
  });
});

describe('layoutWires: modes and selection', () => {
  function three(): TestDoc {
    const t = pair((u) => {
      rectIn(u, 'other', 'a', 10, 200, 40, 20, { interactions: [link('b')] });
      rectIn(u, 'plain', 'b', 10, 10, 40, 20);
      u.add('artboard', 'c', { width: 100, height: 100, transform: translateM(0, 500) } as never);
      rectIn(u, 'fromC', 'c', 10, 10, 40, 20, { interactions: [link('a')] });
    });
    return t;
  }

  it("returns nothing for 'off'", () => {
    expect(wiresOf(three(), 'off', ['btn'])).toEqual([]);
  });

  it("'selection' draws a selected source's wires, all in the selected style", () => {
    const ws = wiresOf(three(), 'selection', ['btn']);
    expect(ws.map((w) => w.sourceId)).toEqual(['btn']);
    expect(ws[0]?.selected).toBe(true);
    expect(wiresOf(three(), 'selection', [])).toEqual([]);
  });

  it("'selection' shows every link inside a selected artboard, not those of other artboards or into it", () => {
    const t = three();
    expect(wiresOf(t, 'selection', ['a']).map((w) => w.sourceId)).toEqual(['btn', 'other']);
    // A wire into the selected artboard (c to a) isn't shown for `a`; selecting `b` shows nothing (no outgoing links).
    expect(wiresOf(t, 'selection', ['b'])).toEqual([]);
    expect(wiresOf(t, 'selection', ['c']).map((w) => w.sourceId)).toEqual(['fromC']);
  });

  it("'all' draws every wire and marks only the selection's as selected", () => {
    const ws = wiresOf(three(), 'all', ['other']);
    expect(ws.map((w) => [w.sourceId, w.selected])).toEqual([
      ['btn', false],
      ['other', true],
      ['fromC', false],
    ]);
    expect(wiresOf(three(), 'all', ['a']).map((w) => w.selected)).toEqual([true, true, false]);
  });

  it('uses the stroke width in whole device pixels at DPR 1, 1.5 and 2', () => {
    const t = three();
    const at = (dpr: number) => wiresOf(t, 'all', ['btn'], frame(1, 0, 0, dpr)).map((w) => w.width);
    expect(at(1)).toEqual([WIRE_WIDTH_SELECTED, WIRE_WIDTH, WIRE_WIDTH]);
    expect(at(2)).toEqual([WIRE_WIDTH_SELECTED, WIRE_WIDTH, WIRE_WIDTH]);
    expect(at(1.5)).toEqual([
      Math.round(WIRE_WIDTH_SELECTED * 1.5) / 1.5,
      Math.round(WIRE_WIDTH * 1.5) / 1.5,
      Math.round(WIRE_WIDTH * 1.5) / 1.5,
    ]);
  });

  it("does not build the source list for 'selection' with nothing selected", () => {
    const t = pair();
    let reads = 0;
    const spy = new Proxy(t.doc, {
      get(target, key, receiver) {
        reads += key === 'pages' ? 1 : 0;
        return Reflect.get(target, key, receiver);
      },
    });
    expect(layoutWires(spy, buildParentIndex(t.doc), PAGE, [], frame(), 'selection')).toEqual([]);
    expect(reads).toBe(0);
    expect(layoutWires(spy, buildParentIndex(t.doc), PAGE, ['btn'], frame(), 'selection')).toHaveLength(1);
    expect(reads).toBeGreaterThan(0);
  });

  it('follows a new document object', () => {
    const t = pair();
    expect(wiresOf(t, 'all')).toHaveLength(1);
    const next = structuredClone(t.doc);
    next.nodes.btn = { ...(next.nodes.btn as object), interactions: [] } as never;
    expect(layoutWires(next, buildParentIndex(next), PAGE, [], frame(), 'all')).toEqual([]);
  });
});

describe('layoutWires: culling and the cap', () => {
  it('leaves out wires that miss the canvas and keeps those that cross it', () => {
    const t = pair();
    expect(wiresOf(t, 'all', [], frame(1, 0, 0, 1, 1000, 800))).toHaveLength(1);
    // Both ends far to the right of a small canvas.
    expect(wiresOf(t, 'all', [], frame(1, 2000, 0, 1, 1000, 800))).toEqual([]);
    expect(wiresOf(t, 'all', [], frame(1, 0, -2000, 1, 1000, 800))).toEqual([]);
    // Only the middle of the curve is on the canvas.
    expect(wiresOf(t, 'all', [], frame(1, -250, 0, 1, 100, 800))).toHaveLength(1);
  });

  it(`stops at ${MAX_WIRES_PER_FRAME} wires, in page order`, () => {
    const t = makeDoc();
    board(t, 'a', 0, 0, 100, 100);
    board(t, 'b', 300, 0, 100, 100);
    for (let i = 0; i < MAX_WIRES_PER_FRAME + 10; i += 1) {
      rectIn(t, `n${i}`, 'a', 0, 0, 10, 10, { interactions: [link('b')] });
    }
    const ws = wiresOf(t, 'all');
    expect(ws).toHaveLength(MAX_WIRES_PER_FRAME);
    expect(ws[0]?.sourceId).toBe('n0');
    expect(ws.at(-1)?.sourceId).toBe(`n${MAX_WIRES_PER_FRAME - 1}`);
  });
});

// ---- Recording backend ----

type Poly = Extract<Call, { op: 'drawOverlayPolygon' }>;

describe('drawOverlay: prototype wires', () => {
  const font = { advances: (text: string) => Array.from(text, () => 6) };

  function draw(
    t: TestDoc,
    prototypeWires: PrototypeWires,
    selection: string[] = [],
    dpr = 1,
  ): { rec: RecordingBackend; layout: OverlayLayout } {
    const rec = new RecordingBackend();
    const layout = drawOverlay(rec, {
      doc: t.doc,
      pageId: PAGE,
      frame: frame(1, 0, 0, dpr),
      font,
      selection,
      view: { ...DEFAULT_VIEW_OPTIONS, prototypeWires },
    });
    return { rec, layout };
  }

  it('draws no wire ops with the default options', () => {
    const t = pair();
    const rec = new RecordingBackend();
    drawOverlay(rec, { doc: t.doc, pageId: PAGE, frame: frame(), font, selection: ['btn'] });
    const polys = rec.calls.filter((c) => c.op === 'drawOverlayPolygon');
    expect(polys).toEqual([]);
    const off = draw(t, 'off', ['btn']);
    expect(off.rec.calls).toEqual(rec.calls);
    expect(off.layout.wires).toEqual([]);
  });

  it('draws a selected wire as one open stroked curve, one filled arrow and one dot, in one balanced block', () => {
    const t = pair();
    const { rec, layout } = draw(t, 'selection', ['btn']);
    expect(rec.balanced).toBe(true);
    expect(rec.calls.some((c) => c.op === 'drawShape')).toBe(false);
    expect(rec.calls.filter((c) => c.op === 'save')).toHaveLength(1);
    const polys = rec.calls.filter((c): c is Poly => c.op === 'drawOverlayPolygon');
    expect(polys).toHaveLength(3);
    const [curve, arrow, dot] = polys as [Poly, Poly, Poly];
    expect(curve).toMatchObject({
      closed: false,
      fill: null,
      stroke: { color: parseColor(WIRE_COLOR), width: WIRE_WIDTH_SELECTED },
    });
    expect(curve.points).toEqual([...(layout.wires[0]?.points ?? [])]);
    expect(arrow).toMatchObject({ closed: true, fill: parseColor(WIRE_COLOR), stroke: null });
    expect(arrow.points).toHaveLength(6);
    expect(dot).toMatchObject({
      closed: true,
      fill: parseColor(WIRE_START_FILL),
      stroke: { color: parseColor(WIRE_START_STROKE), width: 1 },
    });
    expect(dot.points).toHaveLength(24);
    const cx = dot.points.filter((_, i) => i % 2 === 0).reduce((a, b) => a + b, 0) / 12;
    const cy = dot.points.filter((_, i) => i % 2 === 1).reduce((a, b) => a + b, 0) / 12;
    expect(cx).toBeCloseTo(layout.wires[0]?.start.x as number, 9);
    expect(cy).toBeCloseTo(layout.wires[0]?.start.y as number, 9);
    expect(Math.hypot((dot.points[0] as number) - cx, (dot.points[1] as number) - cy)).toBeCloseTo(
      WIRE_START_DOT_RADIUS,
      9,
    );
  });

  it('draws dim wires first at the dim alpha and without a dot, then selected ones on top', () => {
    const t = pair((u) => {
      rectIn(u, 'second', 'a', 10, 200, 40, 20, { interactions: [link('b')] });
    });
    const { rec } = draw(t, 'all', ['second']);
    const polys = rec.calls.filter((c): c is Poly => c.op === 'drawOverlayPolygon');
    // btn is dim (curve, arrow), second is selected (curve, arrow, dot).
    expect(polys).toHaveLength(5);
    const dim = parseColor(WIRE_COLOR);
    const dimmed = [dim[0], dim[1], dim[2], dim[3] * WIRE_ALPHA_DIM];
    expect(polys[0]?.stroke).toEqual({ color: dimmed, width: WIRE_WIDTH });
    expect(polys[1]?.fill).toEqual(dimmed);
    expect(polys[2]?.stroke).toEqual({ color: dim, width: WIRE_WIDTH_SELECTED });
    expect(polys[4]?.fill).toEqual(parseColor(WIRE_START_FILL));
  });

  it('orders grids, guides, titles, hover, selection, wires, handles', () => {
    const t = makeDoc();
    board(t, 'a', 0, 0, 200, 300, { guides: [{ orientation: 'vertical', position: 50 }] });
    board(t, 'b', 400, 100);
    rectIn(t, 'btn', 'a', 150, 40, 40, 40, { interactions: [link('b')] });
    const rec = new RecordingBackend();
    drawOverlay(rec, {
      doc: t.doc,
      pageId: PAGE,
      frame: frame(),
      font,
      selection: ['btn'],
      hoverId: 'b',
      view: { ...DEFAULT_VIEW_OPTIONS, prototypeWires: 'selection' },
    });
    expect(rec.calls.map((c) => c.op)).toEqual([
      'save',
      'concat',
      'drawOverlayRects', // guide
      'drawText',
      'drawText',
      'drawOverlayRect', // hover
      'drawOverlayRect', // selection box
      'drawOverlayPolygon', // wire curve
      'drawOverlayPolygon', // arrow
      'drawOverlayPolygon', // start dot
      ...Array(8).fill('drawOverlayRect'), // handles
      'restore',
    ]);
    expect(rec.balanced).toBe(true);
  });

  it('draws wires without any selection in all mode and is never hit by hitTestOverlay', () => {
    const t = pair();
    const { layout } = draw(t, 'all');
    expect(layout.wires).toHaveLength(1);
    expect(hitTestOverlay(layout, { x: 300, y: 100 })).toBeNull();
    expect(hitTestOverlay(layout, layout.wires[0]?.start as { x: number; y: number })).toBeNull();
  });

  it('scales the block by the DPR and keeps CSS-px widths in whole device pixels', () => {
    const t = pair();
    const { rec } = draw(t, 'selection', ['btn'], 1.5);
    expect(rec.calls[1]).toEqual({ op: 'concat', m: [1.5, 0, 0, 1.5, 0, 0] });
    const curve = rec.calls.find((c): c is Poly => c.op === 'drawOverlayPolygon' && !c.closed);
    expect(curve?.stroke?.width).toBeCloseTo(5 / 1.5, 12);
  });
});
