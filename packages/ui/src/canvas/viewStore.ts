// The canvas view's pan and zoom as a store (#14; docs/ui/canvas-navigation.md). Per window and not saved, like the
// left panel's state, but not kept between sessions either. No React: the zoom commands, the canvas and the zoom
// readout all go through it, so every route changes the same state.
import { clampZoom, DEFAULT_VIEWPORT, type Viewport, type ViewSize } from '@bp/render';

export interface ViewState {
  /** What the canvas draws. */
  readonly viewport: Viewport;
  /** The canvas's size in CSS px, as it last reported it; `null` before it has one. */
  readonly size: ViewSize | null;
}

export interface ViewStore {
  getState(): ViewState;
  /** Listeners run synchronously on every change. */
  subscribe(listener: () => void): () => void;
  /** Sets the viewport, its zoom clamped. Non-finite pan values are refused. Does nothing when nothing changes. */
  setViewport(viewport: Viewport): void;
  /** The canvas reports its CSS size here. Does nothing when it is the same or not positive. */
  setSize(size: ViewSize): void;
}

export function createViewStore(initial: Viewport = DEFAULT_VIEWPORT): ViewStore {
  let state: ViewState = Object.freeze({ viewport: Object.freeze({ ...initial }), size: null });
  const listeners = new Set<() => void>();

  const set = (next: ViewState): void => {
    state = Object.freeze(next);
    for (const listener of [...listeners]) {
      listener();
    }
  };

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setViewport(viewport) {
      if (!Number.isFinite(viewport.panX) || !Number.isFinite(viewport.panY)) {
        return;
      }
      const next = { zoom: clampZoom(viewport.zoom), panX: viewport.panX, panY: viewport.panY };
      const cur = state.viewport;
      if (next.zoom === cur.zoom && next.panX === cur.panX && next.panY === cur.panY) {
        return;
      }
      set({ ...state, viewport: Object.freeze(next) });
    },
    setSize(size) {
      const cur = state.size;
      if (!(size.width > 0 && size.height > 0) || (cur?.width === size.width && cur.height === size.height)) {
        return;
      }
      set({ ...state, size: Object.freeze({ width: size.width, height: size.height }) });
    },
  };
}
