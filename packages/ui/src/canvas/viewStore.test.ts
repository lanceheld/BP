import { DEFAULT_VIEWPORT, MAX_ZOOM, MIN_ZOOM } from '@bp/render';
import { describe, expect, it, vi } from 'vitest';
import { createViewStore } from './viewStore';

describe('createViewStore', () => {
  it('starts at 100% with no pan and no size', () => {
    const store = createViewStore();
    expect(store.getState()).toEqual({ viewport: DEFAULT_VIEWPORT, size: null });
    expect(Object.isFrozen(store.getState())).toBe(true);
    expect(Object.isFrozen(store.getState().viewport)).toBe(true);
  });

  it('sets the viewport, clamping the zoom, and tells listeners once per change', () => {
    const store = createViewStore();
    const listener = vi.fn<() => void>();
    const stop = store.subscribe(listener);
    store.setViewport({ zoom: 2, panX: 10, panY: -4 });
    expect(store.getState().viewport).toEqual({ zoom: 2, panX: 10, panY: -4 });
    store.setViewport({ zoom: 2, panX: 10, panY: -4 });
    expect(listener).toHaveBeenCalledTimes(1);
    store.setViewport({ zoom: 1000, panX: 0, panY: 0 });
    expect(store.getState().viewport.zoom).toBe(MAX_ZOOM);
    store.setViewport({ zoom: 0, panX: 0, panY: 0 });
    expect(store.getState().viewport.zoom).toBe(MIN_ZOOM);
    stop();
    store.setViewport({ zoom: 1, panX: 0, panY: 0 });
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('refuses a non-finite pan', () => {
    const store = createViewStore();
    store.setViewport({ zoom: 2, panX: Number.NaN, panY: 0 });
    store.setViewport({ zoom: 2, panX: 0, panY: Infinity });
    expect(store.getState().viewport).toEqual(DEFAULT_VIEWPORT);
  });

  it('keeps the canvas size, ignoring repeats and sizes that are not positive', () => {
    const store = createViewStore();
    const listener = vi.fn<() => void>();
    store.subscribe(listener);
    store.setSize({ width: 800, height: 600 });
    store.setSize({ width: 800, height: 600 });
    store.setSize({ width: 0, height: 600 });
    store.setSize({ width: 800, height: Number.NaN });
    expect(store.getState().size).toEqual({ width: 800, height: 600 });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('resets to 100% with no pan, keeping the size', () => {
    const store = createViewStore({ zoom: 3, panX: 9, panY: 9 });
    store.setSize({ width: 800, height: 600 });
    store.reset();
    expect(store.getState()).toEqual({ viewport: DEFAULT_VIEWPORT, size: { width: 800, height: 600 } });
  });

  it('starts at a given viewport', () => {
    expect(createViewStore({ zoom: 0.5, panX: 1, panY: 2 }).getState().viewport).toEqual({
      zoom: 0.5,
      panX: 1,
      panY: 2,
    });
  });
});
