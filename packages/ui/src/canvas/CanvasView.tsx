import type { BpDocument, Id, NodeId } from '@bp/model';
import {
  DEFAULT_VIEWPORT,
  loadCanvasKit,
  loadChromeFont,
  Renderer,
  type CanvasKit,
  type HitResult,
  type OverlayHit,
  type RendererOptions,
  type Viewport,
} from '@bp/render';
import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react';

/** How long a lost WebGL context may take to come back before the canvas is rebuilt. */
export const CONTEXT_RESTORE_TIMEOUT_MS = 2000;

type Status = 'loading' | 'ready' | 'error';

/** A point or box in client (viewport) CSS px, as pointer events give them. */
export interface ClientPoint {
  readonly x: number;
  readonly y: number;
}
export interface ClientBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** What is under a point: the overlay's chrome (a handle, an artboard title), else a document node (ADR 0019 §4). */
export type CanvasHit = OverlayHit | { readonly kind: 'node'; readonly hit: HitResult };

/** What the canvas tells its owner, without knowing about the editor (ADR 0019 §4). */
export interface CanvasHandle {
  /** A renderer exists. */
  isReady(): boolean;
  /** Overlay first, then the document, in what the renderer draws; `null` for nothing or before it is ready. */
  hitAt(client: ClientPoint): CanvasHit | null;
  /** The selection's bounding box from the last frame, in client px (the context menu's keyboard anchor). */
  selectionBox(): ClientBox | null;
}

/** A renderer that is ready to draw. */
interface ActiveRenderer {
  readonly renderer: Renderer;
  /** Resolves once the chrome font was applied or failed. */
  readonly fontApplied: Promise<void>;
}

export interface CanvasViewProps {
  /** Loads CanvasKit. Tests inject one that never resolves or fails; defaults to {@link loadCanvasKit}. */
  readonly load?: () => Promise<CanvasKit>;
  /** Loads the bundled chrome font (artboard titles); a test seam, defaults to {@link loadChromeFont}. */
  readonly loadFont?: () => Promise<ArrayBuffer>;
  /** Makes the renderer for a loaded CanvasKit; a test seam, defaults to `Renderer.create`. */
  readonly createRenderer?: (ck: CanvasKit, canvas: HTMLCanvasElement, options: RendererOptions) => Renderer;
  readonly doc?: BpDocument;
  readonly pageId?: Id;
  readonly viewport?: Viewport;
  /** The ids the overlay draws as selected. Left undefined, the overlay is not set (the test hooks may set it). */
  readonly selection?: readonly NodeId[];
  /** Hit testing and the selection box for the owner (the canvas context menu). */
  readonly handleRef?: Ref<CanvasHandle>;
  /** Called with the canvas's CSS size whenever it is sized, so that zooms can be anchored at its center (#14). */
  readonly onResize?: (size: { readonly width: number; readonly height: number }) => void;
}

function defaultCreate(ck: CanvasKit, canvas: HTMLCanvasElement, options: RendererOptions): Renderer {
  return Renderer.create(ck, canvas, options);
}

/** The canvas: it paints at once, then CanvasKit loads and draws the page. */
export function CanvasView({
  load = loadCanvasKit,
  loadFont = loadChromeFont,
  createRenderer = defaultCreate,
  doc,
  pageId,
  viewport,
  selection,
  handleRef,
  onResize,
}: CanvasViewProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<Renderer | null>(null);
  const [status, setStatus] = useState<Status>('loading');
  // The effects below depend on this, not on `status`, which can go from ready to ready when the canvas is rebuilt.
  const [active, setActive] = useState<ActiveRenderer | null>(null);
  // Bumping it remounts the canvas, which is the way out of a context that never came back.
  const [generation, setGeneration] = useState(0);
  // Read through a ref, so that a new callback doesn't restart the renderer.
  const onResizeRef = useRef(onResize);
  useLayoutEffect(() => {
    onResizeRef.current = onResize;
  }, [onResize]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (canvas === null) {
      return undefined;
    }
    let cancelled = false;
    let renderer: Renderer | null = null;
    let restoreTimer: ReturnType<typeof setTimeout> | undefined;
    let stopWatching: (() => void) | undefined;
    setStatus('loading');

    const fail = (error: unknown): void => {
      console.error('Blank Page: the canvas could not start.', error);
      if (!cancelled) {
        setStatus('error');
      }
    };

    // The font loads alongside CanvasKit and never holds up the first frame: titles appear once it arrives. Without
    // it everything else still draws, so a failure is a warning, not an error.
    const font = loadFont().then(
      (bytes): ArrayBuffer | null => bytes,
      (error: unknown) => {
        console.warn('Blank Page: the canvas font could not be loaded; artboard titles are hidden.', error);
        return null;
      },
    );

    load().then((ck) => {
      if (cancelled) {
        return;
      }
      try {
        const forceSoftware =
          import.meta.env.MODE === 'e2e' &&
          new URLSearchParams(window.location.search).get('bpRenderer') === 'software';
        renderer = createRenderer(ck, canvas, {
          ...(forceSoftware ? { backend: 'software' as const } : {}),
          ...(import.meta.env.MODE === 'e2e'
            ? {
                onFrame: (r: Renderer) => {
                  const w = window as unknown as { __bpFrames?: unknown[] };
                  (w.__bpFrames ??= []).push({
                    kind: r.backendKind,
                    px: r.readPixel(150, 127),
                    t: Math.round(performance.now()),
                  });
                },
              }
            : {}),
          onContextLost: () => {
            restoreTimer = setTimeout(() => setGeneration((g) => g + 1), CONTEXT_RESTORE_TIMEOUT_MS);
          },
          onContextRestored: () => clearTimeout(restoreTimer),
        });
        rendererRef.current = renderer;
        stopWatching = watchSize(canvas, renderer, (size) => onResizeRef.current?.(size));
        setStatus('ready');
        const created = renderer;
        const fontApplied = font.then((bytes) => {
          if (!cancelled && bytes !== null) {
            created.setChromeFont(bytes);
          }
        });
        setActive({ renderer: created, fontApplied });
      } catch (error) {
        fail(error);
      }
    }, fail);

    return () => {
      cancelled = true;
      clearTimeout(restoreTimer);
      stopWatching?.();
      renderer?.dispose();
      rendererRef.current = null;
    };
  }, [generation, load, loadFont, createRenderer]);

  // Two effects, so that an edit doesn't reset the viewport. The ref is checked because `active` may be a renderer that
  // was just disposed.
  useEffect(() => {
    if (active !== null && rendererRef.current === active.renderer) {
      active.renderer.setViewport(viewport ?? DEFAULT_VIEWPORT);
    }
  }, [active, viewport]);

  useEffect(() => {
    const page = pageId ?? doc?.pages[0]?.id;
    if (active !== null && rendererRef.current === active.renderer && doc !== undefined && page !== undefined) {
      active.renderer.setDocument(doc, page);
    }
  }, [active, doc, pageId]);

  // After the document, so that the ids are looked up in it, and before the test hooks, so that a spec's
  // `setOverlayState` isn't replaced while the editor's selection stays the same (ADR 0019 §6).
  useEffect(() => {
    if (selection !== undefined && active !== null && rendererRef.current === active.renderer) {
      active.renderer.setOverlayState({ selection, hoverId: null });
    }
  }, [active, selection]);

  useImperativeHandle(
    handleRef,
    (): CanvasHandle => ({
      isReady: () => rendererRef.current !== null,
      hitAt(client) {
        const renderer = rendererRef.current;
        const canvas = canvasRef.current;
        if (renderer === null || canvas === null) {
          return null;
        }
        const rect = canvas.getBoundingClientRect();
        const point = { x: client.x - rect.left, y: client.y - rect.top };
        const overlay = renderer.hitTestOverlay(point);
        if (overlay !== null) {
          return overlay;
        }
        const hit = renderer.hitTestDocument(point);
        return hit === null ? null : { kind: 'node', hit };
      },
      selectionBox() {
        const corners = rendererRef.current?.overlayLayout.selection?.box;
        const canvas = canvasRef.current;
        if (corners === undefined || canvas === null) {
          return null;
        }
        const rect = canvas.getBoundingClientRect();
        const xs = corners.map((p) => p.x);
        const ys = corners.map((p) => p.y);
        return {
          left: rect.left + Math.min(...xs),
          top: rect.top + Math.min(...ys),
          right: rect.left + Math.max(...xs),
          bottom: rect.top + Math.max(...ys),
        };
      },
    }),
    [],
  );

  // After the ones above, so that the first document can't replace the one a spec loads (ADR 0015 §1).
  useEffect(() => {
    if (import.meta.env.MODE !== 'e2e' || active === null) {
      return undefined;
    }
    const { renderer, fontApplied } = active;
    let cancelled = false;
    let detach: (() => void) | undefined;
    void import('./test-hooks').then((hooks) => {
      if (!cancelled && rendererRef.current === renderer) {
        hooks.attachTestHooks(renderer, fontApplied);
        detach = () => hooks.detachTestHooks(renderer);
      }
    });
    return () => {
      cancelled = true;
      detach?.();
    };
  }, [active]);

  return (
    <div className="bp-canvas-host">
      <canvas key={generation} ref={canvasRef} aria-label="Design canvas" data-testid="canvas" className="bp-canvas" />
      {status === 'error' && (
        <div data-testid="canvas-error" role="alert" className="bp-canvas-error">
          Blank Page couldn't start the canvas. Reload this page, or restart the app, and try again.
        </div>
      )}
    </div>
  );
}

/**
 * Keeps the renderer sized to the element in device pixels: a `ResizeObserver` (with the exact
 * `devicePixelContentBoxSize` where the browser has it) plus a `matchMedia` watch for a window moving to a
 * screen with another pixel ratio. Each size goes to `onSize` too, in CSS px. Returns a function that stops both.
 */
function watchSize(
  canvas: HTMLCanvasElement,
  renderer: Renderer,
  onSize: (size: { width: number; height: number }) => void,
): () => void {
  const apply = (css?: { width: number; height: number }, device?: { width: number; height: number }): void => {
    const width = css?.width ?? canvas.clientWidth;
    const height = css?.height ?? canvas.clientHeight;
    if (width > 0 && height > 0) {
      const dpr = window.devicePixelRatio || 1;
      // Browsers snap the device size to whole pixels (off by at most 1); under device emulation Chromium
      // reports the CSS size instead, so anything further off than that is ignored.
      const plausible =
        device !== undefined &&
        Math.abs(device.width - width * dpr) <= 1 &&
        Math.abs(device.height - height * dpr) <= 1;
      renderer.resize(width, height, dpr, plausible ? device : undefined);
      onSize({ width, height });
    }
  };
  const cleanups: (() => void)[] = [];

  if (typeof ResizeObserver !== 'undefined') {
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry === undefined) {
        return;
      }
      const box = entry.contentBoxSize[0];
      const px = entry.devicePixelContentBoxSize?.[0];
      apply(
        box === undefined ? undefined : { width: box.inlineSize, height: box.blockSize },
        px === undefined ? undefined : { width: px.inlineSize, height: px.blockSize },
      );
    });
    try {
      observer.observe(canvas, { box: 'device-pixel-content-box' });
    } catch {
      // Safari rejects the box option; the CSS size times the pixel ratio is close enough there.
      observer.observe(canvas);
    }
    cleanups.push(() => observer.disconnect());
  }

  if (typeof window.matchMedia === 'function') {
    let stop: (() => void) | undefined;
    const watchRatio = (): void => {
      const query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
      const onChange = (): void => {
        apply();
        watchRatio();
      };
      query.addEventListener('change', onChange, { once: true });
      stop = () => query.removeEventListener('change', onChange);
    };
    watchRatio();
    cleanups.push(() => stop?.());
  }

  apply();
  return () => cleanups.forEach((fn) => fn());
}
