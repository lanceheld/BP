import type { CanvasKit, GrDirectContext, Surface } from 'canvaskit-wasm';

export type BackendKind = 'webgl' | 'software';
export type BackendChoice = 'auto' | 'webgl' | 'software';

/** A drawing surface on a canvas element, with what is needed to free it. */
export interface SurfaceHandle {
  readonly kind: BackendKind;
  surface: Surface;
  /** The GPU context for `webgl` surfaces. */
  readonly grContext: GrDirectContext | null;
  /** CanvasKit's handle for the WebGL context (an entry in Emscripten's context table), freed with `deleteContext`. */
  readonly glHandle: number | null;
  /** Why `auto` fell back to software (for diagnostics), or `null`. */
  readonly note: string | null;
}

/**
 * Draws what the editor depends on (an antialiased rounded rect, an oval and a gradient, under a fractional
 * scale) and reads the pixels back. A WebGL surface that clears but drops these draws (seen in headless WebKit
 * on CI: a plain rect draws, shapes that need other shaders don't, and the in-frame readback is just the clear)
 * fails this, and is then treated as unavailable instead of leaving the user with an empty canvas.
 */
export function surfaceDraws(ck: CanvasKit, surface: Surface): boolean {
  if (surface.width() < 110 || surface.height() < 30) {
    return true;
  }
  const paints: { delete(): void }[] = [];
  try {
    const canvas = surface.getCanvas();
    const solid = (r: number, g: number, b: number) => {
      const paint = new ck.Paint();
      paint.setAntiAlias(true);
      paint.setColor(ck.Color4f(r, g, b, 1));
      paints.push(paint);
      return paint;
    };
    const shader = ck.Shader.MakeLinearGradient(
      [68, 0],
      [92, 0],
      [Float32Array.of(1, 0, 0, 1), Float32Array.of(0, 0, 1, 1)],
      [0, 1],
      ck.TileMode.Clamp,
    );
    const gradient = new ck.Paint();
    gradient.setAntiAlias(true);
    gradient.setShader(shader);
    paints.push(gradient, shader);
    canvas.clear(ck.Color4f(1, 1, 1, 1));
    canvas.save();
    canvas.scale(1.25, 1.25);
    canvas.drawRRect(ck.RRectXY(ck.XYWHRect(4, 4, 24, 24), 6, 6), solid(1, 0, 0));
    canvas.drawOval(ck.XYWHRect(36, 4, 24, 24), solid(0, 1, 0));
    canvas.drawRect(ck.XYWHRect(68, 4, 24, 24), gradient);
    canvas.restore();
    surface.flush();
    const read = (x: number): Uint8Array | Float32Array | null | undefined =>
      canvas.readPixels(x, 20, {
        width: 1,
        height: 1,
        colorType: ck.ColorType.RGBA_8888,
        alphaType: ck.AlphaType.Unpremul,
        colorSpace: ck.ColorSpace.SRGB,
      });
    const [a, b, c] = [read(20), read(60), read(100)];
    return (
      a != null &&
      b != null &&
      c != null &&
      (a[0] ?? 0) > 200 &&
      (a[1] ?? 255) < 60 &&
      (b[1] ?? 0) > 200 &&
      (b[0] ?? 255) < 60 &&
      (c[0] ?? 0) > 60 &&
      (c[2] ?? 0) > 60 &&
      (c[1] ?? 255) < 60
    );
  } catch {
    return false;
  } finally {
    paints.forEach((p) => p.delete());
  }
}

/** A GPU context and the handle that must be freed with it. Every `GetWebGLContext` adds a table entry. */
interface GlContext {
  readonly grContext: GrDirectContext;
  readonly glHandle: number;
}

function webglContext(ck: CanvasKit, canvas: HTMLCanvasElement): GlContext | null {
  // WebGL2 only; `GetWebGLContext` returns 0 when the browser can't make one, and the canvas stays usable for 2d.
  const glHandle = ck.GetWebGLContext(canvas, { majorVersion: 2 });
  if (!(glHandle > 0)) {
    return null;
  }
  const grContext = ck.MakeWebGLContext(glHandle);
  if (grContext === null) {
    ck.deleteContext(glHandle);
    return null;
  }
  return { grContext, glHandle };
}

/** Builds a WebGL handle over a context and surface, or frees the context and returns `null`. */
function webglHandle(
  ck: CanvasKit,
  canvas: HTMLCanvasElement,
  gl: GlContext | null,
  note: string | null,
): SurfaceHandle | null {
  if (gl === null) {
    return null;
  }
  const surface = webglSurface(ck, gl.grContext, canvas);
  if (surface === null) {
    freeContext(ck, gl);
    return null;
  }
  return { kind: 'webgl', surface, grContext: gl.grContext, glHandle: gl.glHandle, note };
}

function freeContext(ck: CanvasKit, gl: { grContext: GrDirectContext | null; glHandle: number | null }): void {
  try {
    gl.grContext?.delete();
  } catch {
    // The GL context may already be gone.
  }
  if (gl.glHandle !== null) {
    try {
      ck.deleteContext(gl.glHandle);
    } catch {
      // Already freed.
    }
  }
}

function webglSurface(ck: CanvasKit, grContext: GrDirectContext, canvas: HTMLCanvasElement): Surface | null {
  return ck.MakeOnScreenGLSurface(grContext, canvas.width, canvas.height, ck.ColorSpace.SRGB);
}

/**
 * Makes a surface the size of the canvas's pixel buffer (`canvas.width` by `canvas.height`).
 * `auto` tries WebGL2 and falls back to a software surface; `webgl` and `software` don't fall back
 * (`webgl` returns `null` when it can't). CanvasKit's own `MakeWebGLCanvasSurface` is avoided because its
 * fallback swaps the canvas element out from under React.
 */
export function createSurface(ck: CanvasKit, canvas: HTMLCanvasElement, choice: BackendChoice): SurfaceHandle | null {
  let note: string | null = null;
  if (choice !== 'software') {
    const gl = webglContext(ck, canvas);
    const handle = webglHandle(ck, canvas, gl, null);
    if (handle !== null && surfaceDraws(ck, handle.surface)) {
      return handle;
    }
    if (handle !== null) {
      note = 'the WebGL2 surface did not draw';
      handle.surface.delete();
      freeContext(ck, handle);
    } else {
      note = 'WebGL2 is unavailable';
    }
    if (choice === 'webgl') {
      return null;
    }
    console.warn(`Blank Page: ${note}, drawing with the software renderer.`);
  }
  const surface = ck.MakeSWCanvasSurface(canvas);
  return surface === null ? null : { kind: 'software', surface, grContext: null, glHandle: null, note };
}

/**
 * Makes a new surface of the canvas's current size. A WebGL canvas gets a new GPU context object too:
 * resizing the canvas resets the browser's drawing buffer, and WebKit then dropped every draw Skia made on a
 * surface created over its old context object (the clear alone landed).
 */
export function resizeSurface(ck: CanvasKit, canvas: HTMLCanvasElement, old: SurfaceHandle): SurfaceHandle | null {
  const wasGl = old.kind === 'webgl';
  // Free the old context first: `deleteContext` clears the canvas's current context, so it must precede the next `GetWebGLContext`.
  disposeSurface(ck, old, wasGl);
  if (!wasGl) {
    const surface = ck.MakeSWCanvasSurface(canvas);
    return surface === null ? null : { kind: 'software', surface, grContext: null, glHandle: null, note: old.note };
  }
  return webglHandle(ck, canvas, webglContext(ck, canvas), old.note);
}

/** Frees a surface and, when `context` is true, its GPU context. Safe to call after a context loss. */
export function disposeSurface(ck: CanvasKit, handle: SurfaceHandle, context: boolean): void {
  try {
    handle.surface.delete();
  } catch {
    // The GL context may already be gone; the browser reclaims the resources.
  }
  if (context) {
    freeContext(ck, handle);
  }
}

/**
 * Tells Skia to forget the GL state it cached. The browser touches the context between frames (and resets
 * it when the canvas is resized or composited), and WebKit's WebGL then ignores the draws Skia makes with
 * stale state. CanvasKit has no public call for this; `_resetContext` is what its own helpers use, and the
 * version is pinned.
 */
export function resetGlState(handle: SurfaceHandle): void {
  if (handle.kind !== 'webgl') {
    return;
  }
  (handle.surface as unknown as { _resetContext?: () => void })._resetContext?.();
}
