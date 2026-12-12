import type { CanvasKit, GrDirectContext, Surface, WebGLOptions } from 'canvaskit-wasm';

export type BackendKind = 'webgl' | 'software';
export type BackendChoice = 'auto' | 'webgl' | 'software';

/** A drawing surface on a canvas element, with what is needed to free it. */
export interface SurfaceHandle {
  readonly kind: BackendKind;
  surface: Surface;
  /** The GPU context for `webgl` surfaces. */
  readonly grContext: GrDirectContext | null;
  /** Why `auto` fell back to software (for diagnostics), or `null`. */
  readonly note: string | null;
}

/**
 * Draws a red rect through the paint pipeline and reads the pixel back. A WebGL surface that clears but
 * can't draw (seen in headless WebKit) fails this, and is then treated as unavailable instead of
 * leaving the user with an empty canvas.
 */
export function surfaceDraws(ck: CanvasKit, surface: Surface): boolean {
  try {
    const canvas = surface.getCanvas();
    const paint = new ck.Paint();
    paint.setAntiAlias(true);
    paint.setColor(ck.Color4f(1, 0, 0, 1));
    canvas.clear(ck.Color4f(0, 0, 1, 1));
    canvas.drawRect(ck.XYWHRect(0, 0, 2, 2), paint);
    paint.delete();
    surface.flush();
    const info = {
      width: 1,
      height: 1,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Unpremul,
      colorSpace: ck.ColorSpace.SRGB,
    };
    const px = canvas.readPixels(0, 0, info);
    return px !== null && px !== undefined && (px[0] ?? 0) > 200 && (px[2] ?? 255) < 60;
  } catch {
    return false;
  }
}

function webglContext(ck: CanvasKit, canvas: HTMLCanvasElement, options: WebGLOptions = {}): GrDirectContext | null {
  // WebGL2 only; `GetWebGLContext` returns 0 when the browser can't make one, and the canvas stays usable for 2d.
  const handle = ck.GetWebGLContext(canvas, { majorVersion: 2, ...options });
  return handle > 0 ? ck.MakeWebGLContext(handle) : null;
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
export function createSurface(
  ck: CanvasKit,
  canvas: HTMLCanvasElement,
  choice: BackendChoice,
  glOptions?: WebGLOptions,
): SurfaceHandle | null {
  let note: string | null = null;
  if (choice !== 'software') {
    const grContext = webglContext(ck, canvas, glOptions);
    const surface = grContext === null ? null : webglSurface(ck, grContext, canvas);
    if (grContext !== null && surface !== null) {
      if (surfaceDraws(ck, surface)) {
        return { kind: 'webgl', surface, grContext, note: null };
      }
      note = 'the WebGL2 surface did not draw';
      surface.delete();
    } else {
      note = 'WebGL2 is unavailable';
    }
    grContext?.delete();
    if (choice === 'webgl') {
      return null;
    }
    console.warn(`Blank Page: ${note}, drawing with the software renderer.`);
  }
  const surface = ck.MakeSWCanvasSurface(canvas);
  return surface === null ? null : { kind: 'software', surface, grContext: null, note };
}

/** Makes a new surface of the canvas's current size on the same GPU context (used after a resize). */
export function resizeSurface(ck: CanvasKit, canvas: HTMLCanvasElement, old: SurfaceHandle): SurfaceHandle | null {
  const surface = old.grContext === null ? ck.MakeSWCanvasSurface(canvas) : webglSurface(ck, old.grContext, canvas);
  disposeSurface(old, false);
  return surface === null ? null : { kind: old.kind, surface, grContext: old.grContext, note: old.note };
}

/** Frees a surface and, when `context` is true, its GPU context. Safe to call after a context loss. */
export function disposeSurface(handle: SurfaceHandle, context: boolean): void {
  try {
    handle.surface.delete();
  } catch {
    // The GL context may already be gone; the browser reclaims the resources.
  }
  if (context) {
    try {
      handle.grContext?.delete();
    } catch {
      // As above.
    }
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
