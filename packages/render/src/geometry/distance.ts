import type { Outline } from './outline-types';

/** Counts calls, so tests can prove that cheap rejects skip the exact passes. */
export const distanceStats = { distanceCalls: 0, containmentCalls: 0 };

export type Cap = 'butt' | 'round' | 'square';

export interface Distances {
  /** To the nearest edge of a closed contour (including its closing edge). */
  readonly closed: number;
  /** To the nearest edge of an open contour, honoring the cap at the two open ends. */
  readonly open: number;
  /** To the nearest edge of any contour with every contour closed, for fill tests. */
  readonly fill: number;
}

/**
 * Distances from (px, py) to an outline, in its local units. `cap` and `tol` only shape `open`:
 * `butt` ignores points more than `tol` beyond an end, `square` measures the overshoot along the
 * line and across it separately (Chebyshev), `round` is plain Euclidean.
 */
export function outlineDistances(outline: Outline, px: number, py: number, cap: Cap, tol: number): Distances {
  distanceStats.distanceCalls += 1;
  let closed = Infinity;
  let open = Infinity;
  let fill = Infinity;
  for (const contour of outline.contours) {
    const p = contour.points;
    const n = p.length / 2;
    if (n < 2) {
      continue;
    }
    const segs = contour.closed ? n : n - 1;
    for (let i = 0; i < segs; i += 1) {
      const j = (i + 1) % n;
      const x0 = p[2 * i] as number;
      const y0 = p[2 * i + 1] as number;
      const dx = (p[2 * j] as number) - x0;
      const dy = (p[2 * j + 1] as number) - y0;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? ((px - x0) * dx + (py - y0) * dy) / len2 : 0;
      const tc = Math.min(1, Math.max(0, t));
      const d = Math.hypot(px - (x0 + tc * dx), py - (y0 + tc * dy));
      fill = Math.min(fill, d);
      if (contour.closed) {
        closed = Math.min(closed, d);
        continue;
      }
      let od = d;
      const beyondStart = i === 0 && t < 0;
      const beyondEnd = i === segs - 1 && t > 1;
      if ((beyondStart || beyondEnd) && cap !== 'round' && len2 > 0) {
        const len = Math.sqrt(len2);
        const overshoot = (beyondStart ? -t : t - 1) * len;
        const perp = Math.abs((px - x0) * dy - (py - y0) * dx) / len;
        od = cap === 'butt' ? (overshoot <= tol ? perp : Infinity) : Math.max(perp, overshoot);
      }
      open = Math.min(open, od);
    }
    if (!contour.closed && n >= 3) {
      // Implied closing edge, fill only.
      const x0 = p[2 * n - 2] as number;
      const y0 = p[2 * n - 1] as number;
      const dx = (p[0] as number) - x0;
      const dy = (p[1] as number) - y0;
      const len2 = dx * dx + dy * dy;
      const t = len2 > 0 ? Math.min(1, Math.max(0, ((px - x0) * dx + (py - y0) * dy) / len2)) : 0;
      fill = Math.min(fill, Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy)));
    }
  }
  return { closed, open, fill };
}

/** Point containment with every contour treated as closed. */
export function pointInOutline(outline: Outline, px: number, py: number, rule: 'nonzero' | 'evenodd'): boolean {
  distanceStats.containmentCalls += 1;
  let winding = 0;
  let crossings = 0;
  for (const contour of outline.contours) {
    const p = contour.points;
    const n = p.length / 2;
    if (n < 3) {
      continue;
    }
    let x0 = p[2 * n - 2] as number;
    let y0 = p[2 * n - 1] as number;
    for (let i = 0; i < n; i += 1) {
      const x1 = p[2 * i] as number;
      const y1 = p[2 * i + 1] as number;
      if (y0 <= py !== y1 <= py) {
        const cross = (x1 - x0) * (py - y0) - (px - x0) * (y1 - y0);
        if (y1 > y0 ? cross > 0 : cross < 0) {
          winding += y1 > y0 ? 1 : -1;
        }
        if (x0 + ((py - y0) / (y1 - y0)) * (x1 - x0) > px) {
          crossings += 1;
        }
      }
      x0 = x1;
      y0 = y1;
    }
  }
  return rule === 'evenodd' ? crossings % 2 === 1 : winding !== 0;
}
