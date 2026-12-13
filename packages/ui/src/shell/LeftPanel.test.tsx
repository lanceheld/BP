// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Workspace } from './Workspace';

const KEY = 'bp.ui.leftPanel';

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const pressed = (id: string) => screen.getByTestId(`panel-toggle-${id}`).getAttribute('aria-pressed');
const panel = () => screen.getByTestId('left-panel');
const stored = () => JSON.parse(window.localStorage.getItem(KEY) ?? 'null');

describe('left panel', () => {
  it('is closed by default with unpressed toggles in order', () => {
    render(<Workspace />);
    expect(panel().hasAttribute('hidden')).toBe(true);
    const group = screen.getByRole('group', { name: 'Panel toggles' });
    const buttons = Array.from(group.querySelectorAll('button'));
    expect(buttons.map((b) => b.getAttribute('aria-label'))).toEqual(['Assets', 'Layers', 'Plugins']);
    for (const b of buttons) {
      expect(b.getAttribute('aria-pressed')).toBe('false');
      expect(b.getAttribute('aria-controls')).toBe('left-panel');
    }
    expect(panel().id).toBe('left-panel');
    expect(screen.queryByTestId('left-panel-resizer')).toBeNull();
    expect(screen.getByRole('toolbar', { name: 'Tools' }).contains(group)).toBe(false);
  });

  it('opens one panel at a time with title and empty state, and closes on second click', () => {
    render(<Workspace />);
    fireEvent.click(screen.getByTestId('panel-toggle-layers'));
    expect(panel().hasAttribute('hidden')).toBe(false);
    expect(screen.getByTestId('left-panel-title').textContent).toBe('Layers');
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('Layers');
    expect(screen.getByTestId('left-panel-empty').textContent).toBe('Layers will appear here.');
    expect(pressed('layers')).toBe('true');

    fireEvent.click(screen.getByTestId('panel-toggle-assets'));
    expect(screen.getByTestId('left-panel-title').textContent).toBe('Assets');
    expect(pressed('assets')).toBe('true');
    expect(pressed('layers')).toBe('false');

    fireEvent.click(screen.getByTestId('panel-toggle-assets'));
    expect(panel().hasAttribute('hidden')).toBe(true);
    expect(pressed('assets')).toBe('false');
  });

  it('resizes by keyboard, clamps, and resets with Enter and double-click', () => {
    render(<Workspace />);
    fireEvent.click(screen.getByTestId('panel-toggle-layers'));
    const sep = screen.getByRole('separator', { name: 'Resize panel' });
    expect(sep.getAttribute('aria-valuenow')).toBe('240');
    expect(sep.getAttribute('aria-valuemin')).toBe('200');
    expect(sep.getAttribute('aria-valuemax')).toBe('400');
    fireEvent.keyDown(sep, { key: 'ArrowRight' });
    expect(sep.getAttribute('aria-valuenow')).toBe('248');
    fireEvent.keyDown(sep, { key: 'ArrowLeft', shiftKey: true });
    expect(sep.getAttribute('aria-valuenow')).toBe('216');
    fireEvent.keyDown(sep, { key: 'Home' });
    expect(sep.getAttribute('aria-valuenow')).toBe('200');
    fireEvent.keyDown(sep, { key: 'ArrowLeft' });
    expect(sep.getAttribute('aria-valuenow')).toBe('200');
    fireEvent.keyDown(sep, { key: 'End' });
    expect(sep.getAttribute('aria-valuenow')).toBe('400');
    expect(panel().style.getPropertyValue('--bp-left-panel-current')).toBe('400px');
    fireEvent.keyDown(sep, { key: 'Enter' });
    expect(sep.getAttribute('aria-valuenow')).toBe('240');
    fireEvent.keyDown(sep, { key: 'End' });
    fireEvent.doubleClick(sep);
    expect(sep.getAttribute('aria-valuenow')).toBe('240');
  });

  it('drags with the pointer, clamped, persisting once at the end', () => {
    render(<Workspace />);
    fireEvent.click(screen.getByTestId('panel-toggle-layers'));
    const sep = screen.getByTestId('left-panel-resizer');
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    fireEvent.pointerDown(sep, { clientX: 240, button: 0, pointerId: 1 });
    fireEvent.pointerMove(sep, { clientX: 340, pointerId: 1 });
    expect(sep.getAttribute('aria-valuenow')).toBe('340');
    fireEvent.pointerMove(sep, { clientX: 5000, pointerId: 1 });
    expect(sep.getAttribute('aria-valuenow')).toBe('400');
    fireEvent.pointerMove(sep, { clientX: -50, pointerId: 1 });
    expect(sep.getAttribute('aria-valuenow')).toBe('200');
    fireEvent.pointerMove(sep, { clientX: 320, pointerId: 1 });
    expect(setItem).not.toHaveBeenCalled();
    fireEvent.pointerUp(sep, { pointerId: 1 });
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(stored()).toEqual({ v: 1, open: 'layers', width: 320 });
  });

  it('persists changes and restores them on mount', () => {
    const first = render(<Workspace />);
    fireEvent.click(screen.getByTestId('panel-toggle-plugins'));
    fireEvent.keyDown(screen.getByTestId('left-panel-resizer'), { key: 'End' });
    expect(stored()).toEqual({ v: 1, open: 'plugins', width: 400 });
    first.unmount();
    render(<Workspace />);
    expect(pressed('plugins')).toBe('true');
    expect(screen.getByTestId('left-panel-resizer').getAttribute('aria-valuenow')).toBe('400');
    fireEvent.click(screen.getByTestId('panel-toggle-plugins'));
    expect(stored()).toEqual({ v: 1, open: null, width: 400 });
  });

  it('falls back to defaults for corrupt storage', () => {
    window.localStorage.setItem(KEY, '{nope');
    render(<Workspace />);
    expect(panel().hasAttribute('hidden')).toBe(true);
    cleanup();
    window.localStorage.setItem(KEY, '{"v":1,"open":"x","width":9999}');
    render(<Workspace />);
    expect(panel().hasAttribute('hidden')).toBe(true);
    fireEvent.click(screen.getByTestId('panel-toggle-assets'));
    expect(screen.getByTestId('left-panel-resizer').getAttribute('aria-valuenow')).toBe('400');
  });

  it('still renders and toggles when storage throws', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    render(<Workspace />);
    fireEvent.click(screen.getByTestId('panel-toggle-layers'));
    expect(pressed('layers')).toBe('true');
    fireEvent.keyDown(screen.getByTestId('left-panel-resizer'), { key: 'ArrowRight' });
    expect(screen.getByTestId('left-panel-resizer').getAttribute('aria-valuenow')).toBe('248');
  });

  it('still renders when window.localStorage itself throws', () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new Error('denied');
    });
    render(<Workspace />);
    fireEvent.click(screen.getByTestId('panel-toggle-layers'));
    expect(pressed('layers')).toBe('true');
  });
});
