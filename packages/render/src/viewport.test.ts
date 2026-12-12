import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { multiply, scale, translate } from './matrix';
import {
  clampZoom,
  DEFAULT_VIEWPORT,
  deviceMatrix,
  documentToScreen,
  MAX_ZOOM,
  MIN_ZOOM,
  panBy,
  screenToDocument,
  viewMatrix,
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
