// The left panel's state as a store (docs/ui/shell-layout.md sections 11.2, 11.5 and 11.8). No React: the toggle
// buttons, the keymap and the menus all change it through `togglePanel`, so there is one code path for every route.
import {
  loadLeftPanelState,
  saveLeftPanelState,
  togglePanel as togglePanelState,
  type LeftPanelState,
  type PanelId,
} from './leftPanelState';

export interface LeftPanelStore {
  getState(): LeftPanelState;
  /** Listeners run synchronously on every change, before React renders it. */
  subscribe(listener: () => void): () => void;
  /** Opens `id` (closing any other), or closes it if it is the open panel. Persisted. */
  togglePanel(id: PanelId): void;
  /** A committed width change (persisted). */
  setWidth(width: number): void;
  /** A live width change during a drag (not persisted; the next committed change saves it). */
  previewWidth(width: number): void;
}

/** Reads storage once, unless given the first state; `save` is called on every committed change. */
export function createLeftPanelStore(
  initial: LeftPanelState = loadLeftPanelState(),
  save: (state: LeftPanelState) => void = saveLeftPanelState,
): LeftPanelStore {
  let state: LeftPanelState = Object.freeze({ ...initial });
  const listeners = new Set<() => void>();

  const set = (next: LeftPanelState): void => {
    state = Object.freeze(next);
    for (const listener of [...listeners]) {
      listener();
    }
  };
  const commit = (next: LeftPanelState): void => {
    set(next);
    save(state);
  };

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    togglePanel: (id) => commit(togglePanelState(state, id)),
    setWidth: (width) => commit({ ...state, width }),
    previewWidth: (width) => set({ ...state, width }),
  };
}
