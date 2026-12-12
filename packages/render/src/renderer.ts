import type { BpDocument, Id } from '@bp/model';
import type { CanvasKit } from 'canvaskit-wasm';
import { CanvasKitBackend } from './canvaskit/ck-backend';
import {
  createSurface,
  disposeSurface,
  resetGlState,
  resizeSurface,
  type BackendChoice,
  type BackendKind,
  type SurfaceHandle,
} from './canvaskit/surface';
import { drawScene } from './draw/draw-scene';
import { afterAnimationFrame, FrameScheduler } from './scheduler';
import { DEFAULT_VIEWPORT, type Viewport } from './viewport';

export interface RendererOptions {
  /** `auto` (default) tries WebGL2 and falls back to software. */
  readonly backend?: BackendChoice;
  /** The browser lost the WebGL context; frames are skipped until it comes back. */
  /** Called after each frame is flushed (e2e diagnostics). */
  readonly onFrame?: (renderer: Renderer) => void;
  readonly onContextLost?: () => void;
  readonly onContextRestored?: () => void;
}

/** The pixel size of the canvas for a CSS size, unless the browser reported the exact device size. */
export interface DeviceSize {
  readonly width: number;
  readonly height: number;
}

/** Owns the CanvasKit surface, the view state and the on-demand frame loop for one canvas element. */
export class Renderer {
  readonly backendKind: BackendKind;
  /** Why the software renderer is in use when WebGL was wanted, else `null`. */
  readonly backendNote: string | null;
  private handle: SurfaceHandle | null;
  private backend: CanvasKitBackend;
  private readonly scheduler: FrameScheduler;
  private doc: BpDocument | null = null;
  private pageId: Id = '';
  private viewport: Viewport = DEFAULT_VIEWPORT;
  private css = { width: 0, height: 0 };
  private dpr = 1;
  private lost = false;
  /** A change (not our own settle frame) asked for the next frame. */
  private changed = false;
  private disposed = false;
  private readonly onLost = (event: Event): void => {
    event.preventDefault();
    this.lost = true;
    if (this.handle !== null) {
      disposeSurface(this.handle, true);
      this.handle = null;
    }
    this.options.onContextLost?.();
  };
  private readonly onRestored = (): void => {
    if (this.disposed) {
      return;
    }
    // A new GPU context and surface; the CPU-side path cache and the scene stay as they were.
    const handle = createSurface(this.ck, this.canvas, 'webgl');
    if (handle === null) {
      console.error('Blank Page: could not recreate the WebGL surface after a context loss.');
      return;
    }
    this.handle = handle;
    this.lost = false;
    this.invalidate();
    this.options.onContextRestored?.();
  };

  private constructor(
    private readonly ck: CanvasKit,
    private readonly canvas: HTMLCanvasElement,
    handle: SurfaceHandle,
    private readonly options: RendererOptions,
  ) {
    this.handle = handle;
    this.backendKind = handle.kind;
    this.backendNote = handle.note;
    this.backend = new CanvasKitBackend(ck);
    this.scheduler = new FrameScheduler(() => this.drawFrame(), afterAnimationFrame());
    canvas.addEventListener('webglcontextlost', this.onLost);
    canvas.addEventListener('webglcontextrestored', this.onRestored);
  }

  /** Throws when no surface can be made. The canvas should already have its pixel size (see {@link resize}). */
  static create(ck: CanvasKit, canvas: HTMLCanvasElement, options: RendererOptions = {}): Renderer {
    const handle = createSurface(ck, canvas, options.backend ?? 'auto');
    if (handle === null) {
      throw new Error(
        options.backend === 'webgl' ? 'WebGL2 is not available.' : 'CanvasKit could not create a drawing surface.',
      );
    }
    return new Renderer(ck, canvas, handle, options);
  }

  setDocument(doc: BpDocument, pageId: Id): void {
    if (doc === this.doc && pageId === this.pageId) {
      return;
    }
    this.doc = doc;
    this.pageId = pageId;
    this.invalidate();
  }

  setViewport(viewport: Viewport): void {
    const v = this.viewport;
    if (v.zoom === viewport.zoom && v.panX === viewport.panX && v.panY === viewport.panY) {
      return;
    }
    this.viewport = viewport;
    this.invalidate();
  }

  /**
   * Sets the CSS size and device pixel ratio, and the canvas's pixel buffer: `device` when the browser gave
   * the exact size, otherwise `round(css × dpr)`. A CanvasKit surface has a fixed size, so this makes a new one,
   * and draws at once so the cleared canvas is never shown.
   */
  resize(cssWidth: number, cssHeight: number, dpr: number, device?: DeviceSize): void {
    const width = Math.max(1, Math.round(device?.width ?? cssWidth * dpr));
    const height = Math.max(1, Math.round(device?.height ?? cssHeight * dpr));
    const same =
      this.css.width === cssWidth &&
      this.css.height === cssHeight &&
      this.dpr === dpr &&
      this.canvas.width === width &&
      this.canvas.height === height;
    if (same) {
      return;
    }
    this.css = { width: cssWidth, height: cssHeight };
    this.dpr = dpr;
    this.canvas.width = width;
    this.canvas.height = height;
    if (this.handle !== null) {
      this.handle = resizeSurface(this.ck, this.canvas, this.handle);
    }
    this.invalidate();
    if (this.handle !== null) {
      this.scheduler.flush();
    }
  }

  /** Asks for a redraw on the next animation frame. Setters call it; nothing runs while idle. */
  invalidate(): void {
    this.changed = true;
    this.scheduler.invalidate();
  }

  /** Resolves when no frame is pending or running. */
  whenIdle(): Promise<void> {
    return this.scheduler.whenIdle();
  }

  /** The RGBA of one device pixel as the surface holds it, for diagnostics; `null` when there is no surface. */
  readPixel(x: number, y: number): number[] | null {
    if (this.handle === null) {
      return null;
    }
    const { ck } = this;
    const info = {
      width: 1,
      height: 1,
      colorType: ck.ColorType.RGBA_8888,
      alphaType: ck.AlphaType.Unpremul,
      colorSpace: ck.ColorSpace.SRGB,
    };
    const px = this.handle.surface.getCanvas().readPixels(x, y, info);
    return px === null || px === undefined ? null : Array.from(px.slice(0, 4) as ArrayLike<number>);
  }

  /** Draws a frame right now and reads one pixel before the browser presents it (diagnostics). */
  renderAndRead(x: number, y: number): number[] | null {
    this.invalidate();
    this.scheduler.flush();
    return this.readPixel(x, y);
  }

  /** Whether the WebGL context is currently lost. */
  get contextLost(): boolean {
    return this.lost;
  }

  /** The canvas element, for the test hooks. */
  get element(): HTMLCanvasElement {
    return this.canvas;
  }

  dispose(): void {
    this.disposed = true;
    this.scheduler.dispose();
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    this.backend.dispose();
    if (this.handle !== null) {
      disposeSurface(this.handle, true);
      this.handle = null;
    }
  }

  private drawFrame(): void {
    if (this.disposed || this.lost || this.handle === null) {
      return;
    }
    resetGlState(this.handle);
    const { surface } = this.handle;
    const settle = this.changed && this.handle.kind === 'webgl';
    this.changed = false;
    this.backend.begin(surface.getCanvas());
    try {
      drawScene(this.backend, this.doc, this.pageId, {
        viewport: this.viewport,
        dpr: this.dpr,
        cssWidth: this.css.width,
        cssHeight: this.css.height,
      });
      surface.flush();
      this.options.onFrame?.(this);
    } finally {
      this.backend.end();
    }
    if (settle) {
      // Headless WebKit showed the frame before the last one, so the content of a change only appeared after a
      // second draw. One trailing frame once changes stop (not one per frame) puts it on screen.
      this.scheduler.invalidate();
    }
  }
}
