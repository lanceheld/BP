import { deserialize } from '@bp/model';
import { keymapHooks, type BpTestKeymapHooks } from '../commands/keymap-test-hooks';
import { documentHooks, syncViewport, type BpTestDocumentHooks } from '../document/test-hooks';
import type { OverlayState, Renderer, ViewOptions, Viewport, WireAction } from '@bp/render';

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

/** A selection handle as the last frame drew it, in CSS px. */
export interface TestHandle {
  readonly id: string;
  readonly center: { readonly x: number; readonly y: number };
  /** The drawn outer square, snapped to the device grid. */
  readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  /** The hit region (before any rotation about `center`). */
  readonly hit: { readonly x: number; readonly y: number; readonly width: number; readonly height: number };
  /** The handle's orientation: the box's top-edge direction. */
  readonly cos: number;
  readonly sin: number;
}

/** The selection chrome as the last frame drew it, in CSS px. */
export interface TestSelection {
  readonly ids: string[];
  /** The unsnapped box corners: nw, ne, se, sw. */
  readonly box: { readonly x: number; readonly y: number }[];
  readonly axisAligned: boolean;
  readonly locked: boolean;
  /** The snapped stroke-center rect when axis-aligned. */
  readonly outline: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null;
  readonly items: number;
}

/** A layout or square grid as the last frame drew it (ADR 0009). */
export interface TestGrid {
  /** The artboard. */
  readonly id: string;
  readonly kind: 'layout' | 'square';
  /** Columns or lines drawn, after culling and thinning. */
  readonly count: number;
  /** Square grids draw every `step`-th line; 1 for layout grids. */
  readonly step: number;
  readonly axisAligned: boolean;
  /** The model color as 0..255 r, g, b, a. */
  readonly color: number[];
  /** The drawn rects, snapped (axis-aligned artboards); empty on a rotated one. */
  readonly rects: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }[];
}

/** A ruler guide as the last frame drew it (ADR 0009). */
export interface TestGuide {
  /** `page` or the artboard's id. */
  readonly scope: string;
  readonly index: number;
  readonly orientation: 'vertical' | 'horizontal';
  /** Unsnapped CSS px of the line on screen; `null` on a rotated artboard. */
  readonly at: number | null;
  /** The drawn rect, snapped; `null` on a rotated artboard. */
  readonly rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null;
  /** The unsnapped segment: x0, y0, x1, y1. */
  readonly points: number[];
}

/** A prototype wire as the last frame drew it, in CSS px (ADR 0010). */
export interface TestWire {
  readonly source: string;
  readonly destination: string;
  readonly action: WireAction;
  /** The unsnapped start on the source's right edge. */
  readonly start: { readonly x: number; readonly y: number };
  /** The arrow tip, on the destination's left edge. */
  readonly end: { readonly x: number; readonly y: number };
  /** Drawn in the selected style (thicker, with a start dot). */
  readonly selected: boolean;
}

/** What Playwright can reach through `window.__bpTest`. Only built into the `e2e` mode, never into production. */
export interface BpTestHooks {
  /** The open document: the real editor and session (ADR 0015 §6). */
  readonly document: BpTestDocumentHooks;
  /** The keymap of the page's OS and what the shortcut listener resolved (ADR 0020 §7). */
  readonly keymap: BpTestKeymapHooks;
  /**
   * Loads canonical JSON through `deserialize` (validate and migrate) and draws its first page. The editor doesn't
   * know about it, and its next change draws the editor's document again: use either this or `document`.
   */
  loadDocument(json: string): void;
  /**
   * Sets the renderer's viewport at once, and the view store's (the zoom commands start from it) once `App` has one and
   * the zoom is inside the range; a zoom outside it is drawn but leaves the store as it was.
   */
  setViewport(viewport: Viewport): void;
  /** Resolves once the chrome font has loaded (or failed) and no frame is pending. */
  whenIdle(): Promise<void>;
  /** The artboard titles the last frame drew. */
  overlayTitles(): TestTitle[];
  /** The overlay hit at a CSS-px canvas point: an artboard title's id, `handle:<id>` for a handle, or `null`. */
  hitTestOverlay(x: number, y: number): string | null;
  /** Sets the selection and hover ids the overlay draws (the selection tool's job once #9 wires it). */
  setOverlayState(state: OverlayState): void;
  /** The selection handles the last frame drew, in hit-test order; empty when none. */
  overlayHandles(): TestHandle[];
  /** The selection box the last frame laid out, or `null`. */
  overlaySelection(): TestSelection | null;
  /** The hover outline's node id, or `null`. */
  overlayHover(): string | null;
  /** Merges view options: guides and the master grid switches (View menu state, not saved). */
  setViewOptions(options: Partial<ViewOptions>): void;
  /** The guides the last frame drew: artboard guides, then page guides. */
  overlayGuides(): TestGuide[];
  /** The grids the last frame drew: layout grids, then square grids. */
  overlayGrids(): TestGrid[];
  /** The prototype wires the last frame drew, in page order; empty unless `prototypeWires` is on. */
  overlayWires(): TestWire[];
  /** The viewport the renderer is using now (read-only; `setViewport` changes it), in CSS px. */
  viewport(): Viewport;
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
    get document() {
      return documentHooks();
    },
    get keymap() {
      return keymapHooks();
    },
    loadDocument(json) {
      const result = deserialize(json);
      const page = result.ok ? result.doc.pages[0] : undefined;
      if (!result.ok || page === undefined) {
        throw new Error(`cannot load document: ${result.ok ? 'no page' : JSON.stringify(result.error)}`);
      }
      require_().setDocument(result.doc, page.id);
    },
    setViewport(viewport) {
      require_().setViewport(viewport);
      syncViewport(viewport);
    },
    whenIdle: () => fontSettled.then(() => require_().whenIdle()),
    overlayTitles: () =>
      require_().overlayLayout.titles.map(({ id, text, x, baseline, width, box }) => ({
        id,
        text,
        x,
        baseline,
        width,
        box: { ...box },
      })),
    hitTestOverlay(x, y) {
      const hit = require_().hitTestOverlay({ x, y });
      return hit === null ? null : hit.kind === 'handle' ? `handle:${hit.handle}` : hit.id;
    },
    setOverlayState: (state) => require_().setOverlayState(state),
    overlayHandles: () =>
      (require_().overlayLayout.selection?.handles ?? []).map((h) => ({
        id: h.id,
        center: { ...h.center },
        rect: { ...h.rect },
        hit: { ...h.hit },
        cos: h.cos,
        sin: h.sin,
      })),
    overlaySelection() {
      const sel = require_().overlayLayout.selection;
      return sel === null
        ? null
        : {
            ids: [...sel.ids],
            box: sel.box.map((p) => ({ ...p })),
            axisAligned: sel.axisAligned,
            locked: sel.locked,
            outline: sel.outline.rect === null ? null : { ...sel.outline.rect },
            items: sel.items.length,
          };
    },
    overlayHover: () => require_().overlayLayout.hover?.id ?? null,
    setViewOptions: (options) => require_().setViewOptions(options),
    overlayGuides: () =>
      require_().overlayLayout.guides.map((g) => ({
        scope: g.scope,
        index: g.index,
        orientation: g.orientation,
        at: Number.isNaN(g.at) ? null : g.at,
        rect: g.rect === null ? null : { ...g.rect },
        points: [...g.points],
      })),
    overlayGrids: () =>
      require_().overlayLayout.grids.map((g) => {
        const rects = [];
        for (let i = 0; i + 3 < g.rects.length; i += 4) {
          rects.push({
            x: g.rects[i] as number,
            y: g.rects[i + 1] as number,
            width: g.rects[i + 2] as number,
            height: g.rects[i + 3] as number,
          });
        }
        return {
          id: g.id,
          kind: g.kind,
          count: g.count,
          step: g.step,
          axisAligned: g.axisAligned,
          color: g.color.map((c) => Math.round(c * 255)),
          rects,
        };
      }),
    overlayWires: () =>
      require_().overlayLayout.wires.map((w) => ({
        source: w.sourceId,
        destination: w.destinationId,
        action: w.action,
        start: { ...w.start },
        end: { ...w.end },
        selected: w.selected,
      })),
    viewport: () => ({ ...require_().currentViewport }),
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
