import { describe, expect, it } from 'vitest';
import { multiply, rotate, scale } from '../matrix';
import { hitTest } from '../hit-test';
import { makeDoc, fill, PAGE, stroke, translateM } from '../test-helpers';
import { buildParentIndex, geometryBox, localBounds, worldBounds, worldTransform } from './bounds';

describe('buildParentIndex / worldTransform', () => {
  it('maps parents, nulls for roots, and skips missing or repeated nodes', () => {
    const t = makeDoc();
    t.add('artboard', 'ab');
    t.add('group', 'g', {}, 'ab');
    t.add('rectangle', 'r', {}, 'g');
    t.doc.pages[0]?.children.push('ghost', 'ab');
    const idx = buildParentIndex(t.doc);
    expect(idx.get('ab')).toBeNull();
    expect(idx.get('g')).toBe('ab');
    expect(idx.get('r')).toBe('g');
    expect(idx.has('ghost')).toBe(false);
    expect(idx.size).toBe(3);
  });

  it('composes transforms from the root down', () => {
    const t = makeDoc();
    t.add('artboard', 'ab', { transform: translateM(100, 0) });
    t.add('group', 'g', { transform: scale(2) }, 'ab');
    t.add('rectangle', 'r', { transform: translateM(5, 0) }, 'g');
    const idx = buildParentIndex(t.doc);
    expect(worldTransform(t.doc, idx, 'r')).toEqual([2, 0, 0, 2, 110, 0]);
    expect(worldTransform(t.doc, idx, 'nope')).toEqual([1, 0, 0, 1, 0, 0]);
  });
});

describe('bounds', () => {
  it('adds stroke extent per alignment', () => {
    for (const [align, extent] of [
      ['inside', 0],
      ['center', 5],
      ['outside', 10],
    ] as const) {
      const t = makeDoc();
      t.add('rectangle', 'r', { width: 100, height: 50, strokes: [stroke(10, align)] });
      expect(localBounds(t.doc, 'r')).toEqual({
        x: 0 - extent,
        y: 0 - extent,
        width: 100 + 2 * extent,
        height: 50 + 2 * extent,
      });
    }
  });

  it('ignores hidden and zero-width strokes and takes the widest', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', {
      width: 10,
      height: 10,
      strokes: [
        { ...stroke(20, 'outside'), visible: false },
        stroke(0, 'outside'),
        stroke(4, 'center'),
        stroke(6, 'center'),
      ],
    });
    expect(localBounds(t.doc, 'r')).toEqual({ x: -3, y: -3, width: 16, height: 16 });
  });

  it('scales stroke extent with the world matrix', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { width: 10, height: 10, strokes: [stroke(2, 'center')], transform: scale(3) });
    expect(worldBounds(t.doc, buildParentIndex(t.doc), 'r')).toEqual({ x: -3, y: -3, width: 36, height: 36 });
  });

  it('a rotated ellipse has tight world bounds, not the rotated box', () => {
    const t = makeDoc();
    const m = multiply(translateM(100, 100), rotate(Math.PI / 4));
    t.add('ellipse', 'e', { width: 100, height: 100, strokes: [], transform: m });
    const b = worldBounds(t.doc, buildParentIndex(t.doc), 'e');
    // A circle of radius 50 centered at (100, 100 + 50·√2): box would be 100·√2 = 141 wide.
    expect(b?.width).toBeCloseTo(100, 0);
    expect(b?.height).toBeCloseTo(100, 0);
    expect(b?.x).toBeCloseTo(100 - 50, 0);
  });

  it('lines use center stroke, square caps reach further', () => {
    const t = makeDoc();
    t.add('line', 'l', { x1: 0, y1: 0, x2: 10, y2: 0, strokes: [stroke(4, 'inside')] });
    t.add('line', 'sq', { x1: 0, y1: 0, x2: 10, y2: 0, strokes: [stroke(4, 'inside', 'square')] });
    expect(localBounds(t.doc, 'l')).toEqual({ x: -2, y: -2, width: 14, height: 4 });
    const sq = localBounds(t.doc, 'sq');
    expect(sq?.x).toBeCloseTo(-2 * Math.SQRT2);
  });

  it('open paths stroke at the center whatever the alignment', () => {
    const t = makeDoc();
    t.add('path', 'p', { d: 'M 0 0 L 10 0', strokes: [stroke(4, 'inside')] });
    expect(localBounds(t.doc, 'p')).toEqual({ x: -2, y: -2, width: 14, height: 4 });
  });

  it('strokes closed and open contours of one path by their own rules', () => {
    const t = makeDoc();
    t.add('path', 'p', {
      d: 'M 0 0 L 100 0 L 100 100 L 0 100 Z M 200 50 L 300 50',
      fills: [],
      strokes: [stroke(10, 'outside')],
    });
    // The closed square reaches 10 outside; the open line is centered (5).
    expect(localBounds(t.doc, 'p')).toEqual({ x: -10, y: -10, width: 320, height: 120 });
    const inner = makeDoc();
    inner.add('path', 'p', {
      d: 'M 0 0 L 100 0 L 100 100 L 0 100 Z M 200 50 L 300 50',
      strokes: [stroke(10, 'inside')],
    });
    // Conservative: the open contour's centered extent (5) applies to the whole path.
    expect(localBounds(inner.doc, 'p')).toEqual({ x: -5, y: -5, width: 310, height: 110 });
  });

  it('bounds contain every stroke hit on a mixed path', () => {
    const t = makeDoc();
    t.add('path', 'p', {
      d: 'M 0 0 L 100 0 L 100 100 L 0 100 Z M 200 50 L 300 50',
      fills: [],
      strokes: [stroke(10, 'outside', 'square')],
    });
    const b = localBounds(t.doc, 'p') as { x: number; y: number; width: number; height: number };
    for (const [x, y] of [
      [-9, 50],
      [50, -9],
      [100 + 9, 50],
      [304, 50],
      [200 - 4, 50],
    ] as const) {
      expect(hitTest(t.doc, PAGE, { x, y }, { zoom: 1, tolerancePx: 0 })).not.toBeNull();
      expect(x).toBeGreaterThanOrEqual(b.x);
      expect(x).toBeLessThanOrEqual(b.x + b.width);
    }
  });

  it('square caps reach further on open path contours too', () => {
    const t = makeDoc();
    t.add('path', 'p', { d: 'M 0 0 L 10 0', strokes: [stroke(4, 'inside', 'square')] });
    expect(localBounds(t.doc, 'p')?.x).toBeCloseTo(-2 * Math.SQRT2);
  });

  it('is null for empty paths, empty groups and unknown ids', () => {
    const t = makeDoc();
    t.add('path', 'p', { d: '' });
    t.add('group', 'g');
    expect(localBounds(t.doc, 'p')).toBeNull();
    expect(localBounds(t.doc, 'g')).toBeNull();
    expect(localBounds(t.doc, 'zzz')).toBeNull();
    expect(worldBounds(t.doc, buildParentIndex(t.doc), 'zzz')).toBeNull();
  });

  it('groups union visible children through their transforms, excluding hidden ones', () => {
    const t = makeDoc();
    t.add('group', 'g');
    t.add('rectangle', 'a', { width: 10, height: 10, strokes: [] }, 'g');
    t.add('rectangle', 'b', { width: 10, height: 10, strokes: [], transform: translateM(30, 20) }, 'g');
    t.add('rectangle', 'hidden', { width: 500, height: 500, strokes: [], visible: false }, 'g');
    expect(localBounds(t.doc, 'g')).toEqual({ x: 0, y: 0, width: 40, height: 30 });
  });

  it('a masked group takes the mask bounds, even when the mask is hidden', () => {
    const t = makeDoc();
    t.add('group', 'g');
    t.add('rectangle', 'big', { width: 200, height: 200, strokes: [] }, 'g');
    t.add('ellipse', 'mask', { width: 20, height: 20, strokes: [], visible: false, transform: translateM(5, 5) }, 'g');
    (t.doc.nodes.g as { maskId?: string }).maskId = 'mask';
    const b = localBounds(t.doc, 'g');
    expect(b?.x).toBeCloseTo(5, 0);
    expect(b?.width).toBeCloseTo(20, 0);
  });

  it('a stale maskId falls back to the children', () => {
    const t = makeDoc();
    t.add('group', 'g', { maskId: 'gone' });
    t.add('rectangle', 'a', { width: 10, height: 10, strokes: [] }, 'g');
    expect(localBounds(t.doc, 'g')).toEqual({ x: 0, y: 0, width: 10, height: 10 });
  });

  it('artboards, repeat grids and scroll groups use their own box', () => {
    const t = makeDoc();
    t.add('artboard', 'ab', { width: 300, height: 200, transform: translateM(10, 20) });
    t.add('rectangle', 'out', { width: 10, height: 10, strokes: [], transform: translateM(900, 900) }, 'ab');
    t.add('scrollGroup', 'sg', { viewport: { x: 1, y: 2, width: 30, height: 40 } });
    t.add('rectangle', 'tpl', { width: 10, height: 10, strokes: [] }, 'sg');
    t.add('rectangle', 'cell', { width: 10, height: 10, strokes: [] });
    t.doc.pages[0]?.children.pop();
    t.add('repeatGrid', 'rg', { width: 80, height: 90, children: ['cell'] });
    const idx = buildParentIndex(t.doc);
    expect(worldBounds(t.doc, idx, 'ab')).toEqual({ x: 10, y: 20, width: 300, height: 200 });
    expect(localBounds(t.doc, 'sg')).toEqual({ x: 1, y: 2, width: 30, height: 40 });
    expect(localBounds(t.doc, 'rg')).toEqual({ x: 0, y: 0, width: 80, height: 90 });
  });

  it('boolean groups union operands and add their own stroke extent', () => {
    const t = makeDoc();
    t.add('rectangle', 'a', { width: 10, height: 10, strokes: [] });
    t.add('rectangle', 'b', { width: 10, height: 10, strokes: [], transform: translateM(20, 0) });
    t.doc.pages[0]?.children.splice(0);
    t.add('booleanGroup', 'bg', { children: ['a', 'b'], strokes: [stroke(4, 'center')], fills: fill() });
    expect(localBounds(t.doc, 'bg')).toEqual({ x: -2, y: -2, width: 34, height: 14 });
  });

  it('boolean groups of nothing visible, and symbol containers, work', () => {
    const t = makeDoc();
    t.add('rectangle', 'a', { visible: false, strokes: [] });
    t.doc.pages[0]?.children.splice(0);
    t.add('booleanGroup', 'bg', { children: ['a'] });
    expect(localBounds(t.doc, 'bg')).toBeNull();
    t.add('symbolMaster', 'sm');
    t.add('rectangle', 'm1', { width: 4, height: 4, strokes: [] }, 'sm');
    expect(localBounds(t.doc, 'sm')).toEqual({ x: 0, y: 0, width: 4, height: 4 });
  });

  it('uses the supplied text measurer', () => {
    const t = makeDoc();
    t.add('text', 'tx');
    expect(localBounds(t.doc, 'tx', () => ({ width: 33, height: 11 }))).toEqual({ x: 0, y: 0, width: 33, height: 11 });
  });

  it('stops on cyclic data instead of recursing forever', () => {
    const t = makeDoc();
    t.add('group', 'a');
    t.add('group', 'b', {}, 'a');
    (t.doc.nodes.b as { children: string[] }).children.push('a');
    expect(localBounds(t.doc, 'a')).toBeNull();
    const idx = buildParentIndex(t.doc);
    expect(worldTransform(t.doc, idx, 'b')).toEqual([1, 0, 0, 1, 0, 0]);
  });
});

describe('geometryBox', () => {
  it('is exactly (0, 0, w, h) for rectangles, ellipses and artboards, with no stroke or flattening pad', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { width: 30, height: 20, strokes: [stroke(10)], cornerRadius: [5, 5, 5, 5] });
    t.add('ellipse', 'e', { width: 31, height: 17, strokes: [stroke(10)] });
    t.add('artboard', 'a', { width: 375, height: 812 });
    t.add('repeatGrid', 'g', { width: 90, height: 40, children: ['cell'] } as never);
    t.add('rectangle', 'cell', { width: 5, height: 5 }, 'g');
    const box = (id: string) => geometryBox(t.doc, id);
    expect(box('r')).toEqual({ x: 0, y: 0, width: 30, height: 20 });
    expect(box('e')).toEqual({ x: 0, y: 0, width: 31, height: 17 });
    expect(box('a')).toEqual({ x: 0, y: 0, width: 375, height: 812 });
    expect(box('g')).toEqual({ x: 0, y: 0, width: 90, height: 40 });
  });

  it('uses the outline box for paths, polygons and lines, and the measured box for text', () => {
    const t = makeDoc();
    t.add('path', 'p', { d: 'M 5 6 L 25 6 L 25 46 Z', strokes: [stroke(8)] });
    t.add('line', 'l', { x1: 10, y1: 20, x2: 60, y2: 20, strokes: [stroke(8)] });
    t.add('text', 't', { text: 'abcd' });
    t.add('scrollGroup', 's', { viewport: { x: 1, y: 2, width: 30, height: 40 } });
    expect(geometryBox(t.doc, 'p')).toEqual({ x: 5, y: 6, width: 20, height: 40 });
    expect(geometryBox(t.doc, 'l')).toEqual({ x: 10, y: 20, width: 50, height: 0 });
    expect(geometryBox(t.doc, 't', () => ({ width: 33, height: 11 }))).toEqual({ x: 0, y: 0, width: 33, height: 11 });
    expect(geometryBox(t.doc, 's')).toEqual({ x: 1, y: 2, width: 30, height: 40 });
  });

  it('unions visible children through their transforms, rotated ones by their corners', () => {
    const t = makeDoc();
    t.add('group', 'g');
    t.add('rectangle', 'a', { width: 10, height: 10, transform: translateM(5, 5) }, 'g');
    t.add('rectangle', 'b', { width: 10, height: 20, transform: [0, 1, -1, 0, 40, 0] }, 'g');
    t.add('rectangle', 'hidden', { width: 500, height: 500, visible: false }, 'g');
    // b turned 90 degrees: x spans 20..40, y spans 0..10.
    expect(geometryBox(t.doc, 'g')).toEqual({ x: 5, y: 0, width: 35, height: 15 });
    t.add('group', 'empty');
    expect(geometryBox(t.doc, 'empty')).toBeNull();
    expect(geometryBox(t.doc, 'nope')).toBeNull();
  });
});
