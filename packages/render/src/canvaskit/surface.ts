import type { CanvasKit, GrDirectContext, Surface } from 'canvaskit-wasm';

export type BackendKind = 'webgl' | 'software';
export type BackendChoice = 'auto' | 'webgl' | 'software';

/** A drawing surface on a canvas element, with what is needed to free it. */
export interface SurfaceHandle {
  readonly kind: BackendKind;
  surface: Surface;
  /** The GPU context for `webgl` surfaces. */
  readonly grContext: GrDirectContext | null;
}

function webglContext(ck: CanvasKit, canvas: HTMLCanvasElement): GrDirectContext | null {
  // WebGL2 only; `GetWebGLContext` returns 0 when the browser can't make one, and the canvas stays usable for 2d.
  const handle = ck.GetWebGLContext(canvas, { majorVersion: 2 });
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
export function createSurface(ck: CanvasKit, canvas: HTMLCanvasElement, choice: BackendChoice): SurfaceHandle | null {
  if (choice !== 'software') {
    const grContext = webglContext(ck, canvas);
    const surface = grContext === null ? null : webglSurface(ck, grContext, canvas);
    if (grContext !== null && surface !== null) {
      return { kind: 'webgl', surface, grContext };
    }
    grContext?.delete();
    if (choice === 'webgl') {
      return null;
    }
    console.warn('Blank Page: WebGL2 is unavailable, drawing with the software renderer.');
  }
  const surface = ck.MakeSWCanvasSurface(canvas);
  return surface === null ? null : { kind: 'software', surface, grContext: null };
}

/** Makes a new surface of the canvas's current size on the same GPU context (used after a resize). */
export function resizeSurface(ck: CanvasKit, canvas: HTMLCanvasElement, old: SurfaceHandle): SurfaceHandle | null {
  const surface = old.grContext === null ? ck.MakeSWCanvasSurface(canvas) : webglSurface(ck, old.grContext, canvas);
  disposeSurface(old, false);
  return surface === null ? null : { kind: old.kind, surface, grContext: old.grContext };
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
