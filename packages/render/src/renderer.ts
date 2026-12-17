import type { BpDocument, Id, NodeId } from '@bp/model';
import type { CanvasKit } from 'canvaskit-wasm';
import { ChromeFont } from './canvaskit/chrome-font';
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
import { buildParentIndex, type ParentIndex } from './geometry/bounds';
import { DEFAULT_VIEW_OPTIONS, type PrototypeWires, type ViewOptions } from './draw/grids';
import { drawOverlay, hitTestOverlay, type OverlayHit, type OverlayLayout } from './draw/overlay';
import { hitTest, type HitResult } from './hit-test';
import { FrameScheduler } from './scheduler';
import { DEFAULT_VIEWPORT, screenToDocument, type Point, type Viewport } from './viewport';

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

/** What the selection overlay shows (ADR 0008): plain ids, so `@bp/render` doesn't import `@bp/commands`. */
export interface OverlayState {
  /** `EditorState.selection.ids`, in selection order. */
  readonly selection: readonly NodeId[];
  /** The node under the pointer from the selection tool (#9), or `null`. */
  readonly hoverId: NodeId | null;
}

export { DEFAULT_VIEW_OPTIONS, type PrototypeWires, type ViewOptions };

const NO_OVERLAY: OverlayState = { selection: [], hoverId: null };
const NO_LAYOUT: OverlayLayout = { grids: [], guides: [], titles: [], hover: null, selection: null, wires: [] };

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
  private chromeFont: ChromeFont | null = null;
  /** The overlay the last frame drew, for hit testing. */
  private layout: OverlayLayout = NO_LAYOUT;
  private overlay: OverlayState = NO_OVERLAY;
  private view: ViewOptions = DEFAULT_VIEW_OPTIONS;
  /** One parent index per document object, built only when something is selected or hovered. */
  private parentsFor: { doc: BpDocument; index: ParentIndex } | null = null;
  /** A change (not our own settle frame) asked for the next frame. */
  private changed = false;
  private disposed = false;
  private readonly onLost = (event: Event): void => {
    event.preventDefault();
    this.lost = true;
    if (this.handle !== null) {
      disposeSurface(this.ck, this.handle, true);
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
    this.scheduler = new FrameScheduler(() => this.drawFrame());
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

  /**
   * Sets the selection and hover ids to draw. Equal state (same ids in the same order, same hover) does nothing.
   * The renderer doesn't prune: ids that are missing, hidden or off the page are skipped when drawing.
   */
  setOverlayState(state: OverlayState): void {
    const cur = this.overlay;
    const a = cur.selection;
    const b = state.selection;
    if (cur.hoverId === state.hoverId && a.length === b.length && a.every((id, i) => id === b[i])) {
      return;
    }
    this.overlay = { selection: [...b], hoverId: state.hoverId };
    this.invalidate();
  }

  /**
   * Merges `options` into the view options (ADR 0009 §2, ADR 0010 §1: guides, the master grid switches and prototype wires, per window, not saved).
   * Does nothing when no value changes; otherwise redraws.
   */
  setViewOptions(options: Partial<ViewOptions>): void {
    const cur = this.view;
    const next: ViewOptions = {
      showGuides: options.showGuides ?? cur.showGuides,
      showLayoutGrids: options.showLayoutGrids ?? cur.showLayoutGrids,
      showSquareGrids: options.showSquareGrids ?? cur.showSquareGrids,
      prototypeWires: options.prototypeWires ?? cur.prototypeWires,
    };
    if (
      next.showGuides === cur.showGuides &&
      next.showLayoutGrids === cur.showLayoutGrids &&
      next.showSquareGrids === cur.showSquareGrids &&
      next.prototypeWires === cur.prototypeWires
    ) {
      return;
    }
    this.view = Object.freeze(next);
    this.invalidate();
  }

  /** The current view options. */
  get viewOptions(): ViewOptions {
    return this.view;
  }

  /** The current pan and zoom. */
  get currentViewport(): Viewport {
    return this.viewport;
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

  /**
   * Sets the chrome font (the bundled Source Sans 3 bytes, see `loadChromeFont`) and redraws; `null` drops it.
   * Titles are skipped while there is none. Bytes CanvasKit can't parse log one warning and leave titles off.
   */
  setChromeFont(data: ArrayBuffer | null): void {
    if (this.disposed) {
      return;
    }
    const font = data === null ? null : ChromeFont.fromData(this.ck, data);
    if (data !== null && font === null) {
      console.warn('Blank Page: the canvas font could not be read; artboard titles are hidden.');
    }
    this.backend.setChromeFont(font);
    this.chromeFont?.dispose();
    this.chromeFont = font;
    this.invalidate();
  }

  /** Whether a chrome font is set (titles can draw). */
  get hasChromeFont(): boolean {
    return this.chromeFont !== null;
  }

  /**
   * What a point (CSS px on the canvas) hits in the screen-space overlay, against the last drawn frame. Callers test
   * this before the document's `hitTest` (ADR 0004 §4). Selection handles come before artboard titles.
   */
  hitTestOverlay(point: Point): OverlayHit | null {
    return hitTestOverlay(this.layout, point);
  }

  /**
   * The topmost node under a point (CSS px on the canvas) in the document, page and viewport this renderer draws, or
   * `null`; also `null` without a document. Callers test {@link hitTestOverlay} first (ADR 0019 §4).
   */
  hitTestDocument(point: Point): HitResult | null {
    if (this.doc === null) {
      return null;
    }
    const { viewport } = this;
    return hitTest(this.doc, this.pageId, screenToDocument(viewport, point), { zoom: viewport.zoom });
  }

  /** What the last frame drew in the overlay, in CSS px (test hooks and cursors). */
  get overlayLayout(): OverlayLayout {
    return this.layout;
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
    this.chromeFont?.dispose();
    this.chromeFont = null;
    this.layout = NO_LAYOUT;
    this.parentsFor = null;
    if (this.handle !== null) {
      disposeSurface(this.ck, this.handle, true);
      this.handle = null;
    }
  }

  private parents(): ParentIndex | undefined {
    const { doc, overlay } = this;
    if (
      doc === null ||
      (overlay.selection.length === 0 && overlay.hoverId === null && this.view.prototypeWires === 'off')
    ) {
      return undefined;
    }
    if (this.parentsFor?.doc !== doc) {
      this.parentsFor = { doc, index: buildParentIndex(doc) };
    }
    return this.parentsFor.index;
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
      const frame = {
        viewport: this.viewport,
        dpr: this.dpr,
        cssWidth: this.css.width,
        cssHeight: this.css.height,
      };
      drawScene(this.backend, this.doc, this.pageId, frame);
      this.layout = drawOverlay(this.backend, {
        doc: this.doc,
        pageId: this.pageId,
        frame,
        font: this.chromeFont,
        selection: this.overlay.selection,
        hoverId: this.overlay.hoverId,
        parents: this.parents(),
        view: this.view,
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
