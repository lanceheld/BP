import type { BlendMode, Matrix } from '@bp/model';
import type { Canvas, CanvasKit, ImageFilter, Paint, PaintStyle, Path, PathBuilder, TextBlob } from 'canvaskit-wasm';
import type {
  DrawBackend,
  FilterSpec,
  LayerSpec,
  OverlayStroke,
  PaintSpec,
  RGBA,
  ShaderSpec,
  ShadowSpec,
  ShapeSpec,
  TextSpec,
} from '../draw/backend';
import type { PathCommand } from '../geometry/path-data';
import type { Rect } from '../matrix';
import type { ChromeFont } from './chrome-font';

interface Deletable {
  delete(): void;
}

/** The CanvasKit name of each model blend mode (ADR 0006 §3). */
const BLEND_NAMES = {
  normal: 'SrcOver',
  darken: 'Darken',
  multiply: 'Multiply',
  colorBurn: 'ColorBurn',
  lighten: 'Lighten',
  screen: 'Screen',
  colorDodge: 'ColorDodge',
  overlay: 'Overlay',
  softLight: 'SoftLight',
  hardLight: 'HardLight',
  difference: 'Difference',
  exclusion: 'Exclusion',
  hue: 'Hue',
  saturation: 'Saturation',
  color: 'Color',
  luminosity: 'Luminosity',
} as const satisfies Record<BlendMode, string>;

interface CachedPath {
  readonly path: Path;
  used: boolean;
}

interface CachedBlob {
  readonly blob: TextBlob;
  used: boolean;
}

/** Cached paths beyond this many are dropped after a frame when the frame didn't use them. */
const PATH_CACHE_SOFT_LIMIT = 512;
/** The same rule for text blobs, keyed by the final (already truncated) string (ADR 0007 §3). */
const BLOB_CACHE_SOFT_LIMIT = 256;

/** Drops the entries a frame didn't use once the cache is over `limit`, then clears the marks for the next frame. */
function sweep<K, V extends { used: boolean }>(cache: Map<K, V>, limit: number, drop: (v: V) => void): void {
  if (cache.size > limit) {
    for (const [key, entry] of cache) {
      if (!entry.used) {
        drop(entry);
        cache.delete(key);
      }
    }
  }
  for (const entry of cache.values()) {
    entry.used = false;
  }
}

/** A {@link DrawBackend} over a CanvasKit `Canvas`. Make one per surface; call `begin`/`end` around each frame. */
export class CanvasKitBackend implements DrawBackend {
  private canvas: Canvas | null = null;
  private frameObjects: Deletable[] = [];
  /** How many canvas saves each open `save`/`saveLayer` made, innermost last. */
  private depths: number[] = [];
  private readonly paths = new Map<object, CachedPath>();
  private readonly blobs = new Map<string, CachedBlob>();
  private chromeFont: ChromeFont | null = null;
  /** Reused by every overlay primitive, so a frame of chrome allocates no CanvasKit objects (ADR 0008 §4). */
  private overlayFill: Paint | null = null;
  private overlayStroke: Paint | null = null;
  private overlayBuilder: PathBuilder | null = null;

  constructor(private readonly ck: CanvasKit) {}

  /** Starts a frame on `canvas`. */
  begin(canvas: Canvas): void {
    this.canvas = canvas;
    this.depths = [];
  }

  /** Deletes what the frame made (paints, shaders, effects) and drops unused cached paths. Call after `flush()`. */
  end(): void {
    this.canvas = null;
    for (const object of this.frameObjects) {
      object.delete();
    }
    this.frameObjects = [];
    sweep(this.paths, PATH_CACHE_SOFT_LIMIT, (e) => e.path.delete());
    sweep(this.blobs, BLOB_CACHE_SOFT_LIMIT, (e) => e.blob.delete());
  }

  /** CanvasKit objects still alive: this frame's, the path and text blob caches and the reused overlay objects. */
  get liveObjects(): number {
    const overlay = [this.overlayFill, this.overlayStroke, this.overlayBuilder].filter((o) => o !== null).length;
    return this.frameObjects.length + this.paths.size + this.blobs.size + overlay;
  }

  /**
   * The font `drawText` uses; `null` makes `drawText` a no-op. The caller owns the font and disposes it after
   * replacing it here. Blobs made with the old font are deleted.
   */
  setChromeFont(font: ChromeFont | null): void {
    if (font !== this.chromeFont) {
      this.clearBlobs();
      this.chromeFont = font;
    }
  }

  /** Deletes everything, including the cached paths and blobs. */
  dispose(): void {
    this.end();
    for (const entry of this.paths.values()) {
      entry.path.delete();
    }
    this.paths.clear();
    this.clearBlobs();
    this.chromeFont = null;
    this.overlayFill?.delete();
    this.overlayStroke?.delete();
    this.overlayBuilder?.delete();
    this.overlayFill = null;
    this.overlayStroke = null;
    this.overlayBuilder = null;
  }

  private clearBlobs(): void {
    for (const entry of this.blobs.values()) {
      entry.blob.delete();
    }
    this.blobs.clear();
  }

  private get c(): Canvas {
    if (this.canvas === null) {
      throw new Error('CanvasKitBackend used outside a frame');
    }
    return this.canvas;
  }

  save(): void {
    this.c.save();
    this.depths.push(1);
  }

  restore(): void {
    // A layer split in two (see saveLayer) is undone by one restore.
    for (let n = this.depths.pop() ?? 1; n > 0; n -= 1) {
      this.c.restore();
    }
  }

  concat(m: Matrix): void {
    this.c.concat([m[0], m[2], m[4], m[1], m[3], m[5], 0, 0, 1]);
  }

  clear(color: RGBA): void {
    this.c.clear(Float32Array.from(color));
  }

  clipRect(r: Rect): void {
    this.c.clipRect(this.ck.XYWHRect(r.x, r.y, r.width, r.height), this.ck.ClipOp.Intersect, true);
  }

  clipShape(s: ShapeSpec, op: 'intersect' | 'difference'): void {
    const clipOp = op === 'intersect' ? this.ck.ClipOp.Intersect : this.ck.ClipOp.Difference;
    switch (s.kind) {
      case 'rect':
        this.c.clipRRect(this.rrect(s), clipOp, true);
        break;
      case 'oval': {
        const path = this.track(
          new this.ck.PathBuilder().addOval(this.ck.XYWHRect(0, 0, s.width, s.height)).detachAndDelete(),
        );
        this.c.clipPath(path, clipOp, true);
        break;
      }
      case 'path':
        this.c.clipPath(this.pathFor(s), clipOp, true);
        break;
    }
  }

  saveLayer(layer: LayerSpec): void {
    const { ck } = this;
    const b = layer.bounds;
    const rect = b === null ? null : ck.XYWHRect(b.x, b.y, b.width, b.height);
    const content = layer.filter === null ? null : this.contentFilter(layer.filter);
    const drops = layer.filter === null ? null : this.dropShadowFilter(layer.filter);
    // With both, the drop shadows need a finished image to read. Two nested layers give them one: the inner layer
    // applies the inner shadows and blur, the outer one the drop shadows, opacity and blend. A single layer would
    // make Skia evaluate the content chain again for every shadow.
    const outer = this.track(new ck.Paint());
    outer.setAlphaf(layer.opacity);
    if (layer.blend !== 'normal') {
      outer.setBlendMode(this.blendMode(layer.blend));
    }
    const split = content !== null && drops !== null;
    const filter = split ? drops : (drops ?? content);
    if (filter !== null) {
      outer.setImageFilter(filter);
    }
    this.c.saveLayer(outer, rect);
    if (split) {
      const inner = this.track(new ck.Paint());
      inner.setImageFilter(content);
      this.c.saveLayer(inner, rect);
    }
    this.depths.push(split ? 2 : 1);
  }

  backdropBlur(clip: ShapeSpec, box: Rect, sigma: number, brightness: number, opacity: number): void {
    const { ck } = this;
    const blur = this.track(ck.ImageFilter.MakeBlur(sigma, sigma, ck.TileMode.Clamp, null));
    let backdrop = blur;
    if (brightness !== 0) {
      const b = brightness / 100;
      // Adds `b` to R, G and B after the blur.
      const matrix = this.track(
        ck.ColorFilter.MakeMatrix([1, 0, 0, 0, b, 0, 1, 0, 0, b, 0, 0, 1, 0, b, 0, 0, 0, 1, 0]),
      );
      backdrop = this.track(ck.ImageFilter.MakeColorFilter(matrix, blur));
    }
    const paint = this.track(new ck.Paint());
    paint.setAlphaf(opacity);
    this.c.save();
    this.clipShape(clip, 'intersect');
    this.c.saveLayer(paint, ck.XYWHRect(box.x, box.y, box.width, box.height), backdrop);
    this.c.restore();
    this.c.restore();
  }

  drawShape(s: ShapeSpec, p: PaintSpec): void {
    const paint = this.makePaint(p);
    switch (s.kind) {
      case 'rect':
        if (s.radii.every((r) => r <= 0)) {
          this.c.drawRect(this.ck.XYWHRect(0, 0, s.width, s.height), paint);
        } else {
          this.c.drawRRect(this.rrect(s), paint);
        }
        break;
      case 'oval':
        this.c.drawOval(this.ck.XYWHRect(0, 0, s.width, s.height), paint);
        break;
      case 'path':
        this.c.drawPath(this.pathFor(s), paint);
        break;
    }
  }

  drawText(t: TextSpec): void {
    const font = this.chromeFont;
    if (font === null || t.text === '') {
      return;
    }
    const c = this.c;
    let entry = this.blobs.get(t.text);
    if (entry === undefined) {
      // From the measured glyphs, so the drawn width is the measured width.
      const blob = this.ck.TextBlob.MakeFromGlyphs(Array.from(font.glyphs(t.text)), font.font);
      if (blob === null) {
        return;
      }
      entry = { blob, used: true };
      this.blobs.set(t.text, entry);
    }
    entry.used = true;
    const paint = this.track(new this.ck.Paint());
    paint.setAntiAlias(true);
    const [r, g, b, a] = t.color;
    paint.setColor(this.ck.Color4f(r, g, b, a));
    c.drawTextBlob(entry.blob, t.x, t.baseline, paint);
  }

  drawOverlayRect(r: Rect, fill: RGBA | null, stroke: OverlayStroke | null): void {
    const rect = this.ck.XYWHRect(r.x, r.y, r.width, r.height);
    if (fill !== null) {
      this.c.drawRect(rect, this.overlayPaint(fill, null));
    }
    if (stroke !== null) {
      this.c.drawRect(rect, this.overlayPaint(null, stroke));
    }
  }

  drawOverlayPolygon(
    points: ArrayLike<number>,
    closed: boolean,
    fill: RGBA | null,
    stroke: OverlayStroke | null,
  ): void {
    if (points.length < 4) {
      return;
    }
    // One reused builder; the immutable Path it detaches is the only CanvasKit object a polygon makes, and it is
    // deleted right after drawing. Axis-aligned boxes and handles go through `drawOverlayRect` and make none.
    const builder = (this.overlayBuilder ??= new this.ck.PathBuilder());
    builder.addPolygon(Array.from(points), closed);
    const path = builder.detach();
    try {
      if (fill !== null && closed) {
        this.c.drawPath(path, this.overlayPaint(fill, null));
      }
      if (stroke !== null) {
        this.c.drawPath(path, this.overlayPaint(null, stroke));
      }
    } finally {
      path.delete();
    }
  }

  drawOverlayRects(xywh: ArrayLike<number>, fill: RGBA): void {
    if (xywh.length < 4) {
      return;
    }
    // One color for the whole batch: the reused fill paint, and `drawRect4f` takes plain numbers (no allocation).
    const paint = this.overlayPaint(fill, null);
    const c = this.c;
    for (let i = 0; i + 3 < xywh.length; i += 4) {
      const x = xywh[i] as number;
      const y = xywh[i + 1] as number;
      c.drawRect4f(x, y, x + (xywh[i + 2] as number), y + (xywh[i + 3] as number), paint);
    }
  }

  /** The shared fill or stroke paint, set for this call. */
  private overlayPaint(fill: RGBA | null, stroke: OverlayStroke | null): Paint {
    const { ck } = this;
    let paint: Paint;
    if (fill !== null) {
      paint = this.overlayFill ??= this.newOverlayPaint(ck.PaintStyle.Fill);
      paint.setColor(ck.Color4f(fill[0], fill[1], fill[2], fill[3]));
    } else {
      const s = stroke as OverlayStroke;
      paint = this.overlayStroke ??= this.newOverlayPaint(ck.PaintStyle.Stroke);
      paint.setColor(ck.Color4f(s.color[0], s.color[1], s.color[2], s.color[3]));
      paint.setStrokeWidth(s.width);
    }
    return paint;
  }

  private newOverlayPaint(style: PaintStyle): Paint {
    const paint = new this.ck.Paint();
    paint.setAntiAlias(true);
    paint.setStyle(style);
    return paint;
  }

  private blendMode(mode: BlendMode) {
    return this.ck.BlendMode[BLEND_NAMES[mode]];
  }

  /** Inner shadows, then object blur, on the layer's own content; `null` when there are neither. */
  private contentFilter(f: FilterSpec): ImageFilter | null {
    const { ck } = this;
    let cur: ImageFilter | null = null;
    for (const s of f.innerShadows) {
      cur = this.innerShadow(s, cur);
    }
    if (f.blurSigma > 0) {
      cur = this.track(ck.ImageFilter.MakeBlur(f.blurSigma, f.blurSigma, ck.TileMode.Decal, cur));
    }
    return cur;
  }

  /** The drop shadows with the content on top, reading the layer's image (`null` input); `null` when none. */
  private dropShadowFilter(f: FilterSpec): ImageFilter | null {
    const { ck } = this;
    let shadows: ImageFilter | null = null;
    for (const s of f.dropShadows) {
      const only = this.track(
        ck.ImageFilter.MakeDropShadowOnly(s.dx, s.dy, s.sigma, s.sigma, Float32Array.from(s.color), null),
      );
      // Index 0 is the lowest: later shadows go on top of earlier ones.
      shadows = shadows === null ? only : this.track(ck.ImageFilter.MakeBlend(ck.BlendMode.SrcOver, shadows, only));
    }
    return shadows === null ? null : this.track(ck.ImageFilter.MakeBlend(ck.BlendMode.SrcOver, shadows, null));
  }

  /**
   * Paints a shadow on the inside edge: the blurred, offset inverse alpha of the layer, tinted, clipped to the
   * content and put on top of `below`. The shadow reads the layer itself (`null` input), never `below`: compositing
   * with `SrcATop` keeps the alpha, so the result is the same, and each filter is used once, so the cost stays
   * linear in the number of shadows instead of doubling with each one.
   */
  private innerShadow(s: ShadowSpec, below: ImageFilter | null): ImageFilter {
    const { ck } = this;
    const invert = this.track(ck.ColorFilter.MakeMatrix([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -1, 1]));
    const inverted = this.track(ck.ImageFilter.MakeColorFilter(invert, null));
    const offset = this.track(ck.ImageFilter.MakeOffset(s.dx, s.dy, inverted));
    const blurred = this.track(ck.ImageFilter.MakeBlur(s.sigma, s.sigma, ck.TileMode.Decal, offset));
    const tintFilter = this.track(ck.ColorFilter.MakeBlend(Float32Array.from(s.color), ck.BlendMode.SrcIn));
    const tint = this.track(ck.ImageFilter.MakeColorFilter(tintFilter, blurred));
    return this.track(ck.ImageFilter.MakeBlend(ck.BlendMode.SrcATop, below, tint));
  }

  private track<T extends Deletable>(object: T): T {
    // Skia returns null for a filter it can't build; there is nothing to delete then.
    if (object !== null && object !== undefined) {
      this.frameObjects.push(object);
    }
    return object;
  }

  private rrect(s: Extract<ShapeSpec, { kind: 'rect' }>): Float32Array {
    const [tl, tr, br, bl] = s.radii;
    // l, t, r, b, then rx, ry for each corner (top-left, top-right, bottom-right, bottom-left).
    return Float32Array.of(0, 0, s.width, s.height, tl, tl, tr, tr, br, br, bl, bl);
  }

  private pathFor(s: Extract<ShapeSpec, { kind: 'path' }>): Path {
    let entry = this.paths.get(s.key);
    if (entry === undefined) {
      entry = { path: this.buildPath(s.commands, s.fillRule), used: true };
      this.paths.set(s.key, entry);
    }
    entry.used = true;
    return entry.path;
  }

  private buildPath(commands: readonly PathCommand[], fillRule: 'nonzero' | 'evenodd'): Path {
    const b = new this.ck.PathBuilder();
    for (const c of commands) {
      switch (c.type) {
        case 'M':
          b.moveTo(c.x, c.y);
          break;
        case 'L':
          b.lineTo(c.x, c.y);
          break;
        case 'C':
          b.cubicTo(c.x1, c.y1, c.x2, c.y2, c.x, c.y);
          break;
        case 'Q':
          b.quadTo(c.x1, c.y1, c.x, c.y);
          break;
        case 'Z':
          b.close();
          break;
      }
    }
    b.setFillType(fillRule === 'evenodd' ? this.ck.FillType.EvenOdd : this.ck.FillType.Winding);
    return b.detachAndDelete();
  }

  private makePaint(p: PaintSpec): Paint {
    const { ck } = this;
    const paint = this.track(new ck.Paint());
    paint.setAntiAlias(true);
    if (p.blend !== undefined && p.blend !== 'normal') {
      paint.setBlendMode(this.blendMode(p.blend));
    }
    if (p.style === 'fill') {
      paint.setStyle(ck.PaintStyle.Fill);
    } else {
      paint.setStyle(ck.PaintStyle.Stroke);
    }
    if (p.shader.type === 'solid') {
      const [r, g, b, a] = p.shader.color;
      paint.setColor(ck.Color4f(r, g, b, a * p.opacity));
    } else {
      paint.setShader(this.track(this.makeShader(p.shader)));
      paint.setAlphaf(p.opacity);
    }
    const s = p.stroke;
    if (s !== undefined) {
      paint.setStrokeWidth(s.width);
      paint.setStrokeMiter(s.miterLimit);
      paint.setStrokeCap(
        s.cap === 'butt' ? ck.StrokeCap.Butt : s.cap === 'round' ? ck.StrokeCap.Round : ck.StrokeCap.Square,
      );
      paint.setStrokeJoin(
        s.join === 'miter' ? ck.StrokeJoin.Miter : s.join === 'round' ? ck.StrokeJoin.Round : ck.StrokeJoin.Bevel,
      );
      if (s.dash.length > 0) {
        paint.setPathEffect(this.track(ck.PathEffect.MakeDash([...s.dash], s.dashOffset)));
      }
    }
    return paint;
  }

  private makeShader(shader: Exclude<ShaderSpec, { type: 'solid' }>) {
    const { ck } = this;
    const colors = shader.stops.map((s) => Float32Array.from(s.color));
    const positions = shader.stops.map((s) => s.offset);
    if (shader.type === 'linear') {
      return ck.Shader.MakeLinearGradient(
        [shader.start.x, shader.start.y],
        [shader.end.x, shader.end.y],
        colors,
        positions,
        ck.TileMode.Clamp,
      );
    }
    // A unit-circle gradient stretched to the ellipse by the local matrix.
    const { center, radius } = shader;
    return ck.Shader.MakeRadialGradient([0, 0], 1, colors, positions, ck.TileMode.Clamp, [
      radius.x,
      0,
      center.x,
      0,
      radius.y,
      center.y,
      0,
      0,
      1,
    ]);
  }
}
