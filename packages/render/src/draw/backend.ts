import type { BlendMode, Matrix } from '@bp/model';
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
  /** Absent means `normal`. */
  readonly blend?: BlendMode;
}

/** One shadow, in the layer's space (the parent's, see ADR 0006 §1). */
export interface ShadowSpec {
  readonly dx: number;
  readonly dy: number;
  readonly sigma: number;
  readonly color: RGBA;
}

/** Image filters on a layer's content, applied in this fixed order. */
export interface FilterSpec {
  /** On top of the content, clipped to its alpha, in order. */
  readonly innerShadows: readonly ShadowSpec[];
  /** Object blur after the inner shadows; 0 means none (several blurs combine as sqrt(sum of squares)). */
  readonly blurSigma: number;
  /** From the result above, beneath it, index 0 lowest. */
  readonly dropShadows: readonly ShadowSpec[];
}

/** A group of draws composited together: opacity, blend mode and filters apply to the result. */
export interface LayerSpec {
  /** 1 means opaque. */
  readonly opacity: number;
  /** `normal` means source-over. */
  readonly blend: BlendMode;
  readonly filter: FilterSpec | null;
  /** In the current (parent) space, already grown by the effect outset; `null` means unbounded. */
  readonly bounds: Rect | null;
}

/** One line of chrome text in the backend's chrome font (ADR 0007 §5). */
export interface TextSpec {
  readonly text: string;
  /** Left edge of the text, current space. */
  readonly x: number;
  /** Alphabetic baseline, current space. */
  readonly baseline: number;
  readonly color: RGBA;
}

/** A centered stroke for the overlay primitives, in the current space (CSS px in the overlay pass). */
export interface OverlayStroke {
  readonly color: RGBA;
  readonly width: number;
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
  /** Starts a layer; the matching `restore` composites it with its opacity, blend mode and filters. */
  saveLayer(layer: LayerSpec): void;
  /**
   * Draws the blurred, brightened backdrop inside `clip` (current space) at `opacity`.
   * `brightness` is -100..100 percent. The clip and the blur are undone before it returns.
   */
  backdropBlur(clip: ShapeSpec, box: Rect, sigma: number, brightness: number, opacity: number): void;
  drawShape(s: ShapeSpec, p: PaintSpec): void;
  /** Draws chrome text with the backend's chrome font; does nothing while no chrome font is set. */
  drawText(t: TextSpec): void;
  /**
   * Overlay chrome (ADR 0008 §4): fills `r`, then strokes it centered on its edge. Anti-aliased, no shaders, no path
   * cache: the geometry changes every frame, so a backend should reuse its paints.
   */
  drawOverlayRect(r: Rect, fill: RGBA | null, stroke: OverlayStroke | null): void;
  /** Overlay chrome: a polyline or polygon from x,y pairs, filled (when closed) and/or stroked, centered. */
  drawOverlayPolygon(points: ArrayLike<number>, closed: boolean, fill: RGBA | null, stroke: OverlayStroke | null): void;
  /**
   * Overlay chrome (ADR 0009 §4): fills many rects in one color, given as flat x, y, width, height quadruples. One call
   * per grid instead of hundreds; no CanvasKit objects are made.
   */
  drawOverlayRects(xywh: ArrayLike<number>, fill: RGBA): void;
}

/** What a frame needs to know about the view. */
export interface FrameInfo {
  readonly viewport: Viewport;
  readonly dpr: number;
  readonly cssWidth: number;
  readonly cssHeight: number;
}
