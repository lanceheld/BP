import type { Page } from '@playwright/test';
import { hooks, type Point, type Viewport } from './hooks';

/** A document point in CSS px on the canvas element (its top-left is 0, 0): `p * zoom + pan`. */
export function docToCanvas(viewport: Viewport, p: Point): Point {
  return { x: p.x * viewport.zoom + viewport.panX, y: p.y * viewport.zoom + viewport.panY };
}

/** The inverse of {@link docToCanvas}. */
export function canvasToDoc(viewport: Viewport, p: Point): Point {
  return { x: (p.x - viewport.panX) / viewport.zoom, y: (p.y - viewport.panY) / viewport.zoom };
}

/** The canvas element's top-left in page CSS px (what `page.mouse` uses). */
export async function canvasOrigin(page: Page): Promise<Point> {
  const box = await page.getByTestId('canvas').boundingBox();
  if (box === null) {
    throw new Error('the canvas is not visible');
  }
  return { x: box.x, y: box.y };
}

/** A document point in page CSS px, from the live viewport (`viewport()` hook) and the canvas element's position. */
export async function docToPage(page: Page, p: Point): Promise<Point> {
  const [viewport, origin] = await Promise.all([hooks(page, (h) => h.viewport()), canvasOrigin(page)]);
  const c = docToCanvas(viewport, p);
  return { x: origin.x + c.x, y: origin.y + c.y };
}

export type Modifier = 'Shift' | 'Alt' | 'Control' | 'Meta';

export interface DragOptions {
  /** Held from before the press until after the release. */
  modifiers?: Modifier[];
  /** Intermediate mouse moves between the press and the release (default 8). */
  steps?: number;
}

/** Drags with the real mouse between two document points: press at `from`, move in `steps`, release at `to`. */
export async function drag(page: Page, from: Point, to: Point, { modifiers = [], steps = 8 }: DragOptions = {}) {
  const start = await docToPage(page, from);
  const end = await docToPage(page, to);
  for (const key of modifiers) {
    await page.keyboard.down(key);
  }
  try {
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(end.x, end.y, { steps });
    await page.mouse.up();
  } finally {
    for (const key of [...modifiers].reverse()) {
      await page.keyboard.up(key);
    }
  }
}
