import type { Matrix } from '@bp/model';
import type { Rect } from '../matrix';
import type { DrawBackend, LayerSpec, OverlayStroke, PaintSpec, RGBA, ShapeSpec, TextSpec } from './backend';

/** One recorded call, as a plain object so tests can match it with `toEqual`/`toMatchObject`. */
export type Call =
  | { readonly op: 'save' }
  | { readonly op: 'restore' }
  | { readonly op: 'concat'; readonly m: Matrix }
  | { readonly op: 'clear'; readonly color: RGBA }
  | { readonly op: 'clipRect'; readonly r: Rect }
  | { readonly op: 'clipShape'; readonly shape: ShapeSpec; readonly clip: 'intersect' | 'difference' }
  | { readonly op: 'saveLayer'; readonly layer: LayerSpec }
  | {
      readonly op: 'backdropBlur';
      readonly clip: ShapeSpec;
      readonly box: Rect;
      readonly sigma: number;
      readonly brightness: number;
      readonly opacity: number;
    }
  | { readonly op: 'drawShape'; readonly shape: ShapeSpec; readonly paint: PaintSpec }
  | ({ readonly op: 'drawText' } & TextSpec)
  | {
      readonly op: 'drawOverlayRect';
      readonly r: Rect;
      readonly fill: RGBA | null;
      readonly stroke: OverlayStroke | null;
    }
  | {
      readonly op: 'drawOverlayPolygon';
      readonly points: number[];
      readonly closed: boolean;
      readonly fill: RGBA | null;
      readonly stroke: OverlayStroke | null;
    }
  | { readonly op: 'drawOverlayRects'; readonly rects: number[]; readonly fill: RGBA };

/** A {@link DrawBackend} that only records what it is asked to draw. Used by tests, never shipped. */
export class RecordingBackend implements DrawBackend {
  readonly calls: Call[] = [];

  save(): void {
    this.calls.push({ op: 'save' });
  }
  restore(): void {
    this.calls.push({ op: 'restore' });
  }
  concat(m: Matrix): void {
    this.calls.push({ op: 'concat', m });
  }
  clear(color: RGBA): void {
    this.calls.push({ op: 'clear', color });
  }
  clipRect(r: Rect): void {
    this.calls.push({ op: 'clipRect', r });
  }
  clipShape(shape: ShapeSpec, clip: 'intersect' | 'difference'): void {
    this.calls.push({ op: 'clipShape', shape, clip });
  }
  saveLayer(layer: LayerSpec): void {
    this.calls.push({ op: 'saveLayer', layer });
  }
  backdropBlur(clip: ShapeSpec, box: Rect, sigma: number, brightness: number, opacity: number): void {
    this.calls.push({ op: 'backdropBlur', clip, box, sigma, brightness, opacity });
  }
  drawShape(shape: ShapeSpec, paint: PaintSpec): void {
    this.calls.push({ op: 'drawShape', shape, paint });
  }
  drawText(t: TextSpec): void {
    this.calls.push({ op: 'drawText', text: t.text, x: t.x, baseline: t.baseline, color: t.color });
  }
  drawOverlayRect(r: Rect, fill: RGBA | null, stroke: OverlayStroke | null): void {
    this.calls.push({ op: 'drawOverlayRect', r, fill, stroke });
  }
  drawOverlayPolygon(
    points: ArrayLike<number>,
    closed: boolean,
    fill: RGBA | null,
    stroke: OverlayStroke | null,
  ): void {
    this.calls.push({ op: 'drawOverlayPolygon', points: Array.from(points), closed, fill, stroke });
  }
  drawOverlayRects(xywh: ArrayLike<number>, fill: RGBA): void {
    this.calls.push({ op: 'drawOverlayRects', rects: Array.from(xywh), fill });
  }

  /** Every `drawShape` call, in order. */
  get draws(): Extract<Call, { op: 'drawShape' }>[] {
    return this.calls.filter((c): c is Extract<Call, { op: 'drawShape' }> => c.op === 'drawShape');
  }

  /** Every `drawText` call, in order. */
  get texts(): Extract<Call, { op: 'drawText' }>[] {
    return this.calls.filter((c): c is Extract<Call, { op: 'drawText' }> => c.op === 'drawText');
  }

  /** Calls are balanced when every `save`/`saveLayer` has a `restore`. */
  get balanced(): boolean {
    let depth = 0;
    for (const c of this.calls) {
      if (c.op === 'save' || c.op === 'saveLayer') {
        depth += 1;
      } else if (c.op === 'restore') {
        depth -= 1;
        if (depth < 0) {
          return false;
        }
      }
    }
    return depth === 0;
  }
}
