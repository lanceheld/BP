import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { multiply, scale, translate } from './matrix';
import {
  clampZoom,
  DEFAULT_VIEWPORT,
  deviceMatrix,
  documentToScreen,
  FIT_PADDING_PX,
  fitRect,
  MAX_ZOOM,
  MIN_ZOOM,
  nextZoomStep,
  panBy,
  screenToDocument,
  viewCenter,
  viewMatrix,
  WHEEL_LINE_PX,
  WHEEL_ZOOM_MAX_DELTA,
  WHEEL_ZOOM_RATE,
  wheelDeltaPx,
  wheelPan,
  wheelZoom,
  ZOOM_STEPS,
  zoomAt,
  type Viewport,
} from './viewport';

const arbViewport = fc.record({
  zoom: fc.double({ min: MIN_ZOOM, max: MAX_ZOOM, noNaN: true }),
  panX: fc.double({ min: -5000, max: 5000, noNaN: true }),
  panY: fc.double({ min: -5000, max: 5000, noNaN: true }),
});
const arbPoint = fc.record({
  x: fc.double({ min: -5000, max: 5000, noNaN: true }),
  y: fc.double({ min: -5000, max: 5000, noNaN: true }),
});

function near(a: number, b: number, eps = 1e-6): void {
  expect(Math.abs(a - b)).toBeLessThanOrEqual(eps * Math.max(1, Math.abs(a), Math.abs(b)));
}

describe('documentToScreen', () => {
  it('is the identity for the default viewport', () => {
    expect(documentToScreen(DEFAULT_VIEWPORT, { x: 3, y: 4 })).toEqual({ x: 3, y: 4 });
  });

  it('applies zoom, then pan', () => {
    expect(documentToScreen({ zoom: 2, panX: 10, panY: -5 }, { x: 3, y: 4 })).toEqual({
      x: 16,
      y: 3,
    });
  });
});

describe('zoom limits', () => {
  it('clamps to 2.5%..6400%', () => {
    expect(MIN_ZOOM).toBe(0.025);
    expect(MAX_ZOOM).toBe(64);
    expect(clampZoom(0)).toBe(MIN_ZOOM);
    expect(clampZoom(1000)).toBe(MAX_ZOOM);
    expect(clampZoom(Infinity)).toBe(MAX_ZOOM);
    expect(clampZoom(-Infinity)).toBe(MIN_ZOOM);
    expect(clampZoom(2)).toBe(2);
    expect(clampZoom(NaN)).toBe(1);
  });

  it('clampZoom always lands in range', () => {
    expect.hasAssertions();
    fc.assert(
      fc.property(fc.double(), (z) => {
        const c = clampZoom(z);
        expect(c).toBeGreaterThanOrEqual(MIN_ZOOM);
        expect(c).toBeLessThanOrEqual(MAX_ZOOM);
      }),
    );
  });
});

describe('screenToDocument', () => {
  it('inverts documentToScreen', () => {
    expect.hasAssertions();
    fc.assert(
      fc.property(arbViewport, arbPoint, (v, p) => {
        const back = screenToDocument(v, documentToScreen(v, p));
        near(back.x, p.x);
        near(back.y, p.y);
      }),
    );
  });
});

describe('zoomAt', () => {
  it('keeps the anchor fixed', () => {
    expect.hasAssertions();
    fc.assert(
      fc.property(arbViewport, arbPoint, fc.double({ min: MIN_ZOOM, max: MAX_ZOOM, noNaN: true }), (v, s, z) => {
        const before = screenToDocument(v, s);
        const next = zoomAt(v, s, z);
        const after = screenToDocument(next, s);
        near(after.x, before.x, 1e-5);
        near(after.y, before.y, 1e-5);
        expect(next.zoom).toBe(z);
      }),
    );
  });

  it('clamps the zoom and still keeps the anchor', () => {
    const v: Viewport = { zoom: 1, panX: 10, panY: 20 };
    const s = { x: 100, y: 50 };
    const up = zoomAt(v, s, 1e6);
    expect(up.zoom).toBe(MAX_ZOOM);
    const d = screenToDocument(v, s);
    near(screenToDocument(up, s).x, d.x);
    expect(zoomAt(v, s, -3).zoom).toBe(MIN_ZOOM);
  });
});

describe('matrices', () => {
  it('viewMatrix maps document to CSS px like documentToScreen', () => {
    expect.hasAssertions();
    fc.assert(
      fc.property(arbViewport, arbPoint, (v, p) => {
        const m = viewMatrix(v);
        near(m[0] * p.x + m[2] * p.y + m[4], documentToScreen(v, p).x);
        near(m[1] * p.x + m[3] * p.y + m[5], documentToScreen(v, p).y);
      }),
    );
  });

  it('deviceMatrix equals scale(dpr) · translate(pan) · scale(zoom)', () => {
    expect.hasAssertions();
    fc.assert(
      fc.property(arbViewport, fc.double({ min: 0.5, max: 4, noNaN: true }), (v, dpr) => {
        const expected = multiply(scale(dpr), multiply(translate(v.panX, v.panY), scale(v.zoom)));
        deviceMatrix(v, dpr).forEach((x, i) => near(x, expected[i] as number));
      }),
    );
  });
});

describe('panBy', () => {
  it('adds to the pan and keeps the zoom', () => {
    expect(panBy({ zoom: 2, panX: 1, panY: 2 }, 3, -4)).toEqual({ zoom: 2, panX: 4, panY: -2 });
  });
});

describe('ZOOM_STEPS', () => {
  it('runs from the lowest to the highest zoom, strictly rising, through 100% and 200%', () => {
    expect(ZOOM_STEPS[0]).toBe(MIN_ZOOM);
    expect(ZOOM_STEPS[ZOOM_STEPS.length - 1]).toBe(MAX_ZOOM);
    for (let i = 1; i < ZOOM_STEPS.length; i++) {
      expect(ZOOM_STEPS[i]!).toBeGreaterThan(ZOOM_STEPS[i - 1]!);
    }
    expect(ZOOM_STEPS).toContain(1);
    expect(ZOOM_STEPS).toContain(2);
    expect(Object.isFrozen(ZOOM_STEPS)).toBe(true);
  });
});

describe('nextZoomStep', () => {
  it('steps from 100% to 150% and back to 66.7%', () => {
    expect(nextZoomStep(1, 1)).toBe(1.5);
    expect(nextZoomStep(1, -1)).toBe(2 / 3);
  });

  it('walks the whole ladder in both directions', () => {
    let z = MIN_ZOOM;
    const up = [z];
    while (z < MAX_ZOOM) {
      z = nextZoomStep(z, 1);
      up.push(z);
    }
    expect(up).toEqual([...ZOOM_STEPS]);
    const down = [z];
    while (z > MIN_ZOOM) {
      z = nextZoomStep(z, -1);
      down.push(z);
    }
    expect(down).toEqual([...ZOOM_STEPS].reverse());
  });

  it('goes from between two steps to the nearer one in that direction', () => {
    expect(nextZoomStep(1.2, 1)).toBe(1.5);
    expect(nextZoomStep(1.2, -1)).toBe(1);
    expect(nextZoomStep(0.4, -1)).toBe(1 / 3);
  });

  it('treats a zoom a rounding error off a step as that step', () => {
    expect(nextZoomStep(1.5 * (1 + 1e-9), 1)).toBe(2);
    expect(nextZoomStep(1.5 * (1 - 1e-9), -1)).toBe(1);
  });

  it('stays at the ends of the ladder', () => {
    expect(nextZoomStep(MAX_ZOOM, 1)).toBe(MAX_ZOOM);
    expect(nextZoomStep(MIN_ZOOM, -1)).toBe(MIN_ZOOM);
    expect(nextZoomStep(1000, 1)).toBe(MAX_ZOOM);
    expect(nextZoomStep(0.001, -1)).toBe(MIN_ZOOM);
  });

  it('treats NaN as 100%', () => {
    expect(nextZoomStep(Number.NaN, 1)).toBe(1.5);
  });

  it('always lands on a step within the zoom range, strictly in its direction unless at the end', () => {
    fc.assert(
      fc.property(fc.double({ min: MIN_ZOOM, max: MAX_ZOOM, noNaN: true }), fc.constantFrom(1, -1), (z, dir) => {
        const next = nextZoomStep(z, dir as 1 | -1);
        expect(ZOOM_STEPS).toContain(next);
        const onward = dir === 1 ? next > z || next === MAX_ZOOM : next < z || next === MIN_ZOOM;
        expect(onward).toBe(true);
      }),
    );
  });
});

describe('zoom anchored at the view center', () => {
  it('keeps the document point at the center of the canvas fixed', () => {
    expect.hasAssertions();
    fc.assert(
      fc.property(arbViewport, fc.constantFrom(1, -1), (v, dir) => {
        const center = viewCenter({ width: 1152, height: 860 });
        const before = screenToDocument(v, center);
        const after = screenToDocument(zoomAt(v, center, nextZoomStep(v.zoom, dir as 1 | -1)), center);
        near(after.x, before.x, 1e-6);
        near(after.y, before.y, 1e-6);
      }),
    );
  });

  it('puts the center at half the size', () => {
    expect(viewCenter({ width: 800, height: 600 })).toEqual({ x: 400, y: 300 });
  });
});

describe('fitRect', () => {
  const size = { width: 1000, height: 600 };

  it('fits a wide rect by its width, centered, with the padding on the long side', () => {
    const v = fitRect({ x: 0, y: 0, width: 1840, height: 100 }, size);
    expect(v.zoom).toBeCloseTo((1000 - 2 * FIT_PADDING_PX) / 1840, 10);
    const tl = documentToScreen(v, { x: 0, y: 0 });
    const br = documentToScreen(v, { x: 1840, y: 100 });
    near(tl.x, FIT_PADDING_PX);
    near(br.x, 1000 - FIT_PADDING_PX);
    near((tl.y + br.y) / 2, 300);
  });

  it('fits a tall rect by its height', () => {
    const v = fitRect({ x: -50, y: 20, width: 100, height: 1040 }, size);
    expect(v.zoom).toBeCloseTo((600 - 2 * FIT_PADDING_PX) / 1040, 10);
    const c = documentToScreen(v, { x: 0, y: 540 });
    near(c.x, 500);
    near(c.y, 300);
  });

  it('clamps the zoom for tiny and huge rects', () => {
    expect(fitRect({ x: 0, y: 0, width: 0.001, height: 0.001 }, size).zoom).toBe(MAX_ZOOM);
    expect(fitRect({ x: 0, y: 0, width: 1e9, height: 1e9 }, size).zoom).toBe(MIN_ZOOM);
  });

  it('fits a line by its length, and keeps 100% for a single point, centered on it', () => {
    expect(fitRect({ x: 0, y: 0, width: 460, height: 0 }, size).zoom).toBeCloseTo(2, 10);
    const point = fitRect({ x: 10, y: 20, width: 0, height: 0 }, size);
    expect(point.zoom).toBe(1);
    expect(documentToScreen(point, { x: 10, y: 20 })).toEqual({ x: 500, y: 300 });
  });

  it('drops the padding when the canvas is too small for it', () => {
    const v = fitRect({ x: 0, y: 0, width: 60, height: 60 }, { width: 60, height: 300 });
    expect(v.zoom).toBe(1);
  });

  it('always shows the whole rect inside the canvas', () => {
    fc.assert(
      fc.property(
        fc.record({
          x: fc.double({ min: -1e5, max: 1e5, noNaN: true }),
          y: fc.double({ min: -1e5, max: 1e5, noNaN: true }),
          width: fc.double({ min: 1, max: 1e4, noNaN: true }),
          height: fc.double({ min: 1, max: 1e4, noNaN: true }),
        }),
        (rect) => {
          const v = fitRect(rect, size);
          const tl = documentToScreen(v, rect);
          const br = documentToScreen(v, { x: rect.x + rect.width, y: rect.y + rect.height });
          // Sizes up to 10,000 fit above the lowest zoom (520 / 10,000 > 2.5%), so the whole rect must show.
          expect(v.zoom).toBeGreaterThan(MIN_ZOOM);
          expect(tl.x).toBeGreaterThanOrEqual(-1e-6);
          expect(tl.y).toBeGreaterThanOrEqual(-1e-6);
          expect(br.x).toBeLessThanOrEqual(1000 + 1e-6);
          expect(br.y).toBeLessThanOrEqual(600 + 1e-6);
        },
      ),
    );
  });
});

describe('wheel navigation', () => {
  it('converts wheel deltas to CSS pixels by mode', () => {
    expect(wheelDeltaPx({ deltaX: 3, deltaY: -4, deltaMode: 0 }, 800)).toEqual({ x: 3, y: -4 });
    expect(wheelDeltaPx({ deltaX: 0, deltaY: 3, deltaMode: 1 }, 800)).toEqual({ x: 0, y: 3 * WHEEL_LINE_PX });
    expect(wheelDeltaPx({ deltaX: 0, deltaY: -1, deltaMode: 2 }, 800)).toEqual({ x: 0, y: -800 });
    expect(wheelDeltaPx({ deltaX: Number.NaN, deltaY: Infinity, deltaMode: 0 }, 800)).toEqual({ x: 0, y: 0 });
  });

  it('pans opposite to the scroll, and sideways with Shift when there is no horizontal delta', () => {
    const v = { zoom: 2, panX: 10, panY: 20 };
    expect(wheelPan(v, { x: 5, y: 30 }, false)).toEqual({ zoom: 2, panX: 5, panY: -10 });
    expect(wheelPan(v, { x: 0, y: 30 }, true)).toEqual({ zoom: 2, panX: -20, panY: 20 });
    expect(wheelPan(v, { x: 7, y: 30 }, true)).toEqual({ zoom: 2, panX: 3, panY: -10 });
  });

  it('zooms out on a positive delta and in on a negative one, keeping the point under the cursor', () => {
    const v = { zoom: 1, panX: 0, panY: 0 };
    const cursor = { x: 300, y: 200 };
    const out = wheelZoom(v, cursor, 10);
    expect(out.zoom).toBeCloseTo(Math.exp(-10 * WHEEL_ZOOM_RATE), 12);
    expect(wheelZoom(v, cursor, -10).zoom).toBeCloseTo(Math.exp(10 * WHEEL_ZOOM_RATE), 12);
    const p = screenToDocument(out, cursor);
    near(p.x, 300);
    near(p.y, 200);
  });

  it('clamps a large delta, so a mouse notch zooms by a bounded step, and clamps the zoom', () => {
    const v = { zoom: 1, panX: 0, panY: 0 };
    expect(wheelZoom(v, { x: 0, y: 0 }, 100).zoom).toBeCloseTo(Math.exp(-WHEEL_ZOOM_MAX_DELTA * WHEEL_ZOOM_RATE), 12);
    expect(wheelZoom(v, { x: 0, y: 0 }, Number.NaN)).toEqual(v);
    expect(wheelZoom({ zoom: MAX_ZOOM, panX: 0, panY: 0 }, { x: 0, y: 0 }, -25).zoom).toBe(MAX_ZOOM);
    expect(wheelZoom({ zoom: MIN_ZOOM, panX: 0, panY: 0 }, { x: 0, y: 0 }, 25).zoom).toBe(MIN_ZOOM);
  });

  it('keeps any document point under the cursor fixed for any zoom step', () => {
    expect.hasAssertions();
    fc.assert(
      fc.property(arbViewport, arbPoint, fc.double({ min: -25, max: 25, noNaN: true }), (v, cursor, d) => {
        const before = screenToDocument(v, cursor);
        const after = screenToDocument(wheelZoom(v, cursor, d), cursor);
        near(after.x, before.x, 1e-6);
        near(after.y, before.y, 1e-6);
      }),
    );
  });
});
