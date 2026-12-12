import type { Matrix } from '@bp/model';
import { multiply, scale } from './matrix';

/** Pan and zoom of the canvas view. Pan is in CSS pixels. */
export interface Viewport {
  readonly zoom: number;
  readonly panX: number;
  readonly panY: number;
}

/** A point as `{ x, y }`; in document or CSS pixel space depending on the function. */
export interface Point {
  readonly x: number;
  readonly y: number;
}

/** The lowest zoom: 2.5%. */
export const MIN_ZOOM = 0.025;
/** The highest zoom: 6400%. */
export const MAX_ZOOM = 64;

/** 100% zoom with no pan. */
export const DEFAULT_VIEWPORT: Viewport = { zoom: 1, panX: 0, panY: 0 };

/** Clamps to [MIN_ZOOM, MAX_ZOOM]; NaN becomes 1. */
export function clampZoom(zoom: number): number {
  if (Number.isNaN(zoom)) {
    return 1;
  }
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/** Maps a point in document coordinates to screen coordinates (CSS pixels). */
export function documentToScreen(viewport: Viewport, point: Point): Point {
  return {
    x: point.x * viewport.zoom + viewport.panX,
    y: point.y * viewport.zoom + viewport.panY,
  };
}

/** The inverse of {@link documentToScreen}. */
export function screenToDocument(viewport: Viewport, point: Point): Point {
  return {
    x: (point.x - viewport.panX) / viewport.zoom,
    y: (point.y - viewport.panY) / viewport.zoom,
  };
}

/** Document space to CSS pixels: `translate(pan) · scale(zoom)`. */
export function viewMatrix(viewport: Viewport): Matrix {
  return [viewport.zoom, 0, 0, viewport.zoom, viewport.panX, viewport.panY];
}

/** Document space to device pixels: `scale(dpr) · viewMatrix`. */
export function deviceMatrix(viewport: Viewport, dpr: number): Matrix {
  return multiply(scale(dpr), viewMatrix(viewport));
}

/** Sets the zoom (clamped) and keeps the document point under the screen point `screen` fixed. */
export function zoomAt(viewport: Viewport, screen: Point, zoom: number): Viewport {
  const d = screenToDocument(viewport, screen);
  const z = clampZoom(zoom);
  return { zoom: z, panX: screen.x - d.x * z, panY: screen.y - d.y * z };
}

/** Moves the view by `dx`, `dy` CSS pixels; the zoom is kept as given. */
export function panBy(viewport: Viewport, dx: number, dy: number): Viewport {
  return { ...viewport, panX: viewport.panX + dx, panY: viewport.panY + dy };
}
