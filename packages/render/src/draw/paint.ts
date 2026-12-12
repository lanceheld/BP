import type { Paint, Stroke } from '@bp/model';
import type { Rect } from '../matrix';
import type { ColorStop, PaintSpec, RGBA, ShaderSpec } from './backend';

/** Parses `#rrggbbaa` (lowercase, as the model stores it; uppercase is accepted too) to 0..1 channels. */
export function parseColor(hex: string): RGBA {
  const channel = (i: number): number => Number.parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255;
  return [channel(0), channel(1), channel(2), channel(3)];
}

function stops(list: readonly { offset: number; color: string }[]): ColorStop[] {
  return list.map((s) => ({ offset: s.offset, color: parseColor(s.color) }));
}

/**
 * The shader for a model paint, with 0..1 box coordinates scaled to `box` (the node's local box).
 * `null` for paints slice 2 doesn't draw (`angular`, `image`) and for gradients that can't render
 * (no stops, or a zero radius).
 */
export function shaderFor(paint: Paint, box: Rect): ShaderSpec | null {
  const px = (p: readonly [number, number]) => ({ x: box.x + p[0] * box.width, y: box.y + p[1] * box.height });
  switch (paint.type) {
    case 'solid':
      return { type: 'solid', color: parseColor(paint.color) };
    case 'linear': {
      const first = paint.stops[0];
      if (first === undefined) {
        return null;
      }
      if (paint.stops.length === 1) {
        return { type: 'solid', color: parseColor(first.color) };
      }
      return { type: 'linear', start: px(paint.start), end: px(paint.end), stops: stops(paint.stops) };
    }
    case 'radial': {
      const first = paint.stops[0];
      const rx = paint.radius[0] * box.width;
      const ry = paint.radius[1] * box.height;
      if (first === undefined || !(rx > 0) || !(ry > 0)) {
        return null;
      }
      if (paint.stops.length === 1) {
        return { type: 'solid', color: parseColor(first.color) };
      }
      return { type: 'radial', center: px(paint.center), radius: { x: rx, y: ry }, stops: stops(paint.stops) };
    }
    default:
      return null;
  }
}

/** A fill, or `null` when it is hidden, transparent or of a type that isn't drawn yet. */
export function fillSpec(paint: Paint, box: Rect, opacity: number): PaintSpec | null {
  if (!paint.visible || !(opacity > 0)) {
    return null;
  }
  const shader = shaderFor(paint, box);
  return shader === null ? null : { style: 'fill', shader, opacity };
}

/** A stroke at `width` (the caller doubles it for inside and outside strokes), or `null` when nothing is drawn. */
export function strokeSpec(stroke: Stroke, box: Rect, opacity: number, width: number): PaintSpec | null {
  if (!stroke.visible || !(width > 0) || !stroke.paint.visible || !(opacity > 0)) {
    return null;
  }
  const shader = shaderFor(stroke.paint, box);
  if (shader === null) {
    return null;
  }
  const dash = stroke.dash.some((d) => d > 0)
    ? stroke.dash.length % 2 === 1
      ? [...stroke.dash, ...stroke.dash]
      : stroke.dash
    : [];
  return {
    style: 'stroke',
    shader,
    opacity,
    stroke: {
      width,
      cap: stroke.cap,
      join: stroke.join,
      miterLimit: stroke.miterLimit,
      dash,
      dashOffset: stroke.dashOffset,
    },
  };
}
