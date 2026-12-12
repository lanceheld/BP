import type { Matrix } from '@bp/model';
import { describe, expect, it } from 'vitest';
import { distanceStats } from './geometry/distance';
import { applyToPoint, multiply, rotate, scale, transformRect } from './matrix';
import { fill, makeDoc, PAGE, stroke, translateM, type TestDoc } from './test-helpers';
import { DEFAULT_HIT_TOLERANCE_PX, hitTest, type HitOptions } from './hit-test';

function hit(t: TestDoc, x: number, y: number, options: Partial<HitOptions> = {}) {
  return hitTest(t.doc, PAGE, { x, y }, { zoom: 1, tolerancePx: 0, ...options });
}

function world(m: Matrix, x: number, y: number) {
  return applyToPoint(m, { x, y });
}

function hitWorld(t: TestDoc, m: Matrix, x: number, y: number, options: Partial<HitOptions> = {}) {
  const p = world(m, x, y);
  return hit(t, p.x, p.y, options);
}

describe('stroke alignment', () => {
  // A 100x100 rectangle with a 10 wide stroke. Bands: center [-5, 5], inside [0, 10], outside [-10, 0].
  const make = (align: 'inside' | 'center' | 'outside', filled: boolean) => {
    const t = makeDoc();
    t.add('rectangle', 'r', { width: 100, height: 100, fills: filled ? fill() : [], strokes: [stroke(10, align)] });
    return t;
  };

  it('center: hits just inside and outside the band', () => {
    const t = make('center', false);
    expect(hit(t, -4.5, 50)).toMatchObject({ id: 'r', part: 'stroke' });
    expect(hit(t, 4.5, 50)).toMatchObject({ id: 'r', part: 'stroke' });
    expect(hit(t, -5.5, 50)).toBeNull();
    expect(hit(t, 5.5, 50)).toBeNull();
    expect(hit(t, 50, 50)).toBeNull();
  });

  it('inside: the band is [0, 10] from the edge', () => {
    const t = make('inside', false);
    expect(hit(t, 9.5, 50)).toMatchObject({ part: 'stroke' });
    expect(hit(t, 10.5, 50)).toBeNull();
    expect(hit(t, -0.5, 50)).toBeNull();
    expect(hit(t, 50, 90.5)).toMatchObject({ part: 'stroke' });
  });

  it('outside: the band is [-10, 0] from the edge', () => {
    const t = make('outside', false);
    expect(hit(t, -9.5, 50)).toMatchObject({ part: 'stroke' });
    expect(hit(t, -10.5, 50)).toBeNull();
    expect(hit(t, 0.5, 50)).toBeNull();
    expect(hit(t, 109.5, 50)).toMatchObject({ part: 'stroke' });
  });

  it('with a fill: the stroke part wins in the band, fill elsewhere', () => {
    expect(hit(make('inside', true), 5, 50)).toMatchObject({ part: 'stroke' });
    expect(hit(make('inside', true), 50, 50)).toMatchObject({ part: 'fill' });
    expect(hit(make('center', true), 5.5, 50)).toMatchObject({ part: 'fill' });
    expect(hit(make('center', true), -5.5, 50)).toBeNull();
    expect(hit(make('outside', true), -9.5, 50)).toMatchObject({ part: 'stroke' });
    expect(hit(make('outside', true), -10.5, 50)).toBeNull();
  });

  it('tolerance widens every band and fills', () => {
    const tol = { tolerancePx: 3 };
    expect(hit(make('center', false), -7.5, 50, tol)).toMatchObject({ part: 'stroke' });
    expect(hit(make('center', false), -8.5, 50, tol)).toBeNull();
    expect(hit(make('inside', false), 12.5, 50, tol)).toMatchObject({ part: 'stroke' });
    expect(hit(make('inside', false), -2.5, 50, tol)).toMatchObject({ part: 'stroke' });
    expect(hit(make('outside', false), -12.5, 50, tol)).toMatchObject({ part: 'stroke' });
    expect(hit(make('outside', false), 2.5, 50, tol)).toMatchObject({ part: 'stroke' });
    expect(hit(make('outside', false), 3.5, 50, tol)).toBeNull();
    expect(hit(make('center', true), -7.5, 50, tol)).toMatchObject({ part: 'stroke' });
    const bare = makeDoc();
    bare.add('rectangle', 'r', { width: 100, height: 100, strokes: [] });
    expect(hit(bare, -2.5, 50, tol)).toMatchObject({ part: 'fill' });
    expect(hit(bare, -3.5, 50, tol)).toBeNull();
  });

  it('uses 3 px by default', () => {
    expect(DEFAULT_HIT_TOLERANCE_PX).toBe(3);
    const t = makeDoc();
    t.add('rectangle', 'r', { width: 100, height: 100, strokes: [] });
    expect(hitTest(t.doc, PAGE, { x: -2.5, y: 50 }, { zoom: 1 })).not.toBeNull();
    expect(hitTest(t.doc, PAGE, { x: -3.5, y: 50 }, { zoom: 1 })).toBeNull();
  });

  it('scales the tolerance with zoom (3 px at 0.5 and at 8)', () => {
    const t = makeDoc();
    t.add('line', 'l', { x1: 0, y1: 0, x2: 100, y2: 0, strokes: [stroke(2)] });
    const at = (y: number, zoom: number) => hitTest(t.doc, PAGE, { x: 50, y }, { zoom });
    expect(at(6.9, 0.5)).not.toBeNull(); // 1 + 6 = 7 document units
    expect(at(7.1, 0.5)).toBeNull();
    expect(at(1.37, 8)).not.toBeNull(); // 1 + 0.375
    expect(at(1.4, 8)).toBeNull();
  });

  it('ignores hidden strokes, and lets all-hidden fills mean stroke-only', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', {
      width: 100,
      height: 100,
      fills: [{ type: 'solid', visible: false, color: '#ff0000ff' }],
      strokes: [{ ...stroke(10, 'inside'), visible: false }, stroke(4, 'inside')],
    });
    expect(hit(t, 50, 50)).toBeNull();
    expect(hit(t, 2, 50)).toMatchObject({ part: 'stroke' });
    expect(hit(t, 6, 50)).toBeNull();
  });

  it('unfilled shapes only hit on the stroke', () => {
    const t = makeDoc();
    t.add('ellipse', 'e', { width: 100, height: 100, fills: [], strokes: [stroke(2)] });
    expect(hit(t, 50, 50)).toBeNull();
    expect(hit(t, 50, 0.5)).toMatchObject({ id: 'e', part: 'stroke' });
  });
});

describe('transforms', () => {
  it('hits inside a rotated rectangle and misses a point in its bounding box', () => {
    const t = makeDoc();
    const m = multiply(translateM(100, 0), rotate(Math.PI / 4));
    const r = t.add('rectangle', 'r', { width: 100, height: 20, strokes: [], transform: m });
    expect(hitWorld(t, m, 50, 10)).toMatchObject({ id: 'r', part: 'fill' });
    expect(hitWorld(t, m, 99, 1)).not.toBeNull();
    expect(hitWorld(t, m, 50, 25)).toBeNull();
    const box = transformRect(m, { x: 0, y: 0, width: r.width, height: r.height });
    const corner = { x: box.x + box.width - 2, y: box.y + 2 };
    expect(corner.x).toBeGreaterThan(box.x);
    expect(hit(t, corner.x, corner.y)).toBeNull();
  });

  it('hits a rotated, flipped ellipse by its shape', () => {
    const t = makeDoc();
    const m = multiply(translateM(200, 200), multiply(rotate(0.5), scale(-1, 1)));
    t.add('ellipse', 'e', { width: 100, height: 40, strokes: [], transform: m });
    expect(hitWorld(t, m, 50, 20)).toMatchObject({ id: 'e' });
    expect(hitWorld(t, m, 95, 20)).toMatchObject({ id: 'e' });
    expect(hitWorld(t, m, 3, 3)).toBeNull(); // in the local box, outside the ellipse
    expect(hitWorld(t, m, 50, 41)).toBeNull();
  });

  it('handles a scaled, flipped group', () => {
    const t = makeDoc();
    t.add('group', 'g', { transform: [-2, 0, 0, 2, 500, 0] });
    t.add('rectangle', 'r', { width: 20, height: 20, strokes: [], transform: translateM(10, 10) }, 'g');
    expect(hit(t, 460, 40)).toMatchObject({ id: 'r', path: ['g', 'r'] });
    expect(hit(t, 490, 40)).toBeNull();
    expect(hit(t, 479, 21)).not.toBeNull();
    expect(hit(t, 481, 40)).toBeNull();
  });

  it('composes nested transforms', () => {
    const t = makeDoc();
    t.add('artboard', 'ab', { width: 500, height: 500, transform: translateM(100, 100) });
    t.add('group', 'g', { transform: multiply(translateM(50, 0), rotate(Math.PI / 2)) }, 'ab');
    t.add('rectangle', 'r', { width: 40, height: 10, strokes: [], transform: translateM(10, 0) }, 'g');
    const toWorld = multiply(
      translateM(100, 100),
      multiply(translateM(50, 0), multiply(rotate(Math.PI / 2), translateM(10, 0))),
    );
    expect(hitWorld(t, toWorld, 20, 5)).toMatchObject({ id: 'r', path: ['ab', 'g', 'r'] });
    expect(hitWorld(t, toWorld, 20, 15)).toMatchObject({ id: 'ab', part: 'background' });
  });

  it('keeps the stroke band the same width under uniform scale', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { width: 10, height: 10, fills: [], strokes: [stroke(2, 'center')], transform: scale(4) });
    expect(hit(t, 40 + 3.9, 20)).not.toBeNull(); // half-width 1 * 4 = 4 around x = 40
    expect(hit(t, 40 + 4.1, 20)).toBeNull();
  });

  it('skips nodes whose matrix is singular', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { width: 10, height: 10, transform: [0, 0, 0, 0, 0, 0] });
    expect(hit(t, 5, 5)).toBeNull();
  });
});

describe('z-order and flags', () => {
  it('the topmost node wins, and falls through to those below', () => {
    const t = makeDoc();
    t.add('rectangle', 'bottom', { width: 100, height: 100, strokes: [] });
    t.add('rectangle', 'top', { width: 50, height: 50, strokes: [] });
    expect(hit(t, 25, 25)?.id).toBe('top');
    expect(hit(t, 75, 75)?.id).toBe('bottom');
    expect(hit(t, 200, 200)).toBeNull();
  });

  it('skips hidden layers with their subtree', () => {
    const t = makeDoc();
    t.add('rectangle', 'below', { width: 100, height: 100, strokes: [] });
    t.add('group', 'g', { visible: false });
    t.add('rectangle', 'inside', { width: 100, height: 100, strokes: [] }, 'g');
    t.add('rectangle', 'hid', { width: 100, height: 100, strokes: [], visible: false });
    expect(hit(t, 50, 50)?.id).toBe('below');
    expect(hit(t, 50, 50, { includeLocked: true })?.id).toBe('below');
  });

  it('passes through a locked layer to the node below; includeLocked returns it', () => {
    const t = makeDoc();
    t.add('rectangle', 'below', { width: 100, height: 100, strokes: [] });
    t.add('rectangle', 'lockedTop', { width: 100, height: 100, strokes: [], locked: true });
    expect(hit(t, 50, 50)?.id).toBe('below');
    expect(hit(t, 50, 50, { includeLocked: true })?.id).toBe('lockedTop');
  });

  it('skips the subtree of a locked group', () => {
    const t = makeDoc();
    t.add('group', 'g', { locked: true });
    t.add('rectangle', 'r', { width: 100, height: 100, strokes: [] }, 'g');
    expect(hit(t, 50, 50)).toBeNull();
    expect(hit(t, 50, 50, { includeLocked: true })).toMatchObject({ id: 'r', path: ['g', 'r'] });
  });

  it('ignores opacity and blend mode', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { width: 10, height: 10, strokes: [], opacity: 0, blendMode: 'multiply' });
    expect(hit(t, 5, 5)?.id).toBe('r');
  });

  it('returns null for an unknown page, empty pages and missing nodes', () => {
    const t = makeDoc();
    expect(hitTest(t.doc, 'nope', { x: 0, y: 0 }, { zoom: 1 })).toBeNull();
    expect(hit(t, 0, 0)).toBeNull();
    t.doc.pages[0]?.children.push('ghost');
    expect(hit(t, 0, 0)).toBeNull();
  });

  it('clamps an absurd zoom instead of dividing by zero', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { width: 10, height: 10, strokes: [] });
    expect(hit(t, 5, 5, { zoom: 0 })).not.toBeNull();
  });
});

describe('masks', () => {
  function masked() {
    const t = makeDoc();
    t.add('rectangle', 'sibling', { width: 300, height: 300, strokes: [] });
    t.add('group', 'g', { maskId: 'mask' });
    t.add('rectangle', 'content', { width: 100, height: 100, strokes: [] }, 'g');
    t.add(
      'ellipse',
      'mask',
      { width: 40, height: 40, strokes: [stroke(20, 'center')], transform: translateM(30, 30) },
      'g',
    );
    return t;
  }

  it('hits content inside the mask, with the group on the path', () => {
    expect(hit(masked(), 50, 50)).toMatchObject({ id: 'content', path: ['g', 'content'] });
  });

  it('misses content outside the mask and falls through to the layer below', () => {
    const t = masked();
    expect(hit(t, 10, 10)?.id).toBe('sibling');
  });

  it('never returns the mask shape, even where no content lies under it', () => {
    const t = masked();
    t.doc.nodes.content = {
      ...(t.doc.nodes.content as never as { type: 'rectangle' }),
      transform: translateM(500, 500),
    } as never;
    expect(hit(t, 50, 50)?.id).toBe('sibling');
    expect(hit(t, 50, 50)?.id).not.toBe('mask');
  });

  it('uses no tolerance and ignores the mask stroke', () => {
    const t = masked();
    // Ellipse spans 30..70; the 20 wide stroke would reach 20..80, and tolerance 3 px would add more.
    expect(hit(t, 25, 50, { tolerancePx: 3 })?.id).toBe('sibling');
    expect(hit(t, 69, 50, { tolerancePx: 3 })?.id).toBe('content');
  });

  it('ignores the mask own visible flag', () => {
    const t = masked();
    (t.doc.nodes.mask as { visible: boolean }).visible = false;
    expect(hit(t, 50, 50)?.id).toBe('content');
    (t.doc.nodes.mask as { locked: boolean }).locked = true;
    expect(hit(t, 50, 50)?.id).toBe('content');
  });

  it('a container mask is the union of its leaves, honoring their transforms', () => {
    const t = makeDoc();
    t.add('group', 'g', { maskId: 'mg' });
    t.add('rectangle', 'content', { width: 200, height: 200, strokes: [] }, 'g');
    t.add('group', 'mg', { transform: translateM(100, 0) }, 'g');
    t.add('rectangle', 'm1', { width: 20, height: 20, strokes: [] }, 'mg');
    t.add('rectangle', 'm2', { width: 20, height: 20, strokes: [], transform: translateM(0, 50) }, 'mg');
    t.add(
      'rectangle',
      'm3',
      { width: 20, height: 20, strokes: [], visible: false, transform: translateM(0, 100) },
      'mg',
    );
    expect(hit(t, 110, 10)?.id).toBe('content');
    expect(hit(t, 110, 60)?.id).toBe('content');
    expect(hit(t, 110, 40)).toBeNull();
    expect(hit(t, 110, 110)).toBeNull();
    expect(hit(t, 10, 10)).toBeNull();
  });

  it('works for nested masks and for a missing mask node', () => {
    const t = makeDoc();
    t.add('group', 'outer', { maskId: 'm1' });
    t.add('rectangle', 'm1', { width: 100, height: 100, strokes: [] }, 'outer');
    t.add('group', 'inner', { maskId: 'm2' }, 'outer');
    t.add('rectangle', 'm2', { width: 50, height: 50, strokes: [] }, 'inner');
    t.add('rectangle', 'leaf', { width: 100, height: 100, strokes: [] }, 'inner');
    expect(hit(t, 25, 25)?.id).toBe('leaf');
    expect(hit(t, 75, 75)).toBeNull();
    const u = makeDoc();
    u.add('group', 'g', { maskId: 'gone' });
    u.add('rectangle', 'r', { width: 10, height: 10, strokes: [] }, 'g');
    expect(hit(u, 5, 5)?.id).toBe('r'); // a dangling maskId is ignored
  });

  it('a scroll group mask clips to its viewport, and a mask without live children hits nothing', () => {
    const t = makeDoc();
    t.add('group', 'g', { maskId: 'sg' });
    t.add('rectangle', 'content', { width: 100, height: 100, strokes: [] }, 'g');
    t.add('scrollGroup', 'sg', { viewport: { x: 0, y: 0, width: 50, height: 50 } }, 'g');
    t.add('rectangle', 'm', { width: 100, height: 100, strokes: [] }, 'sg');
    expect(hit(t, 25, 25)?.id).toBe('content');
    expect(hit(t, 75, 25)).toBeNull();
    (t.doc.nodes.sg as { children: string[] }).children.push('ghost');
    expect(hit(t, 25, 25)?.id).toBe('content');
    (t.doc.nodes.m as { visible: boolean }).visible = false;
    expect(hit(t, 25, 25)).toBeNull();
  });

  it('a mask that is a group with its own mask is applied recursively', () => {
    const t = makeDoc();
    t.add('group', 'g', { maskId: 'mg' });
    t.add('rectangle', 'content', { width: 100, height: 100, strokes: [] }, 'g');
    t.add('group', 'mg', { maskId: 'inner' }, 'g');
    t.add('rectangle', 'inner', { width: 30, height: 30, strokes: [] }, 'mg');
    t.add('rectangle', 'big', { width: 60, height: 60, strokes: [] }, 'mg');
    expect(hit(t, 10, 10)?.id).toBe('content');
    expect(hit(t, 40, 40)).toBeNull();
  });
});

describe('path geometry', () => {
  it('rounded corners miss at the corner and hit just inside the arc', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { width: 100, height: 100, strokes: [], cornerRadius: [30, 30, 30, 30] });
    expect(hit(t, 2, 2)).toBeNull();
    expect(hit(t, 5, 5)).toBeNull();
    expect(hit(t, 10, 10)).not.toBeNull();
    expect(hit(t, 50, 1)).not.toBeNull();
    expect(hit(t, 98, 98)).toBeNull();
  });

  it('clamps overflowing corner radii like Skia', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { width: 100, height: 100, strokes: [], cornerRadius: [80, 80, 0, 0] });
    // Unclamped, the top-left arc would cut (20, 20) out; clamped to 50 it stays inside.
    expect(hit(t, 20, 20)).not.toBeNull();
    expect(hit(t, 3, 3)).toBeNull();
  });

  it('applies evenodd and nonzero', () => {
    const t = makeDoc();
    const d = 'M 50 0 L 79 90 L 2 35 L 98 35 L 21 90 Z';
    t.add('path', 'nz', { d, fills: fill(), strokes: [], fillRule: 'nonzero' });
    expect(hit(t, 50, 45)?.id).toBe('nz');
    (t.doc.nodes.nz as { fillRule: string }).fillRule = 'evenodd';
    expect(hit(t, 50, 45)).toBeNull();
    expect(hit(t, 50, 10)?.id).toBe('nz');
  });

  it('fills an open path through its implied close but strokes it without one', () => {
    const t = makeDoc();
    t.add('path', 'p', { d: 'M 0 0 L 100 0 L 100 100', fills: fill(), strokes: [stroke(4)] });
    expect(hit(t, 80, 20)).toMatchObject({ part: 'fill' });
    expect(hit(t, 20, 80)).toBeNull();
    expect(hit(t, 50, 50)).toMatchObject({ part: 'fill' }); // implied closing edge, fill only
    expect(hit(t, 50, 0)).toMatchObject({ part: 'stroke' });
    const u = makeDoc();
    u.add('path', 'p', { d: 'M 0 0 L 100 0 L 100 100', fills: [], strokes: [stroke(4)] });
    expect(hit(u, 50, 50)).toBeNull();
    expect(hit(u, 50, 1)).toMatchObject({ part: 'stroke' });
    const v = makeDoc();
    v.add('path', 'p', { d: 'M 0 0 L 100 0 L 100 100 Z', fills: [], strokes: [stroke(4)] });
    expect(hit(v, 50, 50)).toMatchObject({ part: 'stroke' });
  });

  it('strokes open paths at the center regardless of alignment', () => {
    const t = makeDoc();
    t.add('path', 'p', { d: 'M 0 0 L 100 0', fills: [], strokes: [stroke(10, 'inside')] });
    expect(hit(t, 50, 4)).not.toBeNull();
    expect(hit(t, 50, -4)).not.toBeNull();
    expect(hit(t, 50, 6)).toBeNull();
  });

  it('hits flattened curves and ignores empty paths', () => {
    const t = makeDoc();
    t.add('path', 'c', { d: 'M 0 100 C 0 0 100 0 100 100', fills: [], strokes: [stroke(4)] });
    t.add('path', 'empty', { d: '' });
    expect(hit(t, 50, 25)?.id).toBe('c'); // apex of the curve at (50, 25)
    expect(hit(t, 50, 60)).toBeNull();
  });

  it('handles line caps', () => {
    const cap = (c: 'butt' | 'round' | 'square') => {
      const t = makeDoc();
      t.add('line', 'l', { x1: 0, y1: 0, x2: 100, y2: 0, strokes: [stroke(10, 'center', c)] });
      return t;
    };
    expect(hit(cap('butt'), -3, 0)).toBeNull();
    expect(hit(cap('butt'), 3, 4)?.id).toBe('l');
    expect(hit(cap('butt'), 103, 0)).toBeNull();
    expect(hit(cap('round'), -3, 4)?.id).toBe('l');
    expect(hit(cap('round'), -4, 4)).toBeNull();
    expect(hit(cap('square'), -4, 4)?.id).toBe('l');
    expect(hit(cap('square'), -6, 0)).toBeNull();
    expect(hit(cap('square'), 104, 0)?.id).toBe('l');
    expect(hit(cap('butt'), -3, 0, { tolerancePx: 4 })?.id).toBe('l');
    expect(hit(cap('butt'), 50, 0)?.id).toBe('l');
  });

  it('hits a zero length line like a dot', () => {
    const t = makeDoc();
    t.add('line', 'l', { x1: 5, y1: 5, x2: 5, y2: 5, strokes: [stroke(4, 'center', 'round')] });
    expect(hit(t, 6, 5)?.id).toBe('l');
  });

  it('a line never has a fill', () => {
    const t = makeDoc();
    t.add('line', 'l', { x1: 0, y1: 0, x2: 100, y2: 100, strokes: [] });
    expect(hit(t, 50, 50)).toBeNull();
  });

  it('hits polygons by shape', () => {
    const t = makeDoc();
    t.add('polygon', 'tri', { width: 100, height: 100, sides: 3, strokes: [] });
    expect(hit(t, 50, 60)?.id).toBe('tri');
    expect(hit(t, 2, 2)).toBeNull();
  });

  it('treats text, images, video and lottie as always filled', () => {
    const t = makeDoc();
    const res = 'a'.repeat(64);
    t.add('image', 'img', { width: 10, height: 10, resourceId: res });
    t.add('video', 'vid', { width: 10, height: 10, resourceId: res, transform: translateM(20, 0) });
    t.add('lottie', 'lot', { width: 10, height: 10, resourceId: res, transform: translateM(40, 0) });
    t.add('text', 'txt', { text: 'hello', transform: translateM(60, 0) });
    const measureText = () => ({ width: 10, height: 10 });
    expect(hit(t, 5, 5, { measureText })?.id).toBe('img');
    expect(hit(t, 25, 5, { measureText })?.id).toBe('vid');
    expect(hit(t, 45, 5, { measureText })?.id).toBe('lot');
    expect(hit(t, 65, 5, { measureText })?.id).toBe('txt');
    expect(hit(t, 75, 5, { measureText })).toBeNull();
    expect(hit(t, 65, 5)).not.toBeNull(); // default estimator
  });
});

describe('artboards', () => {
  function board(clipContent: boolean) {
    const t = makeDoc();
    t.add('artboard', 'ab', { width: 100, height: 100, clipContent });
    t.add('rectangle', 'r', { width: 20, height: 20, strokes: [], transform: translateM(90, 0) }, 'ab');
    return t;
  }

  it('clips children outside the artboard when clipContent is on', () => {
    expect(hit(board(true), 95, 10)?.id).toBe('r');
    expect(hit(board(true), 105, 10)).toBeNull();
  });

  it('lets children outside the artboard be hit when clipContent is off', () => {
    expect(hit(board(false), 105, 10)).toMatchObject({ id: 'r', path: ['ab', 'r'] });
  });

  it('returns the artboard as a background hit when no child is hit', () => {
    expect(hit(board(true), 50, 50)).toEqual({ id: 'ab', path: ['ab'], part: 'background' });
    expect(hit(board(false), 50, 50)).toEqual({ id: 'ab', path: ['ab'], part: 'background' });
    expect(hit(board(false), 150, 50)).toBeNull();
  });

  it('background ignores the fill, and overlapping artboards resolve top first', () => {
    const t = makeDoc();
    t.add('artboard', 'a', { width: 100, height: 100, fills: [] });
    t.add('artboard', 'b', { width: 100, height: 100, transform: translateM(50, 0) });
    expect(hit(t, 25, 50)?.id).toBe('a');
    expect(hit(t, 75, 50)?.id).toBe('b');
  });
});

describe('scroll groups', () => {
  it('only hits children inside the viewport', () => {
    const t = makeDoc();
    t.add('scrollGroup', 'sg', { viewport: { x: 0, y: 0, width: 50, height: 50 } });
    t.add('rectangle', 'r', { width: 100, height: 100, strokes: [] }, 'sg');
    expect(hit(t, 25, 25)).toMatchObject({ id: 'r', path: ['sg', 'r'] });
    expect(hit(t, 75, 25)).toBeNull();
  });
});

describe('boolean groups', () => {
  function bool(op: 'union' | 'subtract' | 'intersect' | 'exclude', extra = {}) {
    const t = makeDoc();
    t.add('rectangle', 'a', { width: 100, height: 100, strokes: [] });
    t.add('rectangle', 'b', { width: 100, height: 100, strokes: [], transform: translateM(50, 0) });
    t.doc.pages[0]?.children.splice(0);
    t.add('booleanGroup', 'bg', { op, children: ['a', 'b'], strokes: [], fills: fill(), ...extra });
    return t;
  }
  const probe = (t: TestDoc) => [25, 75, 125, 200].map((x) => hit(t, x, 50)?.id ?? null);

  it('union', () => {
    expect(probe(bool('union'))).toEqual(['bg', 'bg', 'bg', null]);
  });
  it('intersect', () => {
    expect(probe(bool('intersect'))).toEqual([null, 'bg', null, null]);
  });
  it('subtract', () => {
    expect(probe(bool('subtract'))).toEqual(['bg', null, null, null]);
  });
  it('exclude', () => {
    expect(probe(bool('exclude'))).toEqual(['bg', null, 'bg', null]);
  });

  it('is hit as a whole, never as its operands', () => {
    expect(hit(bool('union'), 25, 50)).toEqual({ id: 'bg', path: ['bg'], part: 'fill' });
  });

  it('skips hidden operands and has no hit without a visible fill', () => {
    const t = bool('union');
    (t.doc.nodes.b as { visible: boolean }).visible = false;
    expect(probe(t)).toEqual(['bg', 'bg', null, null]);
    expect(probe(bool('union', { fills: [] }))).toEqual([null, null, null, null]);
    const none = bool('intersect');
    (none.doc.nodes.a as { visible: boolean }).visible = false;
    (none.doc.nodes.b as { visible: boolean }).visible = false;
    expect(probe(none)).toEqual([null, null, null, null]);
  });

  it('strokes near any operand outline', () => {
    const t = bool('union', { fills: [], strokes: [stroke(4, 'center')] });
    expect(hit(t, 1, 50)).toMatchObject({ id: 'bg', part: 'stroke' });
    expect(hit(t, 25, 50)).toBeNull();
    const inner = bool('union', { fills: [], strokes: [stroke(10, 'inside')] });
    expect(hit(inner, 5, 50)).toMatchObject({ part: 'stroke' });
    expect(hit(inner, -5, 50)).toBeNull();
    const outer = bool('union', { fills: [], strokes: [stroke(10, 'outside')] });
    expect(hit(outer, -5, 50)).toMatchObject({ part: 'stroke' });
    expect(hit(outer, 25, 50)).toBeNull();
    const none = bool('union', { fills: [], strokes: [{ ...stroke(4), visible: false }] });
    expect(hit(none, 1, 50)).toBeNull();
  });

  it('measures stroke distance through nested groups of operands', () => {
    const t = makeDoc();
    t.add('group', 'g');
    t.add('rectangle', 'a', { width: 100, height: 100, strokes: [], transform: scale(2) }, 'g');
    t.doc.pages[0]?.children.splice(0);
    t.add('booleanGroup', 'bg', { children: ['g'], fills: [], strokes: [stroke(2, 'center')] });
    expect(hit(t, 200.5, 100)).toMatchObject({ id: 'bg', part: 'stroke' });
    expect(hit(t, 202, 100)).toBeNull();
  });
});

describe('repeat grids', () => {
  function grid(extra = {}) {
    const t = makeDoc();
    t.add('rectangle', 'tpl', { width: 20, height: 20, strokes: [] });
    t.doc.pages[0]?.children.splice(0);
    t.add('repeatGrid', 'rg', {
      children: ['tpl'],
      width: 140,
      height: 80,
      columns: 4,
      rows: 3,
      colGap: 10,
      rowGap: 5,
      ...extra,
    });
    return t;
  }

  it('maps a point to its cell', () => {
    expect(hit(grid(), 70, 35)).toEqual({ id: 'tpl', path: ['rg', 'tpl'], part: 'fill', cell: { col: 2, row: 1 } });
    expect(hit(grid(), 5, 5)).toMatchObject({ cell: { col: 0, row: 0 } });
    expect(hit(grid(), 100, 55)).toMatchObject({ cell: { col: 3, row: 2 } });
  });

  it('misses in a gap and outside the grid or cell range', () => {
    expect(hit(grid(), 25, 10)).toBeNull();
    expect(hit(grid(), 10, 22)).toBeNull();
    expect(hit(grid(), 130, 10)).toBeNull(); // x lands in column 4 of 4
    expect(hit(grid(), 10, 500)).toBeNull();
    expect(hit(grid({ columns: 1, rows: 1 }), 40, 10)).toBeNull();
  });

  it('with tolerance, a gap point reaches the nearest cells, later cell first', () => {
    expect(hit(grid(), 26, 10, { tolerancePx: 6 })).toMatchObject({ cell: { col: 1, row: 0 } });
  });

  it('accounts for the template offset and honors a template transform', () => {
    const t = makeDoc();
    t.add('rectangle', 'tpl', { width: 20, height: 20, strokes: [], transform: translateM(10, 10) });
    t.doc.pages[0]?.children.splice(0);
    t.add('repeatGrid', 'rg', {
      children: ['tpl'],
      width: 200,
      height: 200,
      columns: 3,
      rows: 3,
      colGap: 0,
      rowGap: 0,
    });
    expect(hit(t, 45, 15)).toMatchObject({ cell: { col: 1, row: 0 } });
    expect(hit(t, 5, 5)).toBeNull();
  });

  it('skips a hidden or locked template, and handles degenerate templates', () => {
    const t = grid();
    (t.doc.nodes.tpl as { visible: boolean }).visible = false;
    expect(hit(t, 5, 5)).toBeNull();
    const zero = grid();
    zero.doc.nodes.tpl = { ...(zero.doc.nodes.tpl as never as { type: 'rectangle' }), width: 0, height: 0 } as never;
    expect(hit(zero, 5, 5)).toBeNull();
    const empty = makeDoc();
    empty.add('path', 'tpl', { d: '' });
    empty.doc.pages[0]?.children.splice(0);
    empty.add('repeatGrid', 'rg', { children: ['tpl'] });
    expect(hit(empty, 5, 5)).toBeNull();
    const missing = makeDoc();
    missing.add('repeatGrid', 'rg', { children: ['x'] });
    expect(hit(missing, 5, 5)).toBeNull();
  });
});

describe('result paths', () => {
  it('runs from the root to the hit through nested groups', () => {
    const t = makeDoc();
    t.add('artboard', 'ab');
    t.add('group', 'g1', {}, 'ab');
    t.add('group', 'g2', {}, 'g1');
    t.add('rectangle', 'r', { width: 10, height: 10, strokes: [] }, 'g2');
    expect(hit(t, 5, 5)).toEqual({ id: 'r', path: ['ab', 'g1', 'g2', 'r'], part: 'fill' });
  });

  it('walks symbol instances like groups', () => {
    const t = makeDoc();
    t.add('symbolInstance', 'inst', { masterId: 'm', stateId: 's' });
    t.add('rectangle', 'copy', { width: 10, height: 10, strokes: [] }, 'inst');
    t.add('symbolMaster', 'master', { transform: translateM(500, 0) });
    t.add('rectangle', 'src', { width: 10, height: 10, strokes: [] }, 'master');
    expect(hit(t, 5, 5)?.path).toEqual(['inst', 'copy']);
    expect(hit(t, 505, 5)?.path).toEqual(['master', 'src']);
  });
});

describe('cheap rejection', () => {
  function crowd() {
    const t = makeDoc();
    for (let i = 0; i < 20; i += 1) {
      t.add('ellipse', `e${i}`, { width: 50, height: 50, strokes: [stroke(4)], transform: translateM(i * 100, 0) });
      t.add('path', `p${i}`, {
        d: 'M 0 100 C 0 150 50 150 50 100',
        fills: fill(),
        strokes: [stroke(2)],
        transform: translateM(i * 100, 0),
      });
    }
    return t;
  }

  it('does no exact distance or containment work for points far from every shape', () => {
    const t = crowd();
    hit(t, 0, 0); // warm the caches
    distanceStats.distanceCalls = 0;
    distanceStats.containmentCalls = 0;
    expect(hit(t, -500, -500)).toBeNull();
    expect(hit(t, 25, 500)).toBeNull();
    expect(distanceStats.distanceCalls).toBe(0);
    expect(distanceStats.containmentCalls).toBe(0);
  });

  it('runs the exact test only for shapes whose box (grown by stroke and tolerance) holds the point', () => {
    const t = crowd();
    hit(t, 0, 0);
    distanceStats.distanceCalls = 0;
    expect(hit(t, 25, 25)?.id).toBe('e0');
    expect(distanceStats.distanceCalls).toBe(1);
    // 6 units left of the ellipse box: stroke reach 2 + tolerance 3 does not get there.
    distanceStats.distanceCalls = 0;
    expect(hit(t, 92, 25, { tolerancePx: 3 })).toBeNull();
    expect(distanceStats.distanceCalls).toBe(0);
    // Within stroke reach + tolerance of an ellipse box corner region: the exact test runs.
    distanceStats.distanceCalls = 0;
    hit(t, 54, 25, { tolerancePx: 3 });
    expect(distanceStats.distanceCalls).toBeGreaterThan(0);
  });
});

describe('square cap corners on rotated open paths', () => {
  it('hits near the cap corner within the tolerance', () => {
    const t = makeDoc();
    const m = rotate(Math.PI / 4);
    t.add('path', 'p', { d: 'M 0 0 L 100 0', fills: [], strokes: [stroke(10, 'center', 'square')], transform: m });
    const tol = { tolerancePx: 3 };
    expect(hitWorld(t, m, -7.9, -7.9, tol)?.id).toBe('p');
    expect(hitWorld(t, m, -8.5, -8.5, tol)).toBeNull();
    expect(hitWorld(t, m, 107.9, 7.9, tol)?.id).toBe('p');
  });
});

describe('degenerate input', () => {
  it('returns null for a NaN point', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { width: 10, height: 10 });
    expect(hit(t, Number.NaN, 5)).toBeNull();
    expect(hit(t, 5, Number.NaN)).toBeNull();
  });

  it('treats a NaN zoom as 1', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { width: 10, height: 10, strokes: [] });
    expect(hit(t, 5, 5, { zoom: Number.NaN })?.id).toBe('r');
    expect(hit(t, 12, 5, { zoom: Number.NaN, tolerancePx: 3 })?.id).toBe('r');
    expect(hit(t, 14, 5, { zoom: Number.NaN, tolerancePx: 3 })).toBeNull();
  });
});

describe('repeat grid edge cases', () => {
  it('reaches the cell on the other side of a gap narrower than the tolerance', () => {
    const t = makeDoc();
    t.add('rectangle', 'tpl', { width: 20, height: 20, strokes: [] });
    t.doc.pages[0]?.children.splice(0);
    t.add('repeatGrid', 'rg', {
      children: ['tpl'],
      width: 100,
      height: 100,
      columns: 3,
      rows: 1,
      colGap: 2,
      rowGap: 0,
    });
    // Pitch 22; x = 43 is in column 1's box start (22..42)? No: it is 1 right of it, in the gap before column 2.
    expect(hit(t, 21, 10, { tolerancePx: 3 })).toMatchObject({ cell: { col: 1, row: 0 } });
    expect(hit(t, 43, 10, { tolerancePx: 3 })).toMatchObject({ cell: { col: 2, row: 0 } });
    expect(hit(t, 43, 10)).toBeNull();
  });

  it('reports the innermost cell for nested grids', () => {
    const t = makeDoc();
    t.add('rectangle', 'leaf', { width: 10, height: 10, strokes: [] });
    t.doc.pages[0]?.children.splice(0);
    t.add('repeatGrid', 'inner', {
      children: ['leaf'],
      width: 30,
      height: 10,
      columns: 3,
      rows: 1,
      colGap: 5,
      rowGap: 0,
    });
    t.doc.pages[0]?.children.splice(0);
    t.add('repeatGrid', 'outer', {
      children: ['inner'],
      width: 200,
      height: 100,
      columns: 2,
      rows: 2,
      colGap: 10,
      rowGap: 10,
    });
    // inner's box is 30x10 at (0,0): outer pitch is 40x20. Inner cells have pitch 15.
    expect(hit(t, 40 + 15 + 5, 20 + 5)).toMatchObject({
      id: 'leaf',
      path: ['outer', 'inner', 'leaf'],
      cell: { col: 1, row: 0 },
    });
  });
});

describe('effects', () => {
  it('ignores drop shadows and blur halos: only the shape hits (ADR 0006 §4)', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', {
      width: 20,
      height: 20,
      fills: fill(),
      strokes: [],
      effects: [
        { type: 'dropShadow', visible: true, color: '#000000ff', x: 15, y: 15, blur: 8 },
        { type: 'objectBlur', visible: true, amount: 10 },
      ],
    });
    expect(hit(t, 10, 10)).toMatchObject({ id: 'r' });
    expect(hit(t, 30, 30)).toBeNull();
    expect(hit(t, 24, 10)).toBeNull();
  });
});
