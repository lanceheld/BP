import { describe, expect, it, vi } from 'vitest';
import { createLeftPanelStore } from './leftPanelStore';
import type { LeftPanelState } from './leftPanelState';

const setup = (initial: LeftPanelState = { open: null, width: 240 }) => {
  const save = vi.fn<(state: LeftPanelState) => void>();
  const store = createLeftPanelStore(initial, save);
  const listener = vi.fn<() => void>();
  const stop = store.subscribe(listener);
  return { store, save, listener, stop };
};

describe('createLeftPanelStore', () => {
  it('starts from the given state, frozen', () => {
    const { store } = setup({ open: 'plugins', width: 320 });
    expect(store.getState()).toEqual({ open: 'plugins', width: 320 });
    expect(Object.isFrozen(store.getState())).toBe(true);
  });

  it('toggles like the reducer and saves each change once', () => {
    const { store, save, listener } = setup();
    store.togglePanel('layers');
    store.togglePanel('assets');
    store.togglePanel('assets');
    expect(store.getState()).toEqual({ open: null, width: 240 });
    expect(save.mock.calls).toEqual([
      [{ open: 'layers', width: 240 }],
      [{ open: 'assets', width: 240 }],
      [{ open: null, width: 240 }],
    ]);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('previews a width without saving, and the next change saves it', () => {
    const { store, save, listener } = setup({ open: 'layers', width: 240 });
    store.previewWidth(300);
    expect(store.getState()).toEqual({ open: 'layers', width: 300 });
    expect(save).not.toHaveBeenCalled();
    expect(listener).toHaveBeenCalledOnce();

    // Closing mid-drag keeps the width reached and saves it with the close (shell-layout.md 11.8.1).
    store.togglePanel('layers');
    expect(save).toHaveBeenCalledExactlyOnceWith({ open: null, width: 300 });
    store.setWidth(320);
    expect(save).toHaveBeenLastCalledWith({ open: null, width: 320 });
  });

  it('gives a new state object on every change, and stops notifying after unsubscribe', () => {
    const { store, listener, stop } = setup();
    const first = store.getState();
    store.togglePanel('plugins');
    expect(store.getState()).not.toBe(first);
    stop();
    store.togglePanel('plugins');
    expect(listener).toHaveBeenCalledOnce();
  });

  it('reads storage by default, and never throws where there is none', () => {
    const store = createLeftPanelStore();
    expect(store.getState()).toEqual({ open: null, width: 240 });
    expect(() => store.togglePanel('layers')).not.toThrow();
    expect(store.getState().open).toBe('layers');
  });
});
