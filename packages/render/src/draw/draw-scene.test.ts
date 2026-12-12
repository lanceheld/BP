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
      { op: 'saveLayer', opacity: 0.5, bounds: { x: -4, y: -4, width: 18, height: 18 } },
    ]);
    expect(b.draws.map((d) => d.paint.opacity)).toEqual([1, 1]);
  });

  it('uses a layer for a translucent container', () => {
    const t = makeDoc();
    t.add('group', 'g', { opacity: 0.25 });
    t.add('rectangle', 'r', { fills: fill(), strokes: [] }, 'g');
    const b = run(t);
    expect(b.calls.filter((c) => c.op === 'saveLayer')).toEqual([{ op: 'saveLayer', opacity: 0.25, bounds: null }]);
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
      opacity: 0.5,
      bounds: { x: 0, y: 0, width: 10, height: 10 },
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
