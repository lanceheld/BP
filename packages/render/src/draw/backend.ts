import type { Matrix } from '@bp/model';
import type { PathCommand } from '../geometry/path-data';
import type { Rect } from '../matrix';
import type { Point, Viewport } from '../viewport';

/** A color as `[r, g, b, a]`, each 0..1 (not premultiplied). */
export type RGBA = readonly [number, number, number, number];

/** Geometry in a node's local space. */
export type ShapeSpec =
  | {
      readonly kind: 'rect';
      readonly width: number;
      readonly height: number;
      /** top-left, top-right, bottom-right, bottom-left; the backend clamps overlapping radii. */
      readonly radii: readonly [number, number, number, number];
    }
  | { readonly kind: 'oval'; readonly width: number; readonly height: number }
  | {
      readonly kind: 'path';
      /** Identity of the geometry (the node's cached shape), so the backend can cache the built path. */
      readonly key: object;
      readonly commands: readonly PathCommand[];
      readonly fillRule: 'nonzero' | 'evenodd';
    };

export interface ColorStop {
  readonly offset: number;
  readonly color: RGBA;
}

/** Where a paint gets its color. Coordinates are local pixels of the shape being drawn. */
export type ShaderSpec =
  | { readonly type: 'solid'; readonly color: RGBA }
  | { readonly type: 'linear'; readonly start: Point; readonly end: Point; readonly stops: readonly ColorStop[] }
  | {
      readonly type: 'radial';
      readonly center: Point;
      /** Horizontal and vertical radius: the gradient is elliptical. */
      readonly radius: Point;
      readonly stops: readonly ColorStop[];
    };

export interface StrokeSpec {
  readonly width: number;
  readonly cap: 'butt' | 'round' | 'square';
  readonly join: 'miter' | 'round' | 'bevel';
  readonly miterLimit: number;
  /** Even length (an odd list is repeated by the caller); empty for solid. */
  readonly dash: readonly number[];
  readonly dashOffset: number;
}

export interface PaintSpec {
  readonly style: 'fill' | 'stroke';
  readonly shader: ShaderSpec;
  /** 0..1, multiplied into the shader's alpha. */
  readonly opacity: number;
  readonly stroke?: StrokeSpec;
}

/** The only surface the scene walk draws on; it carries no CanvasKit types, so tests can record it. */
export interface DrawBackend {
  save(): void;
  restore(): void;
  /** Post-multiplies the current matrix, like `canvas.concat`. */
  concat(m: Matrix): void;
  clear(color: RGBA): void;
  clipRect(r: Rect): void;
  clipShape(s: ShapeSpec, op: 'intersect' | 'difference'): void;
  /** Starts a layer composited with `opacity` on the matching `restore`. `bounds` is a hint in local space. */
  saveLayer(opacity: number, bounds: Rect | null): void;
  drawShape(s: ShapeSpec, p: PaintSpec): void;
}

/** What a frame needs to know about the view. */
export interface FrameInfo {
  readonly viewport: Viewport;
  readonly dpr: number;
  readonly cssWidth: number;
  readonly cssHeight: number;
}
