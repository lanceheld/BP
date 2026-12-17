// Pure helpers of the in-app menu: where a panel goes, the pointer's safe triangle, typeahead (docs/ui/app-menu.md).
// No React, no DOM, so they are unit tested with numbers.

export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}
export interface Point {
  readonly x: number;
  readonly y: number;
}
export interface Size {
  readonly width: number;
  readonly height: number;
}
export interface Placement {
  readonly left: number;
  readonly top: number;
  /** Taller content scrolls. */
  readonly maxHeight: number;
}

/** The gap kept to the window edge, and `--bp-space-3`. */
export const EDGE = 8;
/** A submenu overlaps its parent by this much (`--bp-space-1`). */
export const OVERLAP = 2;
/** The parent's padding: the submenu's first row is level with the parent row. */
export const PANEL_PADDING = 4;
/** Where a submenu goes when neither side has room (`--bp-space-5`). */
export const NARROW_INSET = 16;

const clamp = (value: number, low: number, high: number): number => Math.max(low, Math.min(value, high));

/** Directly under the button, left edges level; shifted left only when it would pass the window. */
export function placeRoot(button: Box, size: Size, viewport: Size): Placement {
  const top = button.bottom;
  return {
    left: clamp(button.left, EDGE, Math.max(EDGE, viewport.width - EDGE - size.width)),
    top,
    maxHeight: Math.max(0, viewport.height - top - EDGE),
  };
}

/**
 * A context menu at a point (docs/ui/context-menus.md section 5): its top-left corner there; its right edge there when
 * it would pass the right edge, its bottom edge there when it would pass the bottom; then kept `EDGE` inside the
 * window. Taller than the window, it starts at `EDGE` and scrolls.
 */
export function placeAtPoint(point: Point, size: Size, viewport: Size): Placement {
  const left = point.x + size.width > viewport.width ? point.x - size.width : point.x;
  const top = point.y + size.height > viewport.height ? point.y - size.height : point.y;
  const placed = {
    left: clamp(left, EDGE, Math.max(EDGE, viewport.width - EDGE - size.width)),
    top: clamp(top, EDGE, Math.max(EDGE, viewport.height - EDGE - size.height)),
  };
  return { ...placed, maxHeight: Math.max(0, viewport.height - placed.top - EDGE) };
}

/** Right of the parent, else left of it, else inset into it (a narrow window); then kept inside the window. */
export function placeSubmenu(parent: Box, rowTop: number, size: Size, viewport: Size): Placement {
  let left = parent.right - OVERLAP;
  if (left + size.width > viewport.width) {
    left = parent.left + OVERLAP - size.width;
    if (left < 0) {
      left = parent.left + NARROW_INSET;
    }
  }
  left = clamp(left, EDGE, Math.max(EDGE, viewport.width - EDGE - size.width));
  const top = clamp(rowTop - PANEL_PADDING, EDGE, Math.max(EDGE, viewport.height - EDGE - size.height));
  return { left, top, maxHeight: Math.max(0, viewport.height - top - EDGE) };
}

const side = (p: Point, a: Point, b: Point): number => (p.x - b.x) * (a.y - b.y) - (a.x - b.x) * (p.y - b.y);

/** Whether `point` is inside the triangle `apex`, `a`, `b` (the cone from the pointer to a submenu's near edge). */
export function inCone(point: Point, apex: Point, a: Point, b: Point): boolean {
  const d1 = side(point, apex, a);
  const d2 = side(point, a, b);
  const d3 = side(point, b, apex);
  const negative = d1 < 0 || d2 < 0 || d3 < 0;
  const positive = d1 > 0 || d2 > 0 || d3 > 0;
  return !(negative && positive);
}

/** Typeahead characters typed within this time extend the prefix. */
export const TYPEAHEAD_MS = 500;

/**
 * The index of the next label that starts with `prefix` (case-insensitive), wrapping. A new prefix starts after the
 * focused row; an extended one may stay on it. -1 for none.
 */
export function typeaheadMatch(labels: readonly string[], from: number, prefix: string, extended: boolean): number {
  const lower = prefix.toLowerCase();
  const count = labels.length;
  const first = extended ? Math.max(from, 0) : from + 1;
  for (let step = 0; step < count; step++) {
    const index = (first + step) % count;
    if ((labels[index] as string).toLowerCase().startsWith(lower)) {
      return index;
    }
  }
  return -1;
}
