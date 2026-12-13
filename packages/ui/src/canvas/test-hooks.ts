import { deserialize } from '@bp/model';
import type { Renderer, Viewport } from '@bp/render';

/** An artboard title as the last frame drew it, in CSS px. */
export interface TestTitle {
  readonly id: string;
  readonly text: string;
  readonly x: number;
  readonly baseline: number;
  readonly width: number;
  /** The hit region. */
  readonly box: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
}

/** What Playwright can reach through `window.__bpTest`. Only built into the `e2e` mode, never into production. */
export interface BpTestHooks {
  /** Loads canonical JSON through `deserialize` (validate and migrate) and shows its first page. */
  loadDocument(json: string): void;
  setViewport(viewport: Viewport): void;
  /** Resolves once the chrome font has loaded (or failed) and no frame is pending. */
  whenIdle(): Promise<void>;
  /** The artboard titles the last frame drew. */
  overlayTitles(): TestTitle[];
  /** The artboard title at a CSS-px canvas point, or `null`. */
  hitTestOverlay(x: number, y: number): string | null;
  /** `webgl`, `software`, or `''` while CanvasKit is still loading. */
  backendKind(): string;
  /** Why the software renderer is in use, or `''`. */
  backendNote(): string;
  /** The surface's own RGBA at a device pixel (diagnostics for failures that only show in screenshots). */
  readPixel(x: number, y: number): number[] | null;
  /** Draws now and reads the pixel before the browser presents the frame. */
  renderAndRead(x: number, y: number): number[] | null;
  /** Loses the WebGL context, restores it shortly after, and resolves once the renderer has recovered. */
  loseContext(): Promise<void>;
}

declare global {
  interface Window {
    __bpTest?: BpTestHooks;
  }
}

let current: Renderer | null = null;

function require_(): Renderer {
  if (current === null) {
    throw new Error('the canvas is not ready');
  }
  return current;
}

/** Points `window.__bpTest` at a renderer. `fontSettled` resolves once the chrome font was applied or failed. */
export function attachTestHooks(renderer: Renderer, fontSettled: Promise<unknown> = Promise.resolve()): void {
  current = renderer;
  window.__bpTest = {
    loadDocument(json) {
      const result = deserialize(json);
      const page = result.ok ? result.doc.pages[0] : undefined;
      if (!result.ok || page === undefined) {
        throw new Error(`cannot load document: ${result.ok ? 'no page' : JSON.stringify(result.error)}`);
      }
      require_().setDocument(result.doc, page.id);
    },
    setViewport: (viewport) => require_().setViewport(viewport),
    whenIdle: () => fontSettled.then(() => require_().whenIdle()),
    overlayTitles: () =>
      require_().overlayTitles.map(({ id, text, x, baseline, width, box }) => ({
        id,
        text,
        x,
        baseline,
        width,
        box: { ...box },
      })),
    hitTestOverlay: (x, y) => require_().hitTestOverlay({ x, y })?.id ?? null,
    backendKind: () => current?.backendKind ?? '',
    backendNote: () => current?.backendNote ?? '',
    readPixel: (x, y) => require_().readPixel(x, y),
    renderAndRead: (x, y) => require_().renderAndRead(x, y),
    loseContext() {
      const canvas = require_().element;
      const gl = canvas.getContext('webgl2');
      const ext = gl?.getExtension('WEBGL_lose_context');
      if (!ext) {
        return Promise.reject(new Error('no WebGL context to lose'));
      }
      return new Promise<void>((resolve) => {
        canvas.addEventListener('webglcontextrestored', () => resolve(), { once: true });
        ext.loseContext();
        setTimeout(() => ext.restoreContext(), 50);
      });
    },
  };
}

/** Removes the hooks if they still point at `renderer`. */
export function detachTestHooks(renderer: Renderer): void {
  if (current === renderer) {
    current = null;
    delete window.__bpTest;
  }
}
