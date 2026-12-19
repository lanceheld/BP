import { useSyncExternalStore } from 'react';
import type { LeftPanelStore } from './leftPanelStore';

/** The left panel's state from its store, with the store's actions (shell-layout.md section 11.8). */
export function useLeftPanel(store: LeftPanelStore) {
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  return {
    ...state,
    togglePanel: store.togglePanel,
    setWidth: store.setWidth,
    previewWidth: store.previewWidth,
  };
}
