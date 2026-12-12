import type { Contour, Outline } from './outline-types';

/** One command of absolute path data (the subset the model allows: M L C Q Z; no arcs). */
export type PathCommand =
  | { readonly type: 'M'; readonly x: number; readonly y: number }
  | { readonly type: 'L'; readonly x: number; readonly y: number }
  | {
      readonly type: 'C';
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
      readonly x: number;
      readonly y: number;
    }
  | { readonly type: 'Q'; readonly x1: number; readonly y1: number; readonly x: number; readonly y: number }
  | { readonly type: 'Z' };

const ARG_COUNT: Readonly<Record<string, number>> = { M: 2, L: 2, C: 6, Q: 4, Z: 0 };
const TOKEN = /([A-Za-z])|(-?\d+(?:\.\d+)?(?:e[+-]?\d+)?)/g;

/**
 * Parses absolute `M L C Q Z` path data. Extra coordinate pairs repeat the command (`M` repeats as `L`).
 * Parsing stops at the first unknown command (such as an arc) or incomplete argument list and returns what
 * it has, so malformed data never throws.
 */
export function parsePathData(d: string): PathCommand[] {
  const tokens = [...d.matchAll(TOKEN)].map((m) => (m[1] !== undefined ? m[1] : Number(m[2])));
  const out: PathCommand[] = [];
  let i = 0;
  while (i < tokens.length) {
    let cmd = tokens[i];
    if (typeof cmd !== 'string' || ARG_COUNT[cmd] === undefined) {
      break;
    }
    i += 1;
    const count = ARG_COUNT[cmd] ?? 0;
    if (cmd === 'Z') {
      out.push({ type: 'Z' });
      continue;
    }
    let first = true;
    while (first || typeof tokens[i] === 'number') {
      first = false;
      const args = tokens.slice(i, i + count);
      if (args.length < count || args.some((a) => typeof a !== 'number')) {
        return out;
      }
      i += count;
      const n = args as number[];
      pushCommand(out, cmd, n);
      if (cmd === 'M') {
        cmd = 'L';
      }
    }
  }
  return out;
}

function pushCommand(out: PathCommand[], cmd: string, n: number[]): void {
  const [a = 0, b = 0, c = 0, d = 0, e = 0, f = 0] = n;
  if (cmd === 'M' || cmd === 'L') {
    out.push({ type: cmd, x: a, y: b });
  } else if (cmd === 'C') {
    out.push({ type: 'C', x1: a, y1: b, x2: c, y2: d, x: e, y: f });
  } else {
    out.push({ type: 'Q', x1: a, y1: b, x: c, y: d });
  }
}

const MAX_CURVE_STEPS = 500;

function steps(secondDiff: number, factor: number, tolerance: number): number {
  const n = Math.ceil(Math.sqrt((factor * secondDiff) / tolerance));
  return Math.min(MAX_CURVE_STEPS, Math.max(1, Number.isFinite(n) ? n : 1));
}

/**
 * Flattens path data to polylines within `tolerance` (chord error, local units). Every `M` starts a contour;
 * `Z` closes it. A drawing command after `Z` starts a new contour at the previous start point. Contours with
 * fewer than two points are dropped.
 */
export function flattenPath(cmds: readonly PathCommand[], tolerance: number): Outline {
  const tol = tolerance > 0 ? tolerance : 1e-6;
  const contours: Contour[] = [];
  let cur: number[] | null = null;
  let started = false;
  let cx = 0;
  let cy = 0;
  const flush = (closed: boolean): void => {
    if (cur !== null && cur.length >= 4) {
      contours.push({ points: Float64Array.from(cur), closed });
    }
    cur = null;
  };
  const ensure = (): number[] => {
    cur ??= [cx, cy];
    return cur;
  };
  for (const cmd of cmds) {
    if (cmd.type === 'M') {
      flush(false);
      cur = [cmd.x, cmd.y];
      cx = cmd.x;
      cy = cmd.y;
      started = true;
    } else if (!started) {
      continue;
    } else if (cmd.type === 'Z') {
      if (cur !== null) {
        const start = cur as number[];
        flush(true);
        cx = start[0] ?? cx;
        cy = start[1] ?? cy;
      }
    } else if (cmd.type === 'L') {
      ensure().push(cmd.x, cmd.y);
      cx = cmd.x;
      cy = cmd.y;
    } else if (cmd.type === 'Q') {
      const pts = ensure();
      const n = steps(Math.hypot(cx - 2 * cmd.x1 + cmd.x, cy - 2 * cmd.y1 + cmd.y), 0.25, tol);
      for (let k = 1; k <= n; k += 1) {
        const t = k / n;
        const u = 1 - t;
        pts.push(u * u * cx + 2 * u * t * cmd.x1 + t * t * cmd.x, u * u * cy + 2 * u * t * cmd.y1 + t * t * cmd.y);
      }
      cx = cmd.x;
      cy = cmd.y;
    } else {
      const pts = ensure();
      const dd = Math.max(
        Math.hypot(cx - 2 * cmd.x1 + cmd.x2, cy - 2 * cmd.y1 + cmd.y2),
        Math.hypot(cmd.x1 - 2 * cmd.x2 + cmd.x, cmd.y1 - 2 * cmd.y2 + cmd.y),
      );
      const n = steps(dd, 0.75, tol);
      for (let k = 1; k <= n; k += 1) {
        const t = k / n;
        const u = 1 - t;
        pts.push(
          u * u * u * cx + 3 * u * u * t * cmd.x1 + 3 * u * t * t * cmd.x2 + t * t * t * cmd.x,
          u * u * u * cy + 3 * u * u * t * cmd.y1 + 3 * u * t * t * cmd.y2 + t * t * t * cmd.y,
        );
      }
      cx = cmd.x;
      cy = cmd.y;
    }
  }
  flush(false);
  return { contours };
}
