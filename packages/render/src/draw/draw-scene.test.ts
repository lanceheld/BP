import { solidPaint, type Paint } from '@bp/model';
import { describe, expect, it } from 'vitest';
import { fill, makeDoc, PAGE, RecordingBackend, stroke, translateM, type TestDoc } from '../test-helpers';
import type { FrameInfo, ShapeSpec } from './backend';
import { drawScene } from './draw-scene';
import { parseColor } from './paint';
import { PASTEBOARD_COLOR } from './theme';

const FRAME: FrameInfo = { viewport: { zoom: 1, panX: 0, panY: 0 }, dpr: 1, cssWidth: 1000, cssHeight: 800 };

function run(t: TestDoc, frame: FrameInfo = FRAME): RecordingBackend {
  const backend = new RecordingBackend();
  drawScene(backend, t.doc, PAGE, frame);
  expect(backend.balanced).toBe(true);
  return backend;
}

const colorOf = (hex: string) => parseColor(hex);

/** The red fill of a `fill()` paint. */
const RED = colorOf('#ff0000ff');

describe('frame setup', () => {
  it('clears to the pasteboard, then applies the device matrix', () => {
    const b = run(makeDoc(), { ...FRAME, viewport: { zoom: 2, panX: 10, panY: 20 }, dpr: 3 });
    expect(b.calls[0]).toEqual({ op: 'clear', color: colorOf(PASTEBOARD_COLOR) });
    expect(b.calls[1]).toEqual({ op: 'save' });
    expect(b.calls[2]).toEqual({ op: 'concat', m: [6, 0, 0, 6, 30, 60] });
  });

  it('draws only the pasteboard without a document or for an unknown page', () => {
    const b = new RecordingBackend();
    drawScene(b, null, PAGE, FRAME);
    drawScene(b, makeDoc().doc, 'nope', FRAME);
    expect(b.calls.map((c) => c.op)).toEqual(['clear', 'clear']);
  });
});

describe('leaf shapes', () => {
  it('draws a rectangle with radii, an ellipse, a path, a polygon and a line', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { width: 10, height: 20, cornerRadius: [1, 2, 3, 4], fills: fill(), strokes: [] });
    t.add('ellipse', 'e', { width: 30, height: 40, fills: fill(), strokes: [] });
    t.add('path', 'p', { d: 'M 0 0 L 10 0 L 10 10 Z', fills: fill(), strokes: [], fillRule: 'evenodd' });
    t.add('polygon', 'g', { width: 50, height: 50, sides: 4, fills: fill(), strokes: [] });
    t.add('line', 'l', { x1: 0, y1: 0, x2: 10, y2: 10, strokes: [stroke(2)] });
    const shapes = run(t).draws.map((d) => d.shape);
    expect(shapes[0]).toEqual({ kind: 'rect', width: 10, height: 20, radii: [1, 2, 3, 4] });
    expect(shapes[1]).toEqual({ kind: 'oval', width: 30, height: 40 });
    expect(shapes[2]).toMatchObject({ kind: 'path', fillRule: 'evenodd' });
    expect(shapes[3]).toMatchObject({ kind: 'path', fillRule: 'nonzero' });
    const polygon = shapes[3] as Extract<ShapeSpec, { kind: 'path' }>;
    expect(polygon.commands.filter((c) => c.type === 'L')).toHaveLength(3);
    expect(polygon.commands.at(-1)).toEqual({ type: 'Z' });
    expect(shapes[4]).toMatchObject({
      kind: 'path',
      commands: [
        { type: 'M', x: 0, y: 0 },
        { type: 'L', x: 10, y: 10 },
      ],
    });
  });

  it('applies each node transform with save/concat/restore', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { fills: fill(), strokes: [], transform: translateM(5, 6) });
    const calls = run(t).calls.slice(3, 7);
    expect(calls.map((c) => c.op)).toEqual(['save', 'concat', 'drawShape', 'restore']);
    expect(calls[1]).toEqual({ op: 'concat', m: [1, 0, 0, 1, 5, 6] });
  });

  it('draws nothing for text, images, video, lottie, boolean groups or an empty path', () => {
    const t = makeDoc();
    t.add('text', 't');
    t.add('image', 'i', { resourceId: 'res' });
    t.add('video', 'v', { resourceId: 'res' });
    t.add('lottie', 'l', { resourceId: 'res' });
    t.add('path', 'p', { d: '', fills: fill() });
    // A boolean group's operands are not drawn on their own until PathOps lands.
    t.add('rectangle', 'operand', { fills: fill() });
    t.doc.pages[0]?.children.pop();
    t.add('booleanGroup', 'b', { children: ['operand'] });
    expect(run(t).draws).toHaveLength(0);
  });

  it('skips a node with a singular transform', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { fills: fill(), strokes: [], transform: [0, 0, 0, 0, 0, 0] });
    expect(run(t).draws).toHaveLength(0);
  });
});

describe('paint order and visibility', () => {
  it('paints fills then strokes, each in array order', () => {
    const t = makeDoc();
    const blue: Paint = solidPaint('#0000ffff');
    t.add('rectangle', 'r', {
      fills: [solidPaint('#ff0000ff'), blue],
      strokes: [
        { ...stroke(2, 'center'), paint: solidPaint('#00ff00ff') },
        { ...stroke(2, 'center'), paint: solidPaint('#ffff00ff') },
      ],
    });
    const colors = run(t).draws.map((d) => (d.paint.shader.type === 'solid' ? d.paint.shader.color : null));
    expect(colors).toEqual([colorOf('#ff0000ff'), colorOf('#0000ffff'), colorOf('#00ff00ff'), colorOf('#ffff00ff')]);
    expect(run(t).draws.map((d) => d.paint.style)).toEqual(['fill', 'fill', 'stroke', 'stroke']);
  });

  it('draws siblings bottom first', () => {
    const t = makeDoc();
    t.add('rectangle', 'a', { fills: [solidPaint('#111111ff')], strokes: [] });
    t.add('rectangle', 'b', { fills: [solidPaint('#222222ff')], strokes: [] });
    const first = run(t).draws.map((d) => (d.paint.shader.type === 'solid' ? d.paint.shader.color[0] : -1));
    expect(first[0]).toBeCloseTo(0x11 / 255);
    expect(first[1]).toBeCloseTo(0x22 / 255);
  });

  it('skips hidden nodes and their subtrees but draws locked ones', () => {
    const t = makeDoc();
    t.add('group', 'g', { visible: false });
    t.add('rectangle', 'inHidden', { fills: fill(), strokes: [] }, 'g');
    t.add('rectangle', 'hidden', { fills: fill(), strokes: [], visible: false });
    t.add('rectangle', 'locked', { fills: fill(), strokes: [], locked: true });
    expect(run(t).draws).toHaveLength(1);
  });

  it('skips hidden paints, hidden strokes, zero-width strokes and unsupported paint types', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', {
      fills: [
        { ...solidPaint('#ff0000ff'), visible: false },
        { type: 'angular', visible: true, center: [0.5, 0.5], angle: 0, stops: [] },
        { type: 'image', visible: true, resourceId: 'x', scaleMode: 'cover' },
      ],
      strokes: [{ ...stroke(2), visible: false }, stroke(0)],
    });
    expect(run(t).draws).toHaveLength(0);
  });

  it('skips a node with zero opacity', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { fills: fill(), strokes: [], opacity: 0 });
    expect(run(t).draws).toHaveLength(0);
  });
});

describe('stroke alignment', () => {
  const one = (align: 'inside' | 'center' | 'outside') => {
    const t = makeDoc();
    t.add('rectangle', 'r', { width: 50, height: 50, fills: [], strokes: [stroke(4, align)] });
    return run(t);
  };

  it('center strokes at the width with no clip', () => {
    const b = one('center');
    expect(b.calls.some((c) => c.op === 'clipShape')).toBe(false);
    expect(b.draws[0]?.paint.stroke?.width).toBe(4);
  });

  it('inside clips to the shape and strokes at twice the width', () => {
    const b = one('inside');
    expect(b.calls.filter((c) => c.op === 'clipShape')).toEqual([
      expect.objectContaining({ op: 'clipShape', clip: 'intersect' }),
    ]);
    expect(b.draws[0]?.paint.stroke?.width).toBe(8);
  });

  it('outside clips away the shape and strokes at twice the width', () => {
    const b = one('outside');
    expect(b.calls.filter((c) => c.op === 'clipShape')).toEqual([
      expect.objectContaining({ op: 'clipShape', clip: 'difference' }),
    ]);
    expect(b.draws[0]?.paint.stroke?.width).toBe(8);
  });

  it('keeps the clip inside its own save/restore', () => {
    const ops = one('inside').calls.map((c) => c.op);
    const i = ops.indexOf('clipShape');
    expect(ops[i - 1]).toBe('save');
    expect(ops[i + 1]).toBe('drawShape');
    expect(ops[i + 2]).toBe('restore');
  });

  it('centers strokes on lines and open contours whatever the alignment', () => {
    const t = makeDoc();
    t.add('line', 'l', { strokes: [stroke(4, 'inside')] });
    t.add('path', 'p', { d: 'M 0 0 L 10 10', fills: [], strokes: [stroke(6, 'outside')] });
    const b = run(t);
    expect(b.calls.some((c) => c.op === 'clipShape')).toBe(false);
    expect(b.draws.map((d) => d.paint.stroke?.width)).toEqual([4, 6]);
  });

  it('draws a path with open and closed contours as two shapes', () => {
    const t = makeDoc();
    t.add('path', 'p', { d: 'M 0 0 L 10 0 L 10 10 Z M 20 0 L 30 10', fills: [], strokes: [stroke(2, 'inside')] });
    const b = run(t);
    const strokes = b.draws.filter((d) => d.paint.style === 'stroke');
    expect(strokes).toHaveLength(2);
    // Open part: centered at the width; closed part: clipped and doubled.
    expect(strokes.map((d) => d.paint.stroke?.width).sort()).toEqual([2, 4]);
    const open = strokes.find((d) => d.paint.stroke?.width === 2)?.shape as Extract<ShapeSpec, { kind: 'path' }>;
    const closed = strokes.find((d) => d.paint.stroke?.width === 4)?.shape as Extract<ShapeSpec, { kind: 'path' }>;
    expect(open.commands.some((c) => c.type === 'Z')).toBe(false);
    expect(closed.commands.at(-1)).toEqual({ type: 'Z' });
    expect(b.calls.filter((c) => c.op === 'clipShape')).toHaveLength(1);
  });

  it('starts a new contour after Z without M', () => {
    const t = makeDoc();
    t.add('path', 'p', { d: 'M 0 0 L 10 0 L 10 10 Z L 5 5', fills: [], strokes: [stroke(2, 'center')] });
    const shapes = run(t).draws.map((d) => d.shape as Extract<ShapeSpec, { kind: 'path' }>);
    expect(shapes).toHaveLength(2);
    // The open part is stroked first, then the closed one.
    expect(shapes[0]?.commands).toEqual([
      { type: 'M', x: 0, y: 0 },
      { type: 'L', x: 5, y: 5 },
    ]);
    expect(shapes[1]?.commands[0]).toEqual({ type: 'M', x: 0, y: 0 });
    expect(shapes[1]?.commands.at(-1)).toEqual({ type: 'Z' });
  });

  it('puts dash into the stroke spec', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { fills: [], strokes: [{ ...stroke(2, 'center'), dash: [4, 2], dashOffset: 1 }] });
    expect(run(t).draws[0]?.paint.stroke).toMatchObject({ dash: [4, 2], dashOffset: 1 });
  });
});

describe('opacity', () => {
  it('folds the opacity of a single-paint leaf into the paint', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { fills: fill(), strokes: [], opacity: 0.5 });
    const b = run(t);
    expect(b.calls.some((c) => c.op === 'saveLayer')).toBe(false);
    expect(b.draws[0]?.paint.opacity).toBe(0.5);
  });

  it('uses a layer for a leaf with several paints', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { width: 10, height: 10, fills: fill(), strokes: [stroke(2, 'center')], opacity: 0.5 });
    const b = run(t);
    expect(b.calls.filter((c) => c.op === 'saveLayer')).toEqual([
      {
        op: 'saveLayer',
        layer: { opacity: 0.5, blend: 'normal', filter: null, bounds: { x: -4, y: -4, width: 18, height: 18 } },
      },
    ]);
    expect(b.draws.map((d) => d.paint.opacity)).toEqual([1, 1]);
  });

  it('uses a layer for a translucent container', () => {
    const t = makeDoc();
    t.add('group', 'g', { opacity: 0.25 });
    t.add('rectangle', 'r', { fills: fill(), strokes: [] }, 'g');
    const b = run(t);
    expect(b.calls.filter((c) => c.op === 'saveLayer')).toEqual([
      { op: 'saveLayer', layer: { opacity: 0.25, blend: 'normal', filter: null, bounds: null } },
    ]);
    expect(b.draws[0]?.paint.opacity).toBe(1);
  });

  it('adds no layer for opaque containers', () => {
    const t = makeDoc();
    t.add('group', 'g');
    t.add('rectangle', 'r', { fills: fill(), strokes: [] }, 'g');
    expect(run(t).calls.some((c) => c.op === 'saveLayer')).toBe(false);
  });
});

describe('masks', () => {
  function masked(maskType: 'ellipse' | 'group') {
    const t = makeDoc();
    t.add('group', 'g', { transform: translateM(100, 0) });
    if (maskType === 'ellipse') {
      t.add(
        'ellipse',
        'm',
        { width: 40, height: 30, transform: translateM(10, 20), visible: false, fills: fill() },
        'g',
      );
    } else {
      t.add('group', 'm', { transform: translateM(10, 20) }, 'g');
      t.add('rectangle', 'mc', { width: 40, height: 30, fills: fill(), strokes: [] }, 'm');
    }
    t.add('rectangle', 'r', { width: 100, height: 100, fills: fill(), strokes: [] }, 'g');
    (t.doc.nodes.g as { maskId?: string }).maskId = 'm';
    return t;
  }

  it('clips the other children by the mask shape and never paints the mask', () => {
    const b = run(masked('ellipse'));
    expect(b.draws).toHaveLength(1);
    expect(b.draws[0]?.shape).toMatchObject({ kind: 'rect', width: 100 });
    const ops = b.calls.map((c) => c.op);
    const clip = b.calls.findIndex((c) => c.op === 'clipShape');
    expect(b.calls[clip]).toMatchObject({ clip: 'intersect', shape: { kind: 'oval', width: 40, height: 30 } });
    // The clip is made under the mask's transform and the matrix is restored before the children.
    expect(b.calls[clip - 1]).toEqual({ op: 'concat', m: [1, 0, 0, 1, 10, 20] });
    expect(b.calls[clip + 1]).toMatchObject({ op: 'concat' });
    expect((b.calls[clip + 1] as { m: number[] }).m.map((v) => v + 0)).toEqual([1, 0, 0, 1, -10, -20]);
    expect(ops.indexOf('drawShape')).toBeGreaterThan(clip);
  });

  it('clips to the bounds of a container mask', () => {
    const b = run(masked('group'));
    expect(b.draws).toHaveLength(1);
    const clip = b.calls.find((c) => c.op === 'clipRect');
    expect(clip).toEqual({ op: 'clipRect', r: { x: 0, y: 0, width: 40, height: 30 } });
  });

  it('draws nothing when the mask has a singular transform', () => {
    const t = masked('ellipse');
    (t.doc.nodes.m as { transform: number[] }).transform = [0, 0, 0, 0, 0, 0];
    expect(run(t).draws).toHaveLength(0);
  });

  it('ignores a maskId that is not a child', () => {
    const t = makeDoc();
    t.add('group', 'g');
    t.add('rectangle', 'r', { fills: fill(), strokes: [] }, 'g');
    (t.doc.nodes.g as { maskId?: string }).maskId = 'elsewhere';
    const b = run(t);
    expect(b.draws).toHaveLength(1);
    expect(b.calls.some((c) => c.op === 'clipShape' || c.op === 'clipRect')).toBe(false);
  });
});

describe('artboards', () => {
  function artboard(clipContent: boolean, fills = [solidPaint('#ffffffff')]) {
    const t = makeDoc();
    t.add('artboard', 'a', {
      width: 200,
      height: 100,
      clipContent,
      fills,
      strokes: [stroke(4)],
      transform: translateM(50, 50),
    });
    t.add('rectangle', 'r', { fills: fill(), strokes: [] }, 'a');
    return run(t);
  }

  it('paints the background over the artboard rect before its children, and no stroke', () => {
    const b = artboard(true);
    expect(b.draws).toHaveLength(2);
    expect(b.draws[0]).toMatchObject({
      shape: { kind: 'rect', width: 200, height: 100, radii: [0, 0, 0, 0] },
      paint: { style: 'fill', shader: { type: 'solid', color: [1, 1, 1, 1] } },
    });
    expect(b.draws[1]?.paint.shader).toEqual({ type: 'solid', color: RED });
  });

  it('clips children to the artboard only when clipContent is set', () => {
    const clipped = artboard(true);
    const clipIndex = clipped.calls.findIndex((c) => c.op === 'clipRect');
    expect(clipped.calls[clipIndex]).toEqual({ op: 'clipRect', r: { x: 0, y: 0, width: 200, height: 100 } });
    // After the background, before the child.
    expect(clipped.calls.findIndex((c) => c.op === 'drawShape')).toBeLessThan(clipIndex);
    expect(artboard(false).calls.some((c) => c.op === 'clipRect')).toBe(false);
  });

  it('paints several background fills in order and skips hidden ones', () => {
    const b = artboard(true, [
      solidPaint('#ff0000ff'),
      { ...solidPaint('#00ff00ff'), visible: false },
      solidPaint('#0000ffff'),
    ]);
    expect(b.draws.slice(0, 2).map((d) => d.paint.shader)).toEqual([
      { type: 'solid', color: RED },
      { type: 'solid', color: colorOf('#0000ffff') },
    ]);
  });

  it('layers a translucent artboard', () => {
    const t = makeDoc();
    t.add('artboard', 'a', { width: 10, height: 10, opacity: 0.5 });
    expect(run(t).calls).toContainEqual({
      op: 'saveLayer',
      layer: { opacity: 0.5, blend: 'normal', filter: null, bounds: { x: 0, y: 0, width: 10, height: 10 } },
    });
  });
});

describe('scroll groups', () => {
  it('clips to the viewport and culls by it', () => {
    const t = makeDoc();
    t.add('scrollGroup', 's', { viewport: { x: 10, y: 20, width: 30, height: 40 } });
    t.add('rectangle', 'r', { fills: fill(), strokes: [] }, 's');
    const b = run(t);
    expect(b.calls).toContainEqual({ op: 'clipRect', r: { x: 10, y: 20, width: 30, height: 40 } });
    expect(b.draws).toHaveLength(1);
    const far = makeDoc();
    far.add('scrollGroup', 's', { viewport: { x: 5000, y: 0, width: 30, height: 40 } });
    far.add('rectangle', 'r', { fills: fill(), strokes: [] }, 's');
    expect(run(far).draws).toHaveLength(0);
  });
});

/** A repeat grid at the page root whose template is a red rectangle `cell`. */
function gridDoc(grid: Record<string, unknown>, cell: Record<string, unknown> = {}): TestDoc {
  const t = makeDoc();
  t.add('rectangle', 'cell', { fills: fill(), strokes: [], ...cell });
  t.doc.pages[0]?.children.splice(0);
  t.add('repeatGrid', 'g', { children: ['cell'], ...grid });
  return t;
}

describe('repeat grids', () => {
  function grid(columns: number, rows: number, frame: FrameInfo = FRAME) {
    const t = gridDoc({ width: 1000, height: 1000, columns, rows, colGap: 10, rowGap: 20 }, { width: 40, height: 30 });
    return run(t, frame);
  }

  it('draws the template per cell, row-major, shifted by the pitch', () => {
    const b = grid(3, 2);
    expect(b.draws).toHaveLength(6);
    const shifts = b.calls
      .filter((c): c is Extract<typeof c, { op: 'concat' }> => c.op === 'concat')
      .map((c) => [c.m[4], c.m[5]])
      // Skip the device matrix and the grid transform, then drop each cell's own identity transform.
      .slice(2)
      .filter((_, i) => i % 2 === 0);
    expect(shifts).toEqual([
      [0, 0],
      [50, 0],
      [100, 0],
      [0, 50],
      [50, 50],
      [100, 50],
    ]);
  });

  it('clips to the grid rect', () => {
    expect(grid(2, 2).calls).toContainEqual({ op: 'clipRect', r: { x: 0, y: 0, width: 1000, height: 1000 } });
  });

  it('draws only the visible cells of a large grid', () => {
    // 1000 x 1000 cells; a 100x100 screen shows about 2 x 2 of them.
    const big = grid(1000, 1000, { ...FRAME, cssWidth: 100, cssHeight: 100 });
    expect(big.draws.length).toBeGreaterThan(0);
    expect(big.draws.length).toBeLessThan(16);
  });

  it('draws nothing for a grid without a template or off screen', () => {
    const empty = makeDoc();
    empty.add('path', 'cell', { d: '' });
    empty.doc.pages[0]?.children.splice(0);
    empty.add('repeatGrid', 'g', { children: ['cell'] });
    expect(run(empty).draws).toHaveLength(0);
    expect(run(gridDoc({ width: 100, height: 100, transform: translateM(5000, 0) })).draws).toHaveLength(0);
  });

  it('covers every cell when the pitch is zero', () => {
    const t = gridDoc({ width: 10, height: 10, columns: 2, rows: 2 }, { width: 0, height: 0 });
    expect(run(t).draws).toHaveLength(4);
  });
});

describe('culling', () => {
  it('drops leaves outside the visible area but keeps those touching it', () => {
    const t = makeDoc();
    t.add('rectangle', 'in', { width: 10, height: 10, fills: fill(), strokes: [] });
    t.add('rectangle', 'out', { width: 10, height: 10, fills: fill(), strokes: [], transform: translateM(2000, 0) });
    t.add('rectangle', 'edge', { width: 10, height: 10, fills: fill(), strokes: [], transform: translateM(995, 0) });
    expect(run(t).draws).toHaveLength(2);
  });

  it('accounts for the viewport pan and zoom', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { width: 10, height: 10, fills: fill(), strokes: [], transform: translateM(2000, 0) });
    expect(run(t, { ...FRAME, viewport: { zoom: 1, panX: -1900, panY: 0 } }).draws).toHaveLength(1);
    expect(run(t, { ...FRAME, viewport: { zoom: 0.25, panX: 0, panY: 0 } }).draws).toHaveLength(1);
    expect(run(t, { ...FRAME, viewport: { zoom: 2, panX: 0, panY: 0 } }).draws).toHaveLength(0);
    expect(run(t).draws).toHaveLength(0);
  });

  it('keeps a leaf whose stroke reaches into view', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', {
      width: 10,
      height: 10,
      fills: [],
      strokes: [stroke(40, 'outside')],
      transform: translateM(1020, 0),
    });
    expect(run(t).draws).toHaveLength(1);
  });

  it('culls a clipping artboard by its rect, but not one that lets children overflow', () => {
    const make = (clipContent: boolean) => {
      const t = makeDoc();
      t.add('artboard', 'a', { width: 100, height: 100, clipContent, transform: translateM(-500, 0) });
      t.add(
        'rectangle',
        'r',
        { width: 10, height: 10, fills: fill(), strokes: [], transform: translateM(505, 5) },
        'a',
      );
      return run(t);
    };
    expect(make(true).draws).toHaveLength(0);
    expect(make(false).draws).toHaveLength(2);
  });
});

describe('symbols', () => {
  it('draws the children of masters and instances', () => {
    const t = makeDoc();
    t.add('symbolInstance', 'i', { masterId: 'm', stateId: 's' });
    t.add('rectangle', 'r', { fills: fill(), strokes: [] }, 'i');
    expect(run(t).draws).toHaveLength(1);
  });
});

describe('gradients', () => {
  it('scales gradient points to the node box', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', {
      width: 200,
      height: 100,
      strokes: [],
      fills: [
        {
          type: 'linear',
          visible: true,
          start: [0, 0],
          end: [1, 1],
          stops: [
            { offset: 0, color: '#000000ff' },
            { offset: 1, color: '#ffffffff' },
          ],
        },
      ],
    });
    expect(run(t).draws[0]?.paint.shader).toMatchObject({
      type: 'linear',
      start: { x: 0, y: 0 },
      end: { x: 200, y: 100 },
    });
  });

  it('uses the control-point bounds as the box of a path', () => {
    const t = makeDoc();
    t.add('path', 'p', {
      d: 'M 100 100 C 100 100 140 120 150 200 Q 160 100 120 80 Z',
      strokes: [],
      fills: [
        {
          type: 'linear',
          visible: true,
          start: [0, 0],
          end: [1, 1],
          stops: [
            { offset: 0, color: '#000000ff' },
            { offset: 1, color: '#ffffffff' },
          ],
        },
      ],
    });
    expect(run(t).draws[0]?.paint.shader).toMatchObject({ start: { x: 100, y: 80 }, end: { x: 160, y: 200 } });
  });
});

// ---- ADR 0006: effects, blend modes and isolation ----

const SHADOW = { type: 'dropShadow', visible: true, color: '#000000ff', x: 4, y: 4, blur: 4 } as const;

describe('layer placement', () => {
  it('opens the layer in the parent space, before the node transform', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', {
      width: 10,
      height: 10,
      fills: fill(),
      strokes: [],
      transform: translateM(20, 30),
      effects: [SHADOW],
    });
    const b = run(t);
    const ops = b.calls.slice(3, 9).map((c) => c.op);
    expect(ops).toEqual(['save', 'saveLayer', 'concat', 'drawShape', 'restore', 'restore']);
    const layer = b.calls.find((c) => c.op === 'saveLayer');
    // The box moved to (20, 30), grown by 3 sigma = 6 around plus the (4, 4) offset.
    expect(layer).toMatchObject({
      layer: {
        opacity: 1,
        blend: 'normal',
        bounds: { x: 20 - 2, y: 30 - 2, width: 10 + 2 + 10, height: 10 + 2 + 10 },
        filter: { blurSigma: 0, innerShadows: [], dropShadows: [{ dx: 4, dy: 4, sigma: 2 }] },
      },
    });
  });

  it('transforms the layer bounds with the node transform', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', {
      width: 10,
      height: 10,
      fills: fill(),
      strokes: [],
      transform: [0, 1, -1, 0, 0, 0],
      effects: [{ type: 'objectBlur', visible: true, amount: 2 }],
    });
    const layer = run(t).calls.find((c) => c.op === 'saveLayer');
    expect(layer).toMatchObject({ layer: { bounds: { x: -13, y: -3, width: 16, height: 16 } } });
  });
});

describe('blend modes on leaves', () => {
  it('puts the blend and folded opacity on the paint of a single-step leaf, with no layer', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { fills: fill(), strokes: [], blendMode: 'multiply', opacity: 0.5 });
    const b = run(t);
    expect(b.calls.some((c) => c.op === 'saveLayer')).toBe(false);
    expect(b.draws[0]?.paint).toMatchObject({ blend: 'multiply', opacity: 0.5 });
  });

  it('draws normal without a blend field', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { fills: fill(), strokes: [] });
    expect(run(t).draws[0]?.paint.blend).toBeUndefined();
  });

  it('blends once on the layer when a leaf has several paints', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { width: 10, height: 10, fills: fill(), strokes: [stroke(2)], blendMode: 'screen' });
    const b = run(t);
    expect(b.calls.filter((c) => c.op === 'saveLayer')).toMatchObject([{ layer: { blend: 'screen', opacity: 1 } }]);
    expect(b.draws.every((d) => d.paint.blend === undefined)).toBe(true);
  });

  it('opens a layer with the blend for a single paint plus a filter', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { fills: fill(), strokes: [], blendMode: 'overlay', opacity: 0.5, effects: [SHADOW] });
    const b = run(t);
    expect(b.calls.filter((c) => c.op === 'saveLayer')).toMatchObject([{ layer: { blend: 'overlay', opacity: 0.5 } }]);
    expect(b.draws[0]?.paint).toMatchObject({ opacity: 1 });
    expect(b.draws[0]?.paint.blend).toBeUndefined();
  });

  it('ignores hidden effects: the same calls as without effects', () => {
    const plain = makeDoc();
    plain.add('rectangle', 'r', { fills: fill(), strokes: [] });
    const hidden = makeDoc();
    hidden.add('rectangle', 'r', { fills: fill(), strokes: [], effects: [{ ...SHADOW, visible: false }] });
    expect(run(hidden).calls).toEqual(run(plain).calls);
  });
});

describe('blend modes on containers', () => {
  function groupWith(
    blendMode: 'normal' | 'multiply' | 'passThrough',
    opacity = 1,
    childBlend: 'normal' | 'multiply' = 'multiply',
  ) {
    const t = makeDoc();
    t.add('group', 'g', { blendMode, opacity });
    t.add('rectangle', 'r', { fills: fill(), strokes: [], blendMode: childBlend }, 'g');
    return t;
  }
  const layers = (b: RecordingBackend) => b.calls.filter((c) => c.op === 'saveLayer');

  it('opens a layer with the group blend mode', () => {
    expect(layers(run(groupWith('multiply')))).toMatchObject([{ layer: { blend: 'multiply', bounds: null } }]);
  });

  it('opens no layer for pass through, so the child blends with the backdrop', () => {
    const b = run(groupWith('passThrough'));
    expect(layers(b)).toEqual([]);
    expect(b.draws[0]?.paint.blend).toBe('multiply');
  });

  it('uses a source-over layer for pass through with opacity', () => {
    expect(layers(run(groupWith('passThrough', 0.5)))).toMatchObject([{ layer: { blend: 'normal', opacity: 0.5 } }]);
  });

  it('isolates a normal group only when a descendant blends', () => {
    expect(layers(run(groupWith('normal')))).toMatchObject([{ layer: { blend: 'normal', opacity: 1 } }]);
    expect(layers(run(groupWith('normal', 1, 'normal')))).toEqual([]);
  });

  it('isolates through a pass-through group in between, and every artboard ancestor', () => {
    const t = makeDoc();
    t.add('artboard', 'a', { width: 50, height: 50 });
    t.add('group', 'outer', { blendMode: 'normal' }, 'a');
    t.add('group', 'inner', { blendMode: 'passThrough' }, 'outer');
    t.add('rectangle', 'r', { fills: fill(), strokes: [], blendMode: 'difference' }, 'inner');
    expect(layers(run(t))).toHaveLength(2);
  });

  it('opens no extra layers in a document with no blend modes', () => {
    const t = makeDoc();
    t.add('artboard', 'a', { width: 50, height: 50 });
    t.add('group', 'g', {}, 'a');
    t.add('rectangle', 'r', { fills: fill(), strokes: [] }, 'g');
    expect(layers(run(t))).toEqual([]);
  });

  it('survives a missing child and a cyclic reference', () => {
    const t = makeDoc();
    t.add('group', 'g', { blendMode: 'normal' });
    t.add('rectangle', 'r', { fills: fill(), strokes: [], blendMode: 'multiply' }, 'g');
    const g = t.doc.nodes.g;
    if (g !== undefined && 'children' in g) {
      g.children.push('ghost', 'g');
    }
    expect(() => run(t)).not.toThrow();
  });
});

describe('background blur', () => {
  const GLASS = { type: 'backgroundBlur', visible: true, amount: 10, brightness: 20, opacity: 0.4 } as const;

  it('draws the backdrop before the layer and tints the fills by the effect opacity', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', {
      width: 20,
      height: 10,
      fills: fill(),
      strokes: [stroke(2)],
      opacity: 0.5,
      effects: [GLASS],
      transform: translateM(5, 5),
    });
    const b = run(t);
    const ops = b.calls.slice(3).map((c) => c.op);
    expect(ops.slice(0, 8)).toEqual([
      'save',
      'save',
      'concat',
      'backdropBlur',
      'restore',
      'saveLayer',
      'concat',
      'drawShape',
    ]);
    expect(b.calls.find((c) => c.op === 'backdropBlur')).toMatchObject({
      sigma: 5,
      brightness: 20,
      opacity: 0.5,
      box: { x: 0, y: 0, width: 20, height: 10 },
      clip: { kind: 'rect' },
    });
    // The layer carries the node opacity; the fill is tinted, the stroke stays at full.
    expect(b.draws.map((d) => d.paint.opacity)).toEqual([0.4, 1]);
    expect(b.balanced).toBe(true);
  });

  it('folds the node opacity into a lone fill without a layer', () => {
    const t = makeDoc();
    t.add('rectangle', 'r', { fills: fill(), strokes: [], opacity: 0.5, effects: [GLASS] });
    const b = run(t);
    expect(b.calls.some((c) => c.op === 'saveLayer')).toBe(false);
    expect(b.draws[0]?.paint.opacity).toBeCloseTo(0.2, 10);
  });

  it('is ignored on containers and on shapes without a fill shape', () => {
    const t = makeDoc();
    t.add('group', 'g', { effects: [GLASS] });
    t.add('rectangle', 'r', { fills: fill(), strokes: [] }, 'g');
    t.add('line', 'l', { x1: 0, y1: 0, x2: 10, y2: 0, strokes: [stroke(2)], effects: [GLASS] });
    const b = run(t);
    expect(b.calls.some((c) => c.op === 'backdropBlur')).toBe(false);
  });
});

describe('effects on containers, masks and culling', () => {
  it('layers a group with a shadow, unbounded', () => {
    const t = makeDoc();
    t.add('group', 'g', { effects: [SHADOW] });
    t.add('rectangle', 'r', { fills: fill(), strokes: [] }, 'g');
    const layer = run(t).calls.find((c) => c.op === 'saveLayer');
    expect(layer).toMatchObject({ layer: { bounds: null, filter: { dropShadows: [{ dx: 4 }] } } });
  });

  it('opens a masked group layer before the mask clip', () => {
    const t = makeDoc();
    t.add('group', 'g', { effects: [SHADOW], maskId: 'm' });
    t.add('ellipse', 'm', { width: 10, height: 10, fills: fill(), strokes: [], effects: [SHADOW] }, 'g');
    t.add('rectangle', 'r', { fills: fill(), strokes: [] }, 'g');
    const b = run(t);
    const ops = b.calls.map((c) => c.op);
    expect(ops.indexOf('saveLayer')).toBeLessThan(ops.indexOf('clipShape'));
    // The mask child is never painted, so only the group's layer is opened.
    expect(ops.filter((o) => o === 'saveLayer')).toHaveLength(1);
  });

  it('bounds a clipping artboard layer to its rect and an unclipped one to nothing', () => {
    const t = makeDoc();
    t.add('artboard', 'clip', { width: 10, height: 10, effects: [SHADOW] });
    t.add('artboard', 'free', { width: 10, height: 10, clipContent: false, effects: [SHADOW] });
    const layers = run(t).calls.filter((c) => c.op === 'saveLayer');
    expect(layers).toMatchObject([
      { layer: { bounds: { x: -2, y: -2, width: 22, height: 22 } } },
      { layer: { bounds: null } },
    ]);
  });

  it('draws a leaf whose shadow reaches the screen even though its geometry is outside', () => {
    const frame = { ...FRAME, cssWidth: 100, cssHeight: 100 };
    const make = (effects: Record<string, unknown>) => {
      const t = makeDoc();
      t.add('rectangle', 'r', {
        width: 10,
        height: 10,
        fills: fill(),
        strokes: [],
        transform: translateM(110, 0),
        ...effects,
      } as never);
      return t;
    };
    expect(run(make({}), frame).draws).toHaveLength(0);
    const shadow = { effects: [{ ...SHADOW, x: -40, y: 0, blur: 10 }] };
    expect(run(make(shadow), frame).draws).toHaveLength(1);
    const far = { effects: [{ ...SHADOW, x: 40, y: 0, blur: 10 }] };
    expect(run(make(far), frame).draws).toHaveLength(0);
  });

  it('culls clipping artboards and scroll groups by their grown rect', () => {
    const frame = { ...FRAME, cssWidth: 100, cssHeight: 100 };
    const t = makeDoc();
    t.add('artboard', 'a', {
      width: 10,
      height: 10,
      transform: translateM(110, 0),
      fills: fill(),
      effects: [{ ...SHADOW, x: -40, blur: 10 }],
    });
    t.add('scrollGroup', 's', {
      viewport: { x: 200, y: 0, width: 10, height: 10 },
      effects: [{ ...SHADOW, x: -40, blur: 10 }],
    });
    t.add('rectangle', 'r', { width: 5, height: 5, fills: fill(), strokes: [], transform: translateM(205, 0) }, 's');
    const b = run(t, frame);
    expect(b.draws).toHaveLength(1);
  });

  it('draws a cell whose shadow reaches the screen from off screen, and not one whose shadow misses it', () => {
    const make = (x: number) => {
      const t = makeDoc();
      t.add('rectangle', 'cell', {
        width: 20,
        height: 20,
        fills: fill(),
        strokes: [],
        effects: [{ ...SHADOW, x, y: 0, blur: 0 }],
      });
      t.doc.pages[0]?.children.splice(0);
      t.add('repeatGrid', 'grid', { children: ['cell'], width: 100, height: 20, columns: 5, rows: 1 });
      return t;
    };
    const frame = { ...FRAME, viewport: { zoom: 1, panX: -35, panY: 0 } };
    const layers = (b: RecordingBackend) => b.calls.filter((c) => c.op === 'saveLayer').length;
    expect(layers(run(make(30), frame))).toBe(5);
    // Without the shadow reaching right, cell 0 (0..20) is off screen.
    expect(layers(run(make(0), frame))).toBe(4);
    // A shadow cast to the left brings in the cells to the right of the view.
    expect(layers(run(make(-30), { ...frame, cssWidth: 40 }))).toBeGreaterThan(0);
  });

  it('draws the template effects in every repeat grid cell', () => {
    const t = makeDoc();
    t.add('rectangle', 'cell', { width: 20, height: 20, fills: fill(), strokes: [], effects: [SHADOW] });
    t.doc.pages[0]?.children.splice(0);
    t.add('repeatGrid', 'grid', { children: ['cell'], width: 100, height: 50, columns: 2, rows: 1 });
    const b = run(t);
    expect(b.calls.filter((c) => c.op === 'saveLayer')).toHaveLength(2);
  });
});
