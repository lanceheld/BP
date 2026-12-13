import { useCallback, useRef, useState } from 'react';
import {
  loadLeftPanelState,
  saveLeftPanelState,
  togglePanel as togglePanelState,
  type LeftPanelState,
  type PanelId,
} from './leftPanelState';

/** Left panel state with persistence. `togglePanel` is for the keymap to call later. */
export function useLeftPanel() {
  const [state, setState] = useState<LeftPanelState>(loadLeftPanelState);
  const stateRef = useRef(state);

  const commit = useCallback((next: LeftPanelState) => {
    stateRef.current = next;
    setState(next);
    saveLeftPanelState(next);
  }, []);
  const togglePanel = useCallback((id: PanelId) => commit(togglePanelState(stateRef.current, id)), [commit]);
  const setWidth = useCallback((width: number) => commit({ ...stateRef.current, width }), [commit]);
  const previewWidth = useCallback((width: number) => {
    stateRef.current = { ...stateRef.current, width };
    setState(stateRef.current);
  }, []);
  return { ...state, togglePanel, setWidth, previewWidth };
}
