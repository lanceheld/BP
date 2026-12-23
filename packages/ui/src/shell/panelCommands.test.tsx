// @vitest-environment jsdom
// The panel commands in the workspace (issue #12, slice 12b; docs/ui/shell-layout.md section 11.8): the focus rule,
// closing mid-drag, and the toggles' tooltips and `aria-keyshortcuts`.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runCommand, type AppCommandId } from '../commands/app-commands';
import { createDocumentRuntime } from '../document/runtime';
import { INTERNAL_ERROR } from '../document/strings';
import { createFakePlatform } from '../testing/fake-platform';
import { Workspace } from './Workspace';

const KEY = 'bp.ui.leftPanel';

beforeEach(() => window.localStorage.clear());
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
  document.body.style.cursor = '';
  document.body.style.userSelect = '';
});

/** A workspace on a runtime's left panel, as `App` renders it. */
function setup() {
  const runtime = createDocumentRuntime(createFakePlatform());
  render(<Workspace leftPanel={runtime.leftPanel} />);
  const run = (id: AppCommandId) => {
    let ran = false;
    act(() => {
      ran = runCommand(id, runtime);
    });
    return ran;
  };
  return { runtime, run };
}

const toggle = (id: string) => screen.getByTestId(`panel-toggle-${id}`);
const panel = () => screen.getByTestId('left-panel');
const resizer = () => screen.getByTestId('left-panel-resizer');
const title = () => screen.getByTestId('left-panel-title').textContent;
const stored = () => JSON.parse(window.localStorage.getItem(KEY) ?? 'null');

describe('panel commands in the workspace', () => {
  it('toggles the same state as the buttons, and persists each run', () => {
    const { run } = setup();
    expect(run('view.panel.layers')).toBe(true);
    expect(panel().hasAttribute('hidden')).toBe(false);
    expect(title()).toBe('Layers');
    expect(toggle('layers').getAttribute('aria-pressed')).toBe('true');
    expect(stored()).toEqual({ v: 1, open: 'layers', width: 240 });

    run('view.panel.assets');
    expect(title()).toBe('Assets');
    expect(toggle('layers').getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(toggle('assets'));
    expect(panel().hasAttribute('hidden')).toBe(true);
    run('view.panel.plugins');
    expect(title()).toBe('Plugins');
    run('view.panel.plugins');
    expect(panel().hasAttribute('hidden')).toBe(true);
    expect(stored()).toEqual({ v: 1, open: null, width: 240 });
  });

  it('does nothing while a dialog is open', () => {
    const { runtime, run } = setup();
    act(() => runtime.dialogs.showError(INTERNAL_ERROR));
    expect(run('view.panel.layers')).toBe(false);
    expect(panel().hasAttribute('hidden')).toBe(true);
  });

  describe('focus (section 11.8.2)', () => {
    it('closing with focus on the resizer moves it to the closed panel’s toggle', () => {
      const { run } = setup();
      run('view.panel.layers');
      resizer().focus();
      expect(document.activeElement).toBe(resizer());

      run('view.panel.layers');

      expect(panel().hasAttribute('hidden')).toBe(true);
      expect(document.activeElement).toBe(toggle('layers'));
    });

    it('closing by a click that leaves focus on the resizer (as WebKit does) moves it to the toggle', () => {
      setup();
      fireEvent.click(toggle('layers'));
      resizer().focus();

      fireEvent.click(toggle('layers')); // jsdom, like WebKit, doesn't focus a clicked button

      expect(document.activeElement).toBe(toggle('layers'));
    });

    it('closing with focus elsewhere leaves it there', () => {
      const { run } = setup();
      const canvas = screen.getByTestId('canvas-area');
      canvas.focus();
      run('view.panel.layers');
      expect(document.activeElement).toBe(canvas);
      run('view.panel.layers');
      expect(document.activeElement).toBe(canvas);

      toggle('plugins').focus();
      run('view.panel.layers');
      run('view.panel.layers');
      expect(document.activeElement).toBe(toggle('plugins'));
    });

    it('switching with focus on the resizer keeps it there, with its value', () => {
      const { run } = setup();
      run('view.panel.layers');
      fireEvent.keyDown(resizer(), { key: 'End' });
      const before = resizer();
      before.focus();

      run('view.panel.assets');

      expect(title()).toBe('Assets');
      expect(resizer()).toBe(before);
      expect(document.activeElement).toBe(before);
      expect(before.getAttribute('aria-valuenow')).toBe('400');

      run('view.panel.assets');
      expect(document.activeElement).toBe(toggle('assets'));
    });

    it('switching when the focused content of the old panel is gone moves focus to the open panel’s toggle', () => {
      const { runtime } = setup();
      act(() => runtime.leftPanel.togglePanel('layers'));
      // Panels have no content of their own yet (#24 and later): stand in for it with a focusable element that
      // goes away with the old panel.
      const content = screen.getByTestId('left-panel-body').appendChild(document.createElement('button'));
      content.focus();

      act(() => {
        runtime.leftPanel.togglePanel('assets');
        content.remove();
      });

      expect(document.activeElement).toBe(toggle('assets'));
    });

    it('closing and reopening before a render leaves focus where it was', () => {
      const { runtime } = setup();
      act(() => runtime.leftPanel.togglePanel('layers'));
      resizer().focus();
      act(() => {
        runtime.leftPanel.togglePanel('layers');
        runtime.leftPanel.togglePanel('layers');
      });
      expect(document.activeElement).toBe(resizer());

      // Nothing is left over for a later close with focus elsewhere.
      const canvas = screen.getByTestId('canvas-area');
      canvas.focus();
      act(() => runtime.leftPanel.togglePanel('layers'));
      expect(document.activeElement).toBe(canvas);
    });

    it('opening never moves focus into the panel', () => {
      const { run } = setup();
      toggle('assets').focus();
      run('view.panel.layers');
      expect(document.activeElement).toBe(toggle('assets'));
    });
  });

  it('closing mid-drag keeps and saves the width, and clears the drag (section 11.8.1)', () => {
    const { run } = setup();
    run('view.panel.layers');
    const sep = resizer();
    fireEvent.pointerDown(sep, { clientX: 240, button: 0, pointerId: 1 });
    fireEvent.pointerMove(sep, { clientX: 300, pointerId: 1 });
    expect(document.body.style.cursor).toBe('col-resize');
    expect(document.body.style.userSelect).toBe('none');

    run('view.panel.layers');

    expect(panel().hasAttribute('hidden')).toBe(true);
    expect(document.body.style.cursor).toBe('');
    expect(document.body.style.userSelect).toBe('');
    expect(stored()).toEqual({ v: 1, open: null, width: 300 });

    fireEvent.pointerUp(sep, { pointerId: 1 }); // the release, on the resizer that is gone
    expect(stored()).toEqual({ v: 1, open: null, width: 300 });
    run('view.panel.layers');
    expect(resizer().getAttribute('aria-valuenow')).toBe('300');
    expect(resizer().hasAttribute('data-dragging')).toBe(false);
  });
});

describe('toggle tooltips and aria-keyshortcuts (section 11.8.5)', () => {
  it.each([
    ['mac', ['Assets (⇧⌘Y)', 'Layers (⌘Y)', 'Plugins'], ['Meta+Shift+Y', 'Meta+Y', null]],
    ['windows', ['Assets (Ctrl+Shift+Y)', 'Layers (Ctrl+Y)', 'Plugins'], ['Control+Shift+Y', 'Control+Y', null]],
    ['linux', ['Assets (Ctrl+Shift+Y)', 'Layers (Ctrl+Y)', 'Plugins'], ['Control+Shift+Y', 'Control+Y', null]],
  ])('on %s', (os, titles, keys) => {
    window.history.replaceState(null, '', `/?os=${os}&home=0`);
    render(<Workspace />);
    const ids = ['assets', 'layers', 'plugins'];
    expect(ids.map((id) => toggle(id).getAttribute('title'))).toEqual(titles);
    expect(ids.map((id) => toggle(id).getAttribute('aria-keyshortcuts'))).toEqual(keys);
    // The accessible names are unchanged.
    for (const name of ['Assets', 'Layers', 'Plugins']) {
      expect(screen.getByRole('button', { name })).toBe(toggle(name.toLowerCase()));
      expect(toggle(name.toLowerCase()).getAttribute('aria-label')).toBe(name);
    }
  });
});
