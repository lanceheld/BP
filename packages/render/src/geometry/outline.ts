import { DEFAULT_CHARACTER_STYLE, type Node, type TextNode } from '@bp/model';
import { flattenPath, parsePathData } from './path-data';
import type { Contour, Outline } from './outline-types';

export type { Contour, Outline } from './outline-types';

/** Measures a text node's box in local units. Tests pass a fixed one; slice 2 uses CanvasKit's Paragraph. */
export type TextMeasurer = (node: TextNode) => { width: number; height: number };

/**
 * Rough text size: `lines × (lineHeight ?? 1.2·fontSize)` by `0.6·fontSize·chars`, from the first run's style.
 * Slice 2 swaps in CanvasKit's Paragraph.
 */
export const estimateTextSize: TextMeasurer = (node) => {
  const style = node.runs[0]?.style ?? DEFAULT_CHARACTER_STYLE;
  const lines = node.text.split('\n');
  const longest = lines.reduce((n, l) => Math.max(n, l.length), 0);
  return { width: longest * 0.6 * style.fontSize, height: lines.length * (style.lineHeight ?? 1.2 * style.fontSize) };
};

function textBox(node: TextNode, measure: TextMeasurer): { width: number; height: number } {
  switch (node.frame.type) {
    case 'area':
      return { width: node.frame.width, height: node.frame.height };
    case 'autoHeight':
      return { width: node.frame.width, height: measure(node).height };
    default:
      return measure(node);
  }
}

function closed(points: number[]): Contour {
  return { points: Float64Array.from(points), closed: true };
}

function rectContour(width: number, height: number): Contour {
  return closed([0, 0, width, 0, width, height, 0, height]);
}

/** Segments needed so a chord over `sweep` radians of a circle of radius `r` deviates at most `tol`. */
function arcSteps(r: number, tol: number, sweep: number): number {
  if (r <= tol) {
    return 1;
  }
  return Math.min(512, Math.max(1, Math.ceil(sweep / (2 * Math.acos(1 - tol / r)))));
}

function roundedRect(width: number, height: number, radii: readonly number[], tol: number): Contour {
  let [tl = 0, tr = 0, br = 0, bl = 0] = radii;
  let f = 1;
  const limit = (side: number, sum: number): void => {
    if (sum > side) {
      f = Math.min(f, side / sum);
    }
  };
  limit(width, tl + tr);
  limit(width, bl + br);
  limit(height, tl + bl);
  limit(height, tr + br);
  [tl, tr, br, bl] = [tl * f, tr * f, br * f, bl * f];
  const pts: number[] = [];
  const corner = (cx: number, cy: number, r: number, start: number): void => {
    if (r === 0) {
      pts.push(cx, cy);
      return;
    }
    const n = arcSteps(r, tol, Math.PI / 2);
    for (let i = 0; i <= n; i += 1) {
      const a = start + ((Math.PI / 2) * i) / n;
      pts.push(cx + r * Math.cos(a), cy + r * Math.sin(a));
    }
  };
  corner(width - tr, tr, tr, -Math.PI / 2);
  corner(width - br, height - br, br, 0);
  corner(bl, height - bl, bl, Math.PI / 2);
  corner(tl, tl, tl, Math.PI);
  return closed(pts);
}

function ellipse(width: number, height: number, tol: number): Contour {
  const rx = width / 2;
  const ry = height / 2;
  const n = Math.max(8, Math.ceil(arcSteps(Math.max(rx, ry), tol, 2 * Math.PI) / 4) * 4);
  const pts: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const a = (2 * Math.PI * i) / n;
    pts.push(rx + rx * Math.cos(a), ry + ry * Math.sin(a));
  }
  return closed(pts);
}

function polygon(width: number, height: number, sides: number, starRatio: number): Contour {
  const unit: number[] = [];
  const inner = starRatio < 1;
  const total = inner ? sides * 2 : sides;
  for (let i = 0; i < total; i += 1) {
    const a = -Math.PI / 2 + (2 * Math.PI * i) / total;
    const r = inner && i % 2 === 1 ? starRatio : 1;
    unit.push(r * Math.cos(a), r * Math.sin(a));
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < unit.length; i += 2) {
    minX = Math.min(minX, unit[i] as number);
    maxX = Math.max(maxX, unit[i] as number);
    minY = Math.min(minY, unit[i + 1] as number);
    maxY = Math.max(maxY, unit[i + 1] as number);
  }
  const sx = maxX > minX ? width / (maxX - minX) : 1;
  const sy = maxY > minY ? height / (maxY - minY) : 1;
  const pts = unit.map((v, i) => (i % 2 === 0 ? (v - minX) * sx : (v - minY) * sy));
  return closed(pts);
}

interface CacheEntry {
  readonly byTol: Map<number, Outline | null>;
  lastTol: number;
  lastOutline: Outline | null;
}

const cache = new WeakMap<Node, CacheEntry>();

function quantize(tolerance: number): number {
  const tol = tolerance > 0 && Number.isFinite(tolerance) ? tolerance : 1e-6;
  return 2 ** Math.floor(Math.log2(tol));
}

function build(node: Node, tol: number, measure: TextMeasurer): Outline | null {
  switch (node.type) {
    case 'rectangle':
      return { contours: [roundedRect(node.width, node.height, node.cornerRadius, tol)] };
    case 'ellipse':
      return { contours: [ellipse(node.width, node.height, tol)] };
    case 'polygon':
      return { contours: [polygon(node.width, node.height, node.sides, node.starRatio)] };
    case 'line':
      return { contours: [{ points: Float64Array.of(node.x1, node.y1, node.x2, node.y2), closed: false }] };
    case 'path':
      return flattenPath(parsePathData(node.d), tol);
    case 'text': {
      const box = textBox(node, measure);
      return { contours: [rectContour(box.width, box.height)] };
    }
    case 'image':
    case 'video':
    case 'lottie':
      return { contours: [rectContour(node.width, node.height)] };
    default:
      return null;
  }
}

/**
 * The flattened outline of a leaf shape in its local space, or `null` for containers. Results are cached per
 * node object (documents are immutable, so identity is the key) and per tolerance rounded down to a power of two.
 * Text outlines are not cached because the measurer may change.
 */
export function localOutline(node: Node, tolerance: number, measure: TextMeasurer = estimateTextSize): Outline | null {
  if (node.type === 'text') {
    return build(node, tolerance, measure);
  }
  let entry = cache.get(node);
  if (entry?.lastTol === tolerance) {
    return entry.lastOutline;
  }
  const key = quantize(tolerance);
  if (entry === undefined) {
    entry = { byTol: new Map(), lastTol: tolerance, lastOutline: null };
    cache.set(node, entry);
  }
  let outline = entry.byTol.get(key);
  if (outline === undefined) {
    outline = build(node, key, measure);
    entry.byTol.set(key, outline);
  }
  entry.lastTol = tolerance;
  entry.lastOutline = outline;
  return outline;
}
