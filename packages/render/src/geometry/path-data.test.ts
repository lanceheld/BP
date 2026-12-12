import { describe, expect, it } from 'vitest';
import { pointInOutline } from './distance';
import { flattenPath, parsePathData } from './path-data';

describe('parsePathData', () => {
  it('parses M L C Q Z', () => {
    expect(parsePathData('M 0 0 L 10 0 C 1 2 3 4 5 6 Q 7 8 9 10 Z')).toEqual([
      { type: 'M', x: 0, y: 0 },
      { type: 'L', x: 10, y: 0 },
      { type: 'C', x1: 1, y1: 2, x2: 3, y2: 4, x: 5, y: 6 },
      { type: 'Q', x1: 7, y1: 8, x: 9, y: 10 },
      { type: 'Z' },
    ]);
  });

  it('handles negatives, decimals and exponents', () => {
    expect(parsePathData('M -1.5 2e-1 L 1e+2 -3')).toEqual([
      { type: 'M', x: -1.5, y: 0.2 },
      { type: 'L', x: 100, y: -3 },
    ]);
  });

  it('returns nothing for empty data', () => {
    expect(parsePathData('')).toEqual([]);
  });

  it('repeats implicit arguments, and M repeats as L', () => {
    expect(parsePathData('M 0 0 5 5 L 1 1 2 2')).toEqual([
      { type: 'M', x: 0, y: 0 },
      { type: 'L', x: 5, y: 5 },
      { type: 'L', x: 1, y: 1 },
      { type: 'L', x: 2, y: 2 },
    ]);
  });

  it('stops at unsupported commands (arcs) and incomplete arguments without throwing', () => {
    expect(parsePathData('M 0 0 L 1 1 A 5 5 0 0 1 9 9')).toHaveLength(2);
    expect(parsePathData('M 0 0 L 1')).toHaveLength(1);
    expect(parsePathData('5 5')).toEqual([]);
  });
});

describe('flattenPath', () => {
  it('makes one contour per M and closes on Z', () => {
    const o = flattenPath(parsePathData('M 0 0 L 10 0 L 10 10 Z M 20 0 L 30 0'), 0.1);
    expect(o.contours.map((c) => c.closed)).toEqual([true, false]);
    expect(Array.from(o.contours[0]?.points ?? [])).toEqual([0, 0, 10, 0, 10, 10]);
  });

  it('starts a new contour at the previous start after Z', () => {
    const o = flattenPath(parsePathData('M 5 5 L 10 5 L 10 10 Z L 0 0'), 0.1);
    expect(o.contours).toHaveLength(2);
    expect(Array.from(o.contours[1]?.points ?? [])).toEqual([5, 5, 0, 0]);
  });

  it('ignores commands before the first M and drops single-point contours', () => {
    expect(flattenPath(parsePathData('M 1 1'), 0.1).contours).toEqual([]);
    expect(flattenPath([{ type: 'L', x: 1, y: 1 }], 0.1).contours).toEqual([]);
    expect(flattenPath([{ type: 'Z' }], 0.1).contours).toEqual([]);
    expect(flattenPath([{ type: 'M', x: 1, y: 1 }, { type: 'Z' }], 0.1).contours).toEqual([]);
  });

  it('flattens curves within the tolerance', () => {
    const tol = 0.05;
    const o = flattenPath(parsePathData('M 0 0 C 0 100 100 100 100 0'), tol);
    const pts = o.contours[0]?.points as Float64Array;
    expect(pts.length / 2).toBeGreaterThan(8);
    // Curve apex (t = 0.5) is at (50, 75); some flattened point is within tol of it.
    let best = Infinity;
    for (let i = 0; i < pts.length; i += 2) {
      best = Math.min(best, Math.hypot((pts[i] as number) - 50, (pts[i + 1] as number) - 75));
    }
    expect(best).toBeLessThan(2);
    expect(Array.from(pts.slice(-2))).toEqual([100, 0]);
  });

  it('uses more segments for tighter tolerances and a single one for straight curves', () => {
    const coarse = flattenPath(parsePathData('M 0 0 Q 50 100 100 0'), 5).contours[0]?.points.length ?? 0;
    const fine = flattenPath(parsePathData('M 0 0 Q 50 100 100 0'), 0.01).contours[0]?.points.length ?? 0;
    expect(fine).toBeGreaterThan(coarse);
    expect(flattenPath(parsePathData('M 0 0 Q 5 5 10 10'), 1).contours[0]?.points.length).toBe(4);
    expect(flattenPath(parsePathData('M 0 0 C 1 1 2 2 3 3'), 1).contours[0]?.points.length).toBe(4);
  });

  it('survives a zero tolerance', () => {
    expect(flattenPath(parsePathData('M 0 0 Q 5 9 10 0'), 0).contours).toHaveLength(1);
  });
});

describe('fill rules', () => {
  // A star drawn with one self-intersecting contour: the center is covered twice.
  const star = flattenPath(parsePathData('M 50 0 L 79 90 L 2 35 L 98 35 L 21 90 Z'), 0.1);
  // Two nested squares in the same direction.
  const nested = flattenPath(parsePathData('M 0 0 L 100 0 L 100 100 L 0 100 Z M 25 25 L 75 25 L 75 75 L 25 75 Z'), 0.1);

  it('nonzero fills the center of a pentagram, evenodd leaves a hole', () => {
    expect(pointInOutline(star, 50, 45, 'nonzero')).toBe(true);
    expect(pointInOutline(star, 50, 45, 'evenodd')).toBe(false);
    expect(pointInOutline(star, 50, 10, 'evenodd')).toBe(true);
  });

  it('same-direction nested contours: nonzero fills, evenodd cuts a hole', () => {
    expect(pointInOutline(nested, 50, 50, 'nonzero')).toBe(true);
    expect(pointInOutline(nested, 50, 50, 'evenodd')).toBe(false);
    expect(pointInOutline(nested, 10, 10, 'evenodd')).toBe(true);
    expect(pointInOutline(nested, 150, 50, 'nonzero')).toBe(false);
  });

  it('opposite-direction nested contours cut a hole under nonzero', () => {
    const o = flattenPath(parsePathData('M 0 0 L 100 0 L 100 100 L 0 100 Z M 25 25 L 25 75 L 75 75 L 75 25 Z'), 0.1);
    expect(pointInOutline(o, 50, 50, 'nonzero')).toBe(false);
  });

  it('ignores contours with fewer than three points', () => {
    expect(
      pointInOutline({ contours: [{ points: Float64Array.of(0, 0, 10, 10), closed: false }] }, 5, 5, 'nonzero'),
    ).toBe(false);
  });
});
