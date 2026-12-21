import type { Matrix } from '@bp/model';
import { multiply, scale, type Rect } from './matrix';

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

/** A canvas size in CSS pixels. */
export interface ViewSize {
  readonly width: number;
  readonly height: number;
}

/**
 * The zoom levels that Zoom In and Zoom Out step through, lowest first (#14). It runs from {@link MIN_ZOOM} to
 * {@link MAX_ZOOM}, halving and doubling around 100% with the usual in-between steps. Unverified against XD: Lance's
 * side-by-side check confirms it (docs/ui/canvas-navigation.md).
 */
export const ZOOM_STEPS: readonly number[] = Object.freeze([
  0.025,
  0.03125,
  1 / 24,
  0.0625,
  1 / 12,
  0.125,
  1 / 6,
  0.25,
  1 / 3,
  0.5,
  2 / 3,
  1,
  1.5,
  2,
  3,
  4,
  6,
  8,
  12,
  16,
  24,
  32,
  48,
  64,
]);

/** How far apart two zooms may be and still count as the same step (a zoom read back from a fit, say). */
const STEP_TOLERANCE = 1e-6;

/**
 * The next zoom in {@link ZOOM_STEPS} above (`direction` 1) or below (-1) `zoom`. A zoom between two steps goes to the
 * nearer one in that direction; at the end of the ladder it stays at the end. NaN counts as 100%.
 */
export function nextZoomStep(zoom: number, direction: 1 | -1): number {
  const z = clampZoom(zoom);
  if (direction === 1) {
    return ZOOM_STEPS.find((step) => step > z * (1 + STEP_TOLERANCE)) ?? MAX_ZOOM;
  }
  return [...ZOOM_STEPS].reverse().find((step) => step < z * (1 - STEP_TOLERANCE)) ?? MIN_ZOOM;
}

/** The middle of a canvas of `size` CSS pixels, where keyboard and menu zooms are anchored. */
export function viewCenter(size: ViewSize): Point {
  return { x: size.width / 2, y: size.height / 2 };
}

/** The space Zoom to Fit and Zoom to Selection leave around what they fit, in CSS pixels (unverified against XD). */
export const FIT_PADDING_PX = 40;

/**
 * The viewport that shows `rect` (document coordinates) as large as it fits in a canvas of `size`, with `padding` CSS
 * pixels on every side, and centered. The zoom is clamped. A rect with no width or no height fits by its other side;
 * a single point keeps 100%. When the padding leaves no room, it is dropped.
 */
export function fitRect(rect: Rect, size: ViewSize, padding: number = FIT_PADDING_PX): Viewport {
  const pad = size.width > 2 * padding && size.height > 2 * padding ? padding : 0;
  const availW = Math.max(1, size.width - 2 * pad);
  const availH = Math.max(1, size.height - 2 * pad);
  const fits = [rect.width > 0 ? availW / rect.width : Infinity, rect.height > 0 ? availH / rect.height : Infinity];
  const best = Math.min(...fits);
  const zoom = clampZoom(Number.isFinite(best) ? best : 1);
  const center = viewCenter(size);
  return {
    zoom,
    panX: center.x - (rect.x + rect.width / 2) * zoom,
    panY: center.y - (rect.y + rect.height / 2) * zoom,
  };
}

/** CSS pixels per line for a wheel event in line mode (`deltaMode` 1), as Firefox sends for a mouse wheel. */
export const WHEEL_LINE_PX = 16;

/** How strongly a zoom wheel step scales: the zoom changes by `exp(-delta × rate)` (judgment, unverified against XD). */
export const WHEEL_ZOOM_RATE = 0.01;

/** The largest wheel delta one event may zoom by, so a mouse notch (about 100 px) zooms by about 28%, not 2.7×. */
export const WHEEL_ZOOM_MAX_DELTA = 25;

/** A wheel event's deltas in CSS pixels: `deltaMode` 0 is pixels, 1 lines, 2 pages (`pageHeight` CSS px each). */
export function wheelDeltaPx(
  event: { readonly deltaX: number; readonly deltaY: number; readonly deltaMode: number },
  pageHeight: number,
): Point {
  const unit = event.deltaMode === 1 ? WHEEL_LINE_PX : event.deltaMode === 2 ? pageHeight : 1;
  const x = event.deltaX * unit;
  const y = event.deltaY * unit;
  return { x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? y : 0 };
}

/**
 * The viewport after a pan by wheel (two-finger scroll or a mouse wheel): the content moves opposite to the deltas, as a
 * page scrolls. With Shift and no horizontal delta, the vertical delta pans sideways (a mouse wheel on Windows and Linux).
 */
export function wheelPan(viewport: Viewport, delta: Point, shift: boolean): Viewport {
  const sideways = shift && delta.x === 0;
  return panBy(viewport, sideways ? -delta.y : -delta.x, sideways ? 0 : -delta.y);
}

/**
 * The viewport after a zoom by wheel (a pinch, which browsers send as a wheel with Ctrl, or Cmd/Ctrl+scroll), anchored at
 * `screen`: scrolling down or pinching in zooms out. The delta is clamped to {@link WHEEL_ZOOM_MAX_DELTA} and the zoom to
 * the range.
 */
export function wheelZoom(viewport: Viewport, screen: Point, deltaY: number): Viewport {
  const d = Math.max(-WHEEL_ZOOM_MAX_DELTA, Math.min(WHEEL_ZOOM_MAX_DELTA, Number.isFinite(deltaY) ? deltaY : 0));
  return zoomAt(viewport, screen, viewport.zoom * Math.exp(-d * WHEEL_ZOOM_RATE));
}
