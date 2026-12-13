import type { BpDocument } from '@bp/model';
import { solidPaint } from '@bp/model';
import type { CanvasKit, Surface } from 'canvaskit-wasm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { drawScene } from '../draw/draw-scene';
import { drawOverlay } from '../draw/overlay';
import { fill, makeDoc, PAGE, stroke, translateM, type TestDoc } from '../test-helpers';
import { CanvasKitBackend } from './ck-backend';
import { loadNodeCanvasKit } from './node-canvaskit';

let ck: CanvasKit;
beforeAll(async () => {
  ck = await loadNodeCanvasKit();
}, 30_000);

type Px = [number, number, number, number];

/** Draws a page into a CPU surface and returns a pixel reader (RGBA, 0..255). */
function render(doc: BpDocument, size = 100, dpr = 1, backend = new CanvasKitBackend(ck)) {
  const surface = ck.MakeSurface(size * dpr, size * dpr) as Surface;
  backend.begin(surface.getCanvas());
  drawScene(backend, doc, PAGE, { viewport: { zoom: 1, panX: 0, panY: 0 }, dpr, cssWidth: size, cssHeight: size });
  surface.flush();
  const info = {
    width: size * dpr,
    height: size * dpr,
    colorType: ck.ColorType.RGBA_8888,
    alphaType: ck.AlphaType.Unpremul,
    colorSpace: ck.ColorSpace.SRGB,
  };
  const pixels = surface.getCanvas().readPixels(0, 0, info) as Uint8Array;
  backend.end();
  surface.delete();
  return {
    px(x: number, y: number): Px {
      const i = (Math.floor(y * dpr) * size * dpr + Math.floor(x * dpr)) * 4;
      return [pixels[i] ?? -1, pixels[i + 1] ?? -1, pixels[i + 2] ?? -1, pixels[i + 3] ?? -1];
    },
  };
}

function expectColor(actual: Px, expected: Px, tolerance = 3): void {
  actual.forEach((v, i) => expect(Math.abs(v - (expected[i] as number))).toBeLessThanOrEqual(tolerance));
}

const PASTEBOARD: Px = [0xe5, 0xe5, 0xe5, 255];
const RED: Px = [255, 0, 0, 255];
const BLACK: Px = [0, 0, 0, 255];

function one(t: TestDoc) {
  return render(t.doc);
}

describe('CanvasKitBackend (CPU surface)', () => {
  it('draws the pasteboard and a filled rect', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { width: 40, height: 40, fills: fill(), strokes: [], transform: translateM(10, 10) });
    const r = one(t);
    expectColor(r.px(5, 5), PASTEBOARD);
    expectColor(r.px(30, 30), RED);
    expectColor(r.px(60, 60), PASTEBOARD);
  });

  it('scales to the device pixel ratio', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { width: 40, height: 40, fills: fill(), strokes: [], transform: translateM(10, 10) });
    const r = render(t.doc, 100, 2);
    expectColor(r.px(30, 30), RED);
    expectColor(r.px(9, 30), PASTEBOARD);
    expectColor(r.px(51, 30), PASTEBOARD);
  });

  it('rounds corners and clamps overlapping radii', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { width: 60, height: 60, cornerRadius: [30, 30, 30, 30], fills: fill(), strokes: [] });
    t.add('rectangle', 'big', {
      width: 40,
      height: 20,
      cornerRadius: [500, 500, 500, 500],
      fills: fill(),
      strokes: [],
      transform: translateM(0, 70),
    });
    const r = one(t);
    expectColor(r.px(1, 1), PASTEBOARD);
    expectColor(r.px(30, 30), RED);
    expectColor(r.px(1, 71), PASTEBOARD);
    expectColor(r.px(20, 71), RED);
    expectColor(r.px(20, 80), RED);
  });

  it('draws inside, center and outside strokes in their bands', () => {
    const t = makeDoc();
    const box = (id: string, x: number, align: 'inside' | 'center' | 'outside') =>
      t.add('rectangle', id, {
        width: 30,
        height: 30,
        fills: [],
        strokes: [stroke(10, align)],
        transform: translateM(x, 35),
      });
    box('in', 20, 'inside');
    box('mid', 60, 'center');
    box('out', 120, 'outside');
    const r = render(t.doc, 200);
    // Inside: band [20, 30) of the left edge at x=20; nothing left of the edge.
    expectColor(r.px(24, 50), BLACK);
    expectColor(r.px(16, 50), PASTEBOARD);
    expectColor(r.px(35, 50), PASTEBOARD);
    // Center: band 55..65 around the edge x=60.
    expectColor(r.px(57, 50), BLACK);
    expectColor(r.px(63, 50), BLACK);
    expectColor(r.px(52, 50), PASTEBOARD);
    expectColor(r.px(68, 50), PASTEBOARD);
    // Outside: band 110..120 left of x=120, nothing inside.
    expectColor(r.px(115, 50), BLACK);
    expectColor(r.px(125, 50), PASTEBOARD);
    expectColor(r.px(105, 50), PASTEBOARD);
  });

  it('clips to a mask and paints a radial gradient from its center', () => {
    const t = makeDoc();
    t.add('group', 'g');
    t.add('ellipse', 'm', { width: 40, height: 40, fills: fill(), strokes: [], transform: translateM(30, 30) }, 'g');
    t.add(
      'rectangle',
      'r',
      {
        width: 100,
        height: 100,
        strokes: [],
        fills: [
          {
            type: 'radial',
            visible: true,
            center: [0.5, 0.5],
            radius: [0.5, 0.5],
            stops: [
              { offset: 0, color: '#ff0000ff' },
              { offset: 1, color: '#0000ffff' },
            ],
          },
        ],
      },
      'g',
    );
    (t.doc.nodes.g as { maskId?: string }).maskId = 'm';
    const r = one(t);
    expectColor(r.px(50, 50), [255, 0, 0, 255], 8);
    expectColor(r.px(10, 10), PASTEBOARD);
    expectColor(r.px(50, 5), PASTEBOARD);
  });

  it('blends a translucent group', () => {
    const t = makeDoc();
    t.add('group', 'g', { opacity: 0.5 });
    t.add('rectangle', 'r', { width: 50, height: 50, fills: fill(), strokes: [] }, 'g');
    const p = one(t).px(25, 25);
    // 50% red over the pasteboard.
    expectColor(p, [Math.round((255 + 0xe5) / 2), Math.round(0xe5 / 2), Math.round(0xe5 / 2), 255]);
  });

  it('fills a path with the even-odd rule', () => {
    const t = makeDoc();
    t.add('path', 'p', {
      d: 'M 0 0 L 60 0 L 60 60 L 0 60 Z M 15 15 L 45 15 L 45 45 L 15 45 Z',
      fills: fill(),
      strokes: [],
      fillRule: 'evenodd',
    });
    const r = one(t);
    expectColor(r.px(5, 5), RED);
    expectColor(r.px(30, 30), PASTEBOARD);
  });

  it('draws dashed lines and clips artboard content', () => {
    const t = makeDoc();
    t.add('artboard', 'a', { width: 50, height: 50, fills: [solidPaint('#ffffffff')], strokes: [], clipContent: true });
    t.add(
      'rectangle',
      'over',
      { width: 200, height: 20, fills: fill(), strokes: [], transform: translateM(0, 10) },
      'a',
    );
    t.add('line', 'l', {
      x1: 0,
      y1: 0,
      x2: 100,
      y2: 0,
      strokes: [{ ...stroke(4, 'center'), dash: [10, 10] }],
      transform: translateM(0, 80),
    });
    const r = one(t);
    expectColor(r.px(25, 20), RED);
    expectColor(r.px(75, 20), PASTEBOARD);
    expectColor(r.px(25, 40), [255, 255, 255, 255]);
    expectColor(r.px(5, 80), BLACK);
    expectColor(r.px(15, 80), PASTEBOARD);
  });

  it('leaves no CanvasKit objects behind after a frame, and none after dispose', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { fills: fill(), strokes: [stroke(4, 'inside')] });
    t.add('path', 'p', { d: 'M 0 0 L 50 50 L 0 50 Z', fills: fill(), strokes: [stroke(2)] });
    t.add('group', 'g', { opacity: 0.5 });
    t.add('rectangle', 'r2', { fills: fill(), strokes: [], transform: translateM(50, 50) }, 'g');
    const backend = new CanvasKitBackend(ck);
    render(t.doc, 100, 1, backend);
    // Only the cached paths remain (the path node's fill/stroke shapes share one entry).
    expect(backend.liveObjects).toBe(1);
    backend.dispose();
    expect(backend.liveObjects).toBe(0);
  });

  it('refuses to draw outside a frame', () => {
    expect(() => new CanvasKitBackend(ck).save()).toThrow('outside a frame');
  });

  it('drops cached paths that went unused once the cache is large', () => {
    const backend = new CanvasKitBackend(ck);
    const surface = ck.MakeSurface(10, 10) as Surface;
    const keys = Array.from({ length: 600 }, () => ({}));
    const shape = (key: object) => ({
      kind: 'path' as const,
      key,
      commands: [
        { type: 'M' as const, x: 0, y: 0 },
        { type: 'L' as const, x: 5, y: 5 },
      ],
      fillRule: 'nonzero' as const,
    });
    const paint = {
      style: 'fill' as const,
      shader: { type: 'solid' as const, color: [1, 0, 0, 1] as [number, number, number, number] },
      opacity: 1,
    };
    backend.begin(surface.getCanvas());
    keys.forEach((k) => backend.drawShape(shape(k), paint));
    backend.end();
    expect(backend.liveObjects).toBe(600);
    backend.begin(surface.getCanvas());
    backend.drawShape(shape(keys[0] as object), paint);
    backend.end();
    expect(backend.liveObjects).toBe(1);
    backend.dispose();
    surface.delete();
  });
});

describe('CanvasKitBackend effects and blend modes (CPU surface)', () => {
  const rectAt = (t: TestDoc, id: string, x: number, y: number, props: Record<string, unknown> = {}, parent?: string) =>
    t.add(
      'rectangle',
      id,
      { width: 30, height: 30, fills: fill(), strokes: [], transform: translateM(x, y), ...props } as never,
      parent,
    );
  const shadow = (type: 'dropShadow' | 'innerShadow', x: number, y: number, blur: number) =>
    ({ type, visible: true, color: '#000000ff', x, y, blur }) as const;

  it('drops a shadow beneath the shape, offset in parent space', () => {
    const t = makeDoc();
    rectAt(t, 'r', 20, 20, { effects: [shadow('dropShadow', 12, 12, 0)] });
    const r = one(t);
    expectColor(r.px(30, 30), RED);
    expectColor(r.px(58, 58), BLACK);
    expectColor(r.px(15, 15), PASTEBOARD);
    expectColor(r.px(90, 90), PASTEBOARD);
  });

  it('darkens the inner edges for an inner shadow and leaves the outside alone', () => {
    const t = makeDoc();
    rectAt(t, 'r', 20, 20, { effects: [shadow('innerShadow', 6, 6, 0)] });
    const r = one(t);
    expect(r.px(22, 22)[0]).toBeLessThan(10);
    expectColor(r.px(22, 22), BLACK);
    expectColor(r.px(35, 35), RED);
    expectColor(r.px(15, 15), PASTEBOARD);
    expectColor(r.px(52, 52), PASTEBOARD);
  });

  it('blurs the object, spilling past its edge', () => {
    const t = makeDoc();
    rectAt(t, 'r', 30, 30, { effects: [{ type: 'objectBlur', visible: true, amount: 12 }] });
    const r = one(t);
    // A sharp rect leaves the pasteboard untouched 4px outside; the blur tints it.
    expect(r.px(26, 45)[1]).toBeLessThan(0xe5 - 10);
    expect(r.px(45, 45)[0]).toBeGreaterThan(200);
  });

  it('blurs what is behind a background blur and leaves the rest sharp', () => {
    const t = makeDoc();
    t.add('artboard', 'ab', { width: 100, height: 100, fills: [solidPaint('#ffffffff')], strokes: [] });
    for (let i = 0; i < 25; i += 1) {
      rectAt(t, `s${i}`, i * 4, 0, { width: 2, height: 100, fills: [solidPaint('#000000ff')] }, 'ab');
    }
    rectAt(
      t,
      'glass',
      30,
      30,
      {
        width: 40,
        height: 40,
        fills: [solidPaint('#ffffff00')],
        effects: [{ type: 'backgroundBlur', visible: true, amount: 16, brightness: 0, opacity: 1 }],
      },
      'ab',
    );
    const r = one(t);
    const inside = r.px(50, 50)[0];
    expect(inside).toBeGreaterThan(90);
    expect(inside).toBeLessThan(170);
    // Outside the glass the stripes stay black or white.
    expect([0, 255]).toContain(r.px(8, 50)[0]);
    expect([0, 255]).toContain(r.px(10, 50)[0]);
  });

  it.each([
    ['a leaf', false],
    ['a group', true],
  ])('multiplies %s with what lies below', (_name, grouped) => {
    const t = makeDoc();
    rectAt(t, 'base', 20, 20, { fills: [solidPaint('#808080ff')] });
    const top = { fills: [solidPaint('#ff8000ff')], blendMode: 'multiply' };
    if (grouped) {
      t.add('group', 'g', { blendMode: 'multiply' });
      rectAt(t, 'top', 30, 30, { fills: [solidPaint('#ff8000ff')] }, 'g');
    } else {
      rectAt(t, 'top', 30, 30, top);
    }
    const r = one(t);
    expect(r.px(40, 40)[1]).toBeLessThan(80);
    expectColor(r.px(40, 40), [128, 64, 0, 255]);
    // Over the pasteboard, multiply with 0xe5 grey.
    expectColor(r.px(55, 55), [229, 114, 0, 255]);
  });

  it('keeps a normal group from blending its child with what is behind it', () => {
    const t = makeDoc();
    rectAt(t, 'base', 20, 20, { fills: [solidPaint('#808080ff')] });
    t.add('group', 'g', { blendMode: 'normal' });
    rectAt(t, 'top', 30, 30, { fills: [solidPaint('#ff8000ff')], blendMode: 'multiply' }, 'g');
    expect(one(t).px(40, 40)[0]).toBe(255);
    expectColor(one(t).px(40, 40), [255, 128, 0, 255]);
    const passThrough = makeDoc();
    rectAt(passThrough, 'base', 20, 20, { fills: [solidPaint('#808080ff')] });
    passThrough.add('group', 'g', { blendMode: 'passThrough' });
    rectAt(passThrough, 'top', 30, 30, { fills: [solidPaint('#ff8000ff')], blendMode: 'multiply' }, 'g');
    expectColor(one(passThrough).px(40, 40), [128, 64, 0, 255]);
  });

  it('draws every effect and blend mode and leaves only the path cache behind', () => {
    const t = makeDoc();
    rectAt(t, 'a', 10, 10, {
      strokes: [stroke(3)],
      blendMode: 'overlay',
      effects: [
        shadow('innerShadow', 2, 2, 4),
        { type: 'objectBlur', visible: true, amount: 2 },
        shadow('dropShadow', 3, 3, 4),
        shadow('dropShadow', -3, -3, 4),
        { type: 'backgroundBlur', visible: true, amount: 4, brightness: 30, opacity: 0.5 },
      ],
    });
    t.add('group', 'g', { blendMode: 'softLight', effects: [shadow('dropShadow', 2, 2, 2)] });
    t.add('path', 'p', { d: 'M 0 0 L 20 0 L 10 20 Z', fills: fill(), strokes: [], blendMode: 'hue' }, 'g');
    const backend = new CanvasKitBackend(ck);
    render(t.doc, 100, 1, backend);
    expect(backend.liveObjects).toBe(1);
    backend.dispose();
    expect(backend.liveObjects).toBe(0);
  });
});

describe('CanvasKitBackend with hostile effects', () => {
  it('renders 1000 shadows and 1e308 values, and still renders a normal case afterwards', () => {
    const big = 1e308;
    const t = makeDoc();
    t.add('rectangle', 'r', {
      width: 30,
      height: 30,
      fills: fill(),
      strokes: [],
      effects: [
        { type: 'dropShadow', visible: true, color: '#000000ff', x: big, y: big, blur: big },
        { type: 'innerShadow', visible: true, color: '#000000ff', x: -big, y: big, blur: big },
        { type: 'objectBlur', visible: true, amount: big },
        { type: 'objectBlur', visible: true, amount: big },
        { type: 'backgroundBlur', visible: true, amount: big, brightness: big, opacity: 1 },
        ...Array.from({ length: 1000 }, (_, i) => ({
          type: i % 2 === 0 ? 'dropShadow' : 'innerShadow',
          visible: true,
          color: '#000000ff',
          x: i,
          y: i,
          blur: 2,
        })),
      ],
    } as never);
    expect(() => render(t.doc)).not.toThrow();

    const plain = makeDoc();
    plain.add('rectangle', 'r', { width: 40, height: 40, fills: fill(), strokes: [], transform: translateM(10, 10) });
    expectColor(render(plain.doc).px(30, 30), RED);
  }, 30_000);

  const worst = () => {
    const sh = (type: string, i: number) => ({ type, visible: true, color: '#000000ff', x: i, y: i, blur: 1e6 });
    const t = makeDoc();
    t.add('rectangle', 'r', {
      width: 30,
      height: 30,
      fills: fill(),
      strokes: [],
      effects: [
        ...Array.from({ length: 4 }, (_, i) => sh('innerShadow', i)),
        { type: 'objectBlur', visible: true, amount: 1e6 },
        ...Array.from({ length: 4 }, (_, i) => sh('dropShadow', i)),
      ],
    } as never);
    return t;
  };

  it('gives drop shadows a finished image, not the inner shadow and blur chain, as input', () => {
    const spy = vi.spyOn(ck.ImageFilter, 'MakeDropShadowOnly');
    try {
      render(worst().doc);
      expect(spy).toHaveBeenCalledTimes(4);
      for (const call of spy.mock.calls) {
        expect(call[5]).toBeNull();
      }
    } finally {
      spy.mockRestore();
    }
  });

  it('renders the worst-case node (4 + 4 shadows, object blur, all at max blur) quickly', () => {
    render(worst().doc); // warm up
    const t0 = performance.now();
    render(worst().doc);
    const ms = performance.now() - t0;
    console.log(`worst-case effects node, 100 px surface: ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(1000);
  }, 30_000);
});

afterAll(() => undefined);

describe('CanvasKitBackend overlay primitives', () => {
  const BLUE = [0.2, 0.4, 0.9, 1] as const;
  const WHITE = [1, 1, 1, 1] as const;

  function draw(backend: CanvasKitBackend, size: number, dpr: number, f: (b: CanvasKitBackend) => void) {
    const surface = ck.MakeSurface(size * dpr, size * dpr) as Surface;
    backend.begin(surface.getCanvas());
    backend.clear([0, 0, 0, 1]);
    backend.save();
    backend.concat([dpr, 0, 0, dpr, 0, 0]);
    f(backend);
    backend.restore();
    surface.flush();
    const info = {
      width: size * dpr,
      height: size * dpr,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Unpremul,
      colorSpace: ck.ColorSpace.SRGB,
    };
    const pixels = surface.getCanvas().readPixels(0, 0, info) as Uint8Array;
    backend.end();
    surface.delete();
    return (x: number, y: number): Px => {
      const i = (y * size * dpr + x) * 4;
      return [pixels[i] ?? -1, pixels[i + 1] ?? -1, pixels[i + 2] ?? -1, pixels[i + 3] ?? -1];
    };
  }

  it('strokes a rect on pixel centers with no fringe, and fills under the stroke', () => {
    const backend = new CanvasKitBackend(ck);
    const px = draw(backend, 40, 1, (b) => {
      b.drawOverlayRect({ x: 10.5, y: 10.5, width: 20, height: 20 }, WHITE, { color: BLUE, width: 1 });
    });
    expect(px(10, 20)).toEqual([51, 102, 230, 255]);
    expect(px(9, 20)).toEqual([0, 0, 0, 255]);
    expect(px(11, 20)).toEqual([255, 255, 255, 255]);
    expect(px(30, 30)).toEqual([51, 102, 230, 255]);
    backend.dispose();
  });

  it('draws a stroke-only rect, a filled polygon and an open polyline', () => {
    const backend = new CanvasKitBackend(ck);
    const px = draw(backend, 40, 1, (b) => {
      b.drawOverlayRect({ x: 5.5, y: 5.5, width: 10, height: 10 }, null, { color: BLUE, width: 1 });
      b.drawOverlayPolygon([20, 20, 36, 20, 36, 36, 20, 36], true, WHITE, null);
      b.drawOverlayPolygon([2, 38, 38, 38], false, WHITE, { color: BLUE, width: 2 });
    });
    expect(px(10, 10)).toEqual([0, 0, 0, 255]);
    expect(px(5, 10)).toEqual([51, 102, 230, 255]);
    expect(px(28, 28)).toEqual([255, 255, 255, 255]);
    expect(px(20, 37)).toEqual([51, 102, 230, 255]);
    backend.dispose();
  });

  it('ignores a polygon without two points and an unclosed fill', () => {
    const backend = new CanvasKitBackend(ck);
    const px = draw(backend, 20, 1, (b) => {
      b.drawOverlayPolygon([5, 5], true, WHITE, null);
      b.drawOverlayPolygon([2, 2, 18, 2, 18, 18], false, WHITE, null);
    });
    expect(px(10, 10)).toEqual([0, 0, 0, 255]);
    backend.dispose();
  });

  it('reuses its paints: a thousand overlay draws keep the object count at the baseline, and dispose frees it', () => {
    const backend = new CanvasKitBackend(ck);
    draw(backend, 40, 2, (b) => {
      for (let i = 0; i < 1000; i += 1) {
        b.drawOverlayRect({ x: 1, y: 1, width: 10, height: 10 }, WHITE, { color: BLUE, width: 1 });
        b.drawOverlayPolygon([1, 1, 20, 5, 10, 20], true, WHITE, { color: BLUE, width: 1 });
      }
    });
    // Fill paint, stroke paint and the polygon builder; no per-call objects.
    expect(backend.liveObjects).toBe(3);
    backend.dispose();
    expect(backend.liveObjects).toBe(0);
  });

  it('fills a batch of rects in one color on whole device pixels, ignoring a trailing partial quadruple', () => {
    const backend = new CanvasKitBackend(ck);
    const px = draw(backend, 40, 2, (b) => {
      b.drawOverlayRects([5, 0, 1, 40, 0, 10.5, 40, 0.5, 30, 30], BLUE);
      b.drawOverlayRects([], WHITE);
      b.drawOverlayRects([1, 2], WHITE);
    });
    // DPR 2: x 5..6 CSS px is device columns 10 and 11; y 10.5..11 is device row 21.
    expect(px(10, 30)).toEqual([51, 102, 230, 255]);
    expect(px(11, 30)).toEqual([51, 102, 230, 255]);
    expect(px(9, 30)).toEqual([0, 0, 0, 255]);
    expect(px(12, 30)).toEqual([0, 0, 0, 255]);
    expect(px(30, 21)).toEqual([51, 102, 230, 255]);
    expect(px(30, 20)).toEqual([0, 0, 0, 255]);
    expect(px(30, 22)).toEqual([0, 0, 0, 255]);
    expect(px(2, 4)).toEqual([0, 0, 0, 255]);
    backend.dispose();
  });

  it('draws grid batches with the reused fill paint: no per-call objects, and dispose frees it', () => {
    const backend = new CanvasKitBackend(ck);
    const rects = Array.from({ length: 4 * 500 }, (_, i) => (i % 4 < 2 ? i % 37 : 1));
    draw(backend, 40, 1, (b) => {
      for (let i = 0; i < 100; i += 1) {
        b.drawOverlayRects(rects, i % 2 === 0 ? WHITE : BLUE);
      }
    });
    expect(backend.liveObjects).toBe(1);
    backend.dispose();
    expect(backend.liveObjects).toBe(0);
  });

  it('draws grids and guides of a real document crisply at DPR 1 and 2, leaving gutters untouched', () => {
    for (const dpr of [1, 2]) {
      const t = makeDoc();
      t.add('artboard', 'ab', {
        width: 60,
        height: 60,
        fills: [solidPaint('#ffffffff')],
        strokes: [],
        transform: translateM(10, 10),
        grid: {
          layout: {
            visible: true,
            columns: 2,
            gutter: 20,
            margins: { top: 0, right: 0, bottom: 0, left: 0 },
            color: '#ff000080',
          },
        },
        guides: [{ orientation: 'horizontal', position: 30 }],
      } as never);
      t.doc.pages[0]!.guides = [{ orientation: 'vertical', position: 75 }];
      const backend = new CanvasKitBackend(ck);
      const surface = ck.MakeSurface(80 * dpr, 80 * dpr) as Surface;
      backend.begin(surface.getCanvas());
      const frame = { viewport: { zoom: 1, panX: 0, panY: 0 }, dpr, cssWidth: 80, cssHeight: 80 };
      drawScene(backend, t.doc, PAGE, frame);
      drawOverlay(backend, { doc: t.doc, pageId: PAGE, frame, font: null });
      surface.flush();
      const info = {
        width: 80 * dpr,
        height: 80 * dpr,
        colorType: ck.ColorType.RGBA_8888,
        alphaType: ck.AlphaType.Unpremul,
        colorSpace: ck.ColorSpace.SRGB,
      };
      const data = surface.getCanvas().readPixels(0, 0, info) as Uint8Array;
      const at = (x: number, y: number) => {
        const i = (Math.floor(y * dpr) * 80 * dpr + Math.floor(x * dpr)) * 4;
        return [data[i], data[i + 1], data[i + 2]];
      };
      // A column (red at half alpha over white), a gutter (white), the guide (exact color) and the page guide on the pasteboard.
      expect(at(15, 20)).toEqual([255, 127, 127]);
      expect(at(40, 20)).toEqual([255, 255, 255]);
      expect(at(40, 40)).toEqual([0x00, 0xb8, 0xc8]);
      expect(at(40, 41)).toEqual([255, 255, 255]);
      expect(at(75, 5)).toEqual([0x00, 0xb8, 0xc8]);
      expect(at(76, 5)).toEqual([0xe5, 0xe5, 0xe5]);
      backend.end();
      backend.dispose();
      expect(backend.liveObjects).toBe(0);
      surface.delete();
    }
  });

  it('draws the selection overlay of a real document crisply at DPR 1 and 2', () => {
    for (const dpr of [1, 2]) {
      const t = makeDoc();
      t.add('rectangle', 'r', { width: 40, height: 30, fills: fill(), strokes: [], transform: translateM(10, 10) });
      const backend = new CanvasKitBackend(ck);
      const surface = ck.MakeSurface(80 * dpr, 80 * dpr) as Surface;
      backend.begin(surface.getCanvas());
      const frame = { viewport: { zoom: 1, panX: 0, panY: 0 }, dpr, cssWidth: 80, cssHeight: 80 };
      drawScene(backend, t.doc, PAGE, frame);
      drawOverlay(backend, { doc: t.doc, pageId: PAGE, frame, font: null, selection: ['r'] });
      surface.flush();
      const info = {
        width: 80 * dpr,
        height: 80 * dpr,
        colorType: ck.ColorType.RGBA_8888,
        alphaType: ck.AlphaType.Unpremul,
        colorSpace: ck.ColorSpace.SRGB,
      };
      const data = surface.getCanvas().readPixels(0, 0, info) as Uint8Array;
      const at = (x: number, y: number) => Array.from(data.slice((y * 80 * dpr + x) * 4, (y * 80 * dpr + x) * 4 + 4));
      // The top edge midway between the handles: 1 CSS px of exactly the selection color (1 device px at DPR 1, rows
      // 19 and 20 at DPR 2), and the pixel above it is the untouched pasteboard.
      const first = dpr === 1 ? 10 : 19;
      for (let row = first; row < first + dpr; row += 1) {
        expect(at(15 * dpr, row)).toEqual([0x14, 0x73, 0xe6, 255]);
      }
      expect(at(15 * dpr, first - 1)).toEqual([0xe5, 0xe5, 0xe5, 255]);
      // A handle center is the white fill.
      expect(at(10 * dpr + (dpr === 1 ? 1 : 1), 10 * dpr + 1)).toEqual([255, 255, 255, 255]);
      backend.end();
      backend.dispose();
      surface.delete();
    }
  });
});
