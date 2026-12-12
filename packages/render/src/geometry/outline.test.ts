import { createNode } from '@bp/model';
import { describe, expect, it } from 'vitest';
import { pointInOutline } from './distance';
import { estimateTextSize, localOutline } from './outline';

function bbox(points: Float64Array): { minX: number; minY: number; maxX: number; maxY: number } {
  const r = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (let i = 0; i < points.length; i += 2) {
    r.minX = Math.min(r.minX, points[i] as number);
    r.maxX = Math.max(r.maxX, points[i] as number);
    r.minY = Math.min(r.minY, points[i + 1] as number);
    r.maxY = Math.max(r.maxY, points[i + 1] as number);
  }
  return r;
}

describe('localOutline', () => {
  it('returns null for containers', () => {
    expect(localOutline(createNode('group'), 0.1)).toBeNull();
    expect(localOutline(createNode('artboard'), 0.1)).toBeNull();
  });

  it('builds a plain rectangle with four corners', () => {
    const o = localOutline(createNode('rectangle', { width: 40, height: 20 }), 0.1);
    expect(Array.from(o?.contours[0]?.points ?? [])).toEqual([40, 0, 40, 20, 0, 20, 0, 0]);
    expect(o?.contours[0]?.closed).toBe(true);
  });

  it('rounds corners: the corner point is outside, the arc is inside', () => {
    const o = localOutline(createNode('rectangle', { width: 100, height: 100, cornerRadius: [20, 20, 20, 20] }), 0.05);
    expect(o).not.toBeNull();
    const outline = o as NonNullable<typeof o>;
    expect(pointInOutline(outline, 1, 1, 'nonzero')).toBe(false);
    expect(pointInOutline(outline, 6, 6, 'nonzero')).toBe(true);
    expect(pointInOutline(outline, 50, 1, 'nonzero')).toBe(true);
    expect(bbox(outline.contours[0]?.points as Float64Array)).toMatchObject({ minX: 0, minY: 0, maxX: 100, maxY: 100 });
  });

  it('scales all four radii together when two on a side overflow it', () => {
    // 100 wide, tl + tr = 200: factor 0.5, so every radius is halved (tl = tr = 50, bl = br = 25).
    const clamped = localOutline(
      createNode('rectangle', { width: 100, height: 100, cornerRadius: [100, 100, 50, 50] }),
      0.05,
    );
    const halved = localOutline(
      createNode('rectangle', { width: 100, height: 100, cornerRadius: [50, 50, 25, 25] }),
      0.05,
    );
    expect(Array.from(clamped?.contours[0]?.points ?? [])).toEqual(Array.from(halved?.contours[0]?.points ?? []));
  });

  it('builds an inscribed ellipse with enough points', () => {
    const o = localOutline(createNode('ellipse', { width: 200, height: 100 }), 0.05);
    const pts = o?.contours[0]?.points as Float64Array;
    expect(pts.length / 2).toBeGreaterThanOrEqual(8);
    expect((pts.length / 2) % 4).toBe(0);
    expect(bbox(pts)).toMatchObject({ minX: 0, minY: 0, maxX: 200, maxY: 100 });
    for (let i = 0; i < pts.length; i += 2) {
      const nx = ((pts[i] as number) - 100) / 100;
      const ny = ((pts[i + 1] as number) - 50) / 50;
      expect(nx * nx + ny * ny).toBeCloseTo(1, 9);
    }
    expect(localOutline(createNode('ellipse', { width: 0, height: 0 }), 1)?.contours[0]?.points.length).toBe(16);
  });

  it('builds a polygon that fills its box, starting at the top center', () => {
    const tri = localOutline(createNode('polygon', { width: 100, height: 100, sides: 3 }), 0.1);
    const pts = tri?.contours[0]?.points as Float64Array;
    expect(pts.length).toBe(6);
    expect(pts[0]).toBeCloseTo(50);
    expect(pts[1]).toBeCloseTo(0);
    expect(bbox(pts)).toMatchObject({ minX: expect.closeTo(0) as number, maxX: expect.closeTo(100) as number });
    expect(bbox(pts).maxY).toBeCloseTo(100);
  });

  it('adds inner vertices for stars', () => {
    const star = localOutline(createNode('polygon', { width: 100, height: 100, sides: 5, starRatio: 0.5 }), 0.1);
    expect(star?.contours[0]?.points.length).toBe(20);
  });

  it('keeps degenerate polygon boxes finite', () => {
    const o = localOutline(createNode('polygon', { width: 0, height: 0, sides: 3 }), 0.1);
    expect(Array.from(o?.contours[0]?.points ?? []).every(Number.isFinite)).toBe(true);
  });

  it('makes a line an open contour', () => {
    const o = localOutline(createNode('line', { x1: 1, y1: 2, x2: 3, y2: 4 }), 0.1);
    expect(o?.contours[0]).toEqual({ points: Float64Array.of(1, 2, 3, 4), closed: false });
  });

  it('flattens path data', () => {
    const o = localOutline(createNode('path', { d: 'M 0 0 L 10 0 L 10 10 Z' }), 0.1);
    expect(o?.contours).toHaveLength(1);
    expect(localOutline(createNode('path', { d: '' }), 0.1)?.contours).toEqual([]);
  });

  it('uses the box for images, videos and lotties', () => {
    const o = localOutline(createNode('image', { width: 8, height: 6, resourceId: 'a'.repeat(64) }), 0.1);
    expect(bbox(o?.contours[0]?.points as Float64Array)).toMatchObject({ maxX: 8, maxY: 6 });
    expect(localOutline(createNode('video', { resourceId: 'a'.repeat(64) }), 0.1)).not.toBeNull();
    expect(localOutline(createNode('lottie', { resourceId: 'a'.repeat(64) }), 0.1)).not.toBeNull();
  });

  it('caches per node and tolerance bucket, and rebuilds for new nodes', () => {
    const node = createNode('ellipse', { width: 100, height: 100 });
    const a = localOutline(node, 0.1);
    expect(localOutline(node, 0.1)).toBe(a);
    expect(localOutline(node, 0.07)).toBe(a); // same power-of-two bucket (0.0625)
    expect(localOutline(node, 0.001)).not.toBe(a);
    expect(localOutline({ ...node }, 0.1)).not.toBe(a);
    expect(localOutline(node, 0)).not.toBeNull();
    expect(localOutline(node, Number.NaN)).not.toBeNull();
  });
});

describe('text boxes', () => {
  const text = (props: Parameters<typeof createNode<'text'>>[1]) => createNode('text', props);

  it('estimates size from lines, characters and font size', () => {
    expect(estimateTextSize(text({ text: 'abcd\nab' }))).toEqual({ width: 4 * 0.6 * 20, height: 2 * 24 });
    const run = {
      length: 2,
      style: {
        fontFamily: 'x',
        fontStyle: 'Regular',
        fontSize: 10,
        color: '#000000ff',
        letterSpacing: 0,
        lineHeight: 15,
        underline: false,
        strikethrough: false,
        textTransform: 'none' as const,
        baseline: 'normal' as const,
      },
    };
    expect(estimateTextSize(text({ text: 'ab', runs: [run] }))).toEqual({ width: 12, height: 15 });
  });

  it('area frames use their size, autoHeight measures only the height, point frames measure both', () => {
    const measure = () => ({ width: 7, height: 9 });
    const box = (n: ReturnType<typeof text>) =>
      bbox(localOutline(n, 0.1, measure)?.contours[0]?.points as Float64Array);
    expect(box(text({ frame: { type: 'area', width: 50, height: 60 } }))).toMatchObject({ maxX: 50, maxY: 60 });
    expect(box(text({ frame: { type: 'autoHeight', width: 50 } }))).toMatchObject({ maxX: 50, maxY: 9 });
    expect(box(text({ frame: { type: 'point' } }))).toMatchObject({ maxX: 7, maxY: 9 });
  });
});
