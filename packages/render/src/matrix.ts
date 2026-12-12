import type { Matrix } from '@bp/model';
import type { Point } from './viewport';

/** An axis-aligned rectangle. */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** `a · b`: `b` is applied first, then `a`. */
export function multiply(a: Matrix, b: Matrix): Matrix {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

/** `a·d − b·c`; zero when the matrix flattens space. */
export function determinant(m: Matrix): number {
  return m[0] * m[3] - m[1] * m[2];
}

/** The inverse, or `null` when `m` is singular (or the result is not finite). */
export function invert(m: Matrix): Matrix | null {
  const det = determinant(m);
  if (det === 0 || !Number.isFinite(det)) {
    return null;
  }
  const inv: Matrix = [
    m[3] / det,
    -m[1] / det,
    -m[2] / det,
    m[0] / det,
    (m[2] * m[5] - m[3] * m[4]) / det,
    (m[1] * m[4] - m[0] * m[5]) / det,
  ];
  return inv.every(Number.isFinite) ? inv : null;
}

/** A pure translation. */
export function translate(tx: number, ty: number): Matrix {
  return [1, 0, 0, 1, tx, ty];
}

/** A scale about the origin; `sy` defaults to `sx`. */
export function scale(sx: number, sy: number = sx): Matrix {
  return [sx, 0, 0, sy, 0, 0];
}

/** A rotation about the origin, clockwise on screen for positive radians (y points down). */
export function rotate(radians: number): Matrix {
  const cos = Math.cos(radians);
  const sin = Math.sin(radians);
  return [cos, sin, -sin, cos, 0, 0];
}

/** Maps a point through `m`: `x' = a·x + c·y + e`, `y' = b·x + d·y + f`. */
export function applyToPoint(m: Matrix, p: Point): Point {
  return { x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] };
}

/** The axis-aligned box of the four transformed corners. */
export function transformRect(m: Matrix, r: Rect): Rect {
  const corners = [
    applyToPoint(m, { x: r.x, y: r.y }),
    applyToPoint(m, { x: r.x + r.width, y: r.y }),
    applyToPoint(m, { x: r.x + r.width, y: r.y + r.height }),
    applyToPoint(m, { x: r.x, y: r.y + r.height }),
  ];
  const xs = corners.map((c) => c.x);
  const ys = corners.map((c) => c.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** The smallest rect holding both; a `null` side is nothing, and two nulls give `null`. */
export function unionRect(a: Rect | null, b: Rect | null): Rect | null {
  if (a === null) {
    return b;
  }
  if (b === null) {
    return a;
  }
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(a.x + a.width, b.x + b.width) - x,
    height: Math.max(a.y + a.height, b.y + b.height) - y,
  };
}

/** `sqrt(|det(m)|)`: the uniform scale a matrix applies (exact for similarity transforms). */
export function matrixScale(m: Matrix): number {
  return Math.sqrt(Math.abs(determinant(m)));
}
