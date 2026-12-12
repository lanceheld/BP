import type { Node } from '@bp/model';
import { strokeExtent } from '../geometry/bounds';
import { localOutline } from '../geometry/outline';
import { parsePathData, type PathCommand } from '../geometry/path-data';
import type { Rect } from '../matrix';
import type { ShapeSpec } from './backend';

/** What the scene walk needs to draw a leaf node, built once per node object. */
export interface LeafGeometry {
  /** The shape fills paint; `null` for lines. */
  readonly fill: ShapeSpec | null;
  /** The closed contours: strokes here honor `inside`/`center`/`outside`. */
  readonly closed: ShapeSpec | null;
  /** The open contours (and lines): strokes here are always centered. */
  readonly open: ShapeSpec | null;
  /** The geometry's local box (control points for paths): the gradient box. */
  readonly box: Rect;
  /** `box` grown by what strokes can reach, for culling and layer bounds. */
  readonly paintBox: Rect;
}

const cache = new WeakMap<Node, LeafGeometry | null>();

/** Splits path data into contours: a new one starts at each `M` and after each `Z`. */
export function splitContours(commands: readonly PathCommand[]): PathCommand[][] {
  const out: PathCommand[][] = [];
  let cur: PathCommand[] = [];
  let start: PathCommand = { type: 'M', x: 0, y: 0 };
  const flush = (): void => {
    if (cur.length > 0) {
      out.push(cur);
    }
    cur = [];
  };
  for (const c of commands) {
    if (c.type === 'M') {
      flush();
      start = c;
      cur = [c];
    } else if (cur[cur.length - 1]?.type === 'Z') {
      flush();
      if (c.type !== 'Z') {
        cur = [start, c];
      }
    } else {
      cur.push(c);
    }
  }
  flush();
  return out;
}

function commandsBox(commands: readonly PathCommand[]): Rect {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  const add = (x: number, y: number): void => {
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  };
  for (const c of commands) {
    if (c.type === 'Z') {
      continue;
    }
    add(c.x, c.y);
    if (c.type === 'C') {
      add(c.x1, c.y1);
      add(c.x2, c.y2);
    } else if (c.type === 'Q') {
      add(c.x1, c.y1);
    }
  }
  return minX === Infinity
    ? { x: 0, y: 0, width: 0, height: 0 }
    : { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

function grow(r: Rect, e: number): Rect {
  return e === 0 ? r : { x: r.x - e, y: r.y - e, width: r.width + 2 * e, height: r.height + 2 * e };
}

/** How far strokes reach, including miter spikes. */
function reachOf(node: Node, outline: ReturnType<typeof localOutline>): number {
  const base = strokeExtent(node, outline);
  if (base === 0 || !('strokes' in node)) {
    return base;
  }
  const miter = node.strokes.reduce((m, s) => (s.visible && s.join === 'miter' ? Math.max(m, s.miterLimit) : m), 1);
  return base * miter;
}

function build(node: Node): LeafGeometry | null {
  switch (node.type) {
    case 'rectangle':
    case 'ellipse': {
      const shape: ShapeSpec =
        node.type === 'rectangle'
          ? { kind: 'rect', width: node.width, height: node.height, radii: node.cornerRadius }
          : { kind: 'oval', width: node.width, height: node.height };
      const box = { x: 0, y: 0, width: node.width, height: node.height };
      return { fill: shape, closed: shape, open: null, box, paintBox: grow(box, reachOf(node, null)) };
    }
    case 'polygon': {
      const outline = localOutline(node, 1);
      const pts = outline?.contours[0]?.points;
      if (pts === undefined || pts.length < 4) {
        return null;
      }
      const commands: PathCommand[] = [];
      for (let i = 0; i + 1 < pts.length; i += 2) {
        commands.push({ type: i === 0 ? 'M' : 'L', x: pts[i] as number, y: pts[i + 1] as number });
      }
      commands.push({ type: 'Z' });
      const shape: ShapeSpec = { kind: 'path', key: {}, commands, fillRule: 'nonzero' };
      const box = commandsBox(commands);
      return { fill: shape, closed: shape, open: null, box, paintBox: grow(box, reachOf(node, outline)) };
    }
    case 'line': {
      const commands: PathCommand[] = [
        { type: 'M', x: node.x1, y: node.y1 },
        { type: 'L', x: node.x2, y: node.y2 },
      ];
      const shape: ShapeSpec = { kind: 'path', key: {}, commands, fillRule: 'nonzero' };
      const box = commandsBox(commands);
      return { fill: null, closed: null, open: shape, box, paintBox: grow(box, reachOf(node, localOutline(node, 1))) };
    }
    case 'path': {
      const commands = parsePathData(node.d);
      if (commands.length === 0) {
        return null;
      }
      const whole: ShapeSpec = { kind: 'path', key: {}, commands, fillRule: node.fillRule };
      const contours = splitContours(commands);
      const closedParts = contours.filter((c) => c[c.length - 1]?.type === 'Z');
      const openParts = contours.filter((c) => c[c.length - 1]?.type !== 'Z');
      const part = (parts: PathCommand[][]): ShapeSpec | null =>
        parts.length === 0
          ? null
          : parts.length === contours.length
            ? whole
            : { kind: 'path', key: {}, commands: parts.flat(), fillRule: node.fillRule };
      const box = commandsBox(commands);
      return {
        fill: whole,
        closed: part(closedParts),
        open: part(openParts),
        box,
        paintBox: grow(box, reachOf(node, localOutline(node, 1))),
      };
    }
    default:
      return null;
  }
}

/** The drawable geometry of a leaf node, or `null` when slice 2 doesn't draw its type. Cached per node object. */
export function leafGeometry(node: Node): LeafGeometry | null {
  let g = cache.get(node);
  if (g === undefined) {
    g = build(node);
    cache.set(node, g);
  }
  return g;
}
