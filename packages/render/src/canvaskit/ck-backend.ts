import type { Matrix } from '@bp/model';
import type { Canvas, CanvasKit, Paint, Path } from 'canvaskit-wasm';
import type { DrawBackend, PaintSpec, RGBA, ShaderSpec, ShapeSpec } from '../draw/backend';
import type { PathCommand } from '../geometry/path-data';
import type { Rect } from '../matrix';

interface Deletable {
  delete(): void;
}

interface CachedPath {
  readonly path: Path;
  used: boolean;
}

/** Cached paths beyond this many are dropped after a frame when the frame didn't use them. */
const PATH_CACHE_SOFT_LIMIT = 512;

/** A {@link DrawBackend} over a CanvasKit `Canvas`. Make one per surface; call `begin`/`end` around each frame. */
export class CanvasKitBackend implements DrawBackend {
  private canvas: Canvas | null = null;
  private frameObjects: Deletable[] = [];
  private readonly paths = new Map<object, CachedPath>();

  constructor(private readonly ck: CanvasKit) {}

  /** Starts a frame on `canvas`. */
  begin(canvas: Canvas): void {
    this.canvas = canvas;
  }

  /** Deletes what the frame made (paints, shaders, effects) and drops unused cached paths. Call after `flush()`. */
  end(): void {
    this.canvas = null;
    for (const object of this.frameObjects) {
      object.delete();
    }
    this.frameObjects = [];
    if (this.paths.size > PATH_CACHE_SOFT_LIMIT) {
      for (const [key, entry] of this.paths) {
        if (!entry.used) {
          entry.path.delete();
          this.paths.delete(key);
        }
      }
    }
    for (const entry of this.paths.values()) {
      entry.used = false;
    }
  }

  /** CanvasKit objects still alive: this frame's plus the path cache. A leak test reads it. */
  get liveObjects(): number {
    return this.frameObjects.length + this.paths.size;
  }

  /** Deletes everything, including the cached paths. */
  dispose(): void {
    this.end();
    for (const entry of this.paths.values()) {
      entry.path.delete();
    }
    this.paths.clear();
  }

  private get c(): Canvas {
    if (this.canvas === null) {
      throw new Error('CanvasKitBackend used outside a frame');
    }
    return this.canvas;
  }

  save(): void {
    this.c.save();
  }

  restore(): void {
    this.c.restore();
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

  saveLayer(opacity: number, bounds: Rect | null): void {
    const paint = this.track(new this.ck.Paint());
    paint.setAlphaf(opacity);
    this.c.saveLayer(paint, bounds === null ? null : this.ck.XYWHRect(bounds.x, bounds.y, bounds.width, bounds.height));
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

  private track<T extends Deletable>(object: T): T {
    this.frameObjects.push(object);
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
