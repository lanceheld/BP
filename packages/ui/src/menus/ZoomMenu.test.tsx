// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useCallback, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CanvasHandle } from '../canvas/CanvasView';
import { listenForShortcuts } from '../commands/shortcut-listener';
import { createDocumentRuntime, type DocumentRuntime } from '../document/runtime';
import { createFakePlatform } from '../testing/fake-platform';
import { insertArtboard } from '../testing/insert-artboard';
import { installModalDialog } from '../testing/modal-dialog';
import { AppMenu } from './AppMenu';
import { CanvasContextMenu } from './CanvasContextMenu';
import { ZoomMenu } from './ZoomMenu';

const COMMANDS = [
  'view.zoomIn',
  'view.zoomOut',
  'view.zoomFit',
  'view.zoomSelection',
  'view.zoom25',
  'view.zoom50',
  'view.zoom100',
  'view.zoom200',
  'view.zoom400',
];
const PRESETS = ['view.zoom25', 'view.zoom50', 'view.zoom100', 'view.zoom200', 'view.zoom400'];
const button = () => screen.getByTestId('zoom-menu-button');
const field = () => screen.getByTestId<HTMLInputElement>('zoom-readout-input');
const panel = () => screen.getByTestId('zoom-menu-panel');
const row = (command: string) => screen.getByTestId(`zoom-menu-item-${command}`);
const key = (element: Element, k: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(element, { key: k, ...init });
const clickOpen = () => fireEvent.click(button(), { detail: 1 });
const zoom = () => runtime.view.getState().viewport.zoom;

let runtime: DocumentRuntime;
let onOpenChange: ReturnType<typeof vi.fn<(open: boolean) => void>>;

/** The zoom dropdown, the hamburger and the context menu, wired as `App` does (one open-ref each). */
function Harness({ withOthers }: { withOthers: boolean }) {
  const open = useRef({ zoom: false, app: false, context: false });
  const canvas = useRef<CanvasHandle>({ isReady: () => true, hitAt: () => null, selectionBox: () => null });
  const isMenuOpen = useCallback(() => open.current.zoom || open.current.app || open.current.context, []);
  const onZoom = useCallback((value: boolean) => {
    open.current.zoom = value;
    onOpenChange(value);
  }, []);
  const onApp = useCallback((value: boolean) => void (open.current.app = value), []);
  const onContext = useCallback((value: boolean) => void (open.current.context = value), []);
  return (
    <>
      {withOthers && <AppMenu runtime={runtime} os="windows" desktop={false} onOpenChange={onApp} />}
      <ZoomMenu runtime={runtime} os="windows" desktop={false} onOpenChange={onZoom} />
      <main tabIndex={0} aria-label="Canvas">
        {withOthers && (
          <CanvasContextMenu
            runtime={runtime}
            os="windows"
            desktop={false}
            canvas={canvas}
            isMenuOpen={isMenuOpen}
            onOpenChange={onContext}
          />
        )}
      </main>
    </>
  );
}

function mount(withOthers = false) {
  runtime = createDocumentRuntime(createFakePlatform());
  onOpenChange = vi.fn<(open: boolean) => void>();
  return render(<Harness withOthers={withOthers} />);
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the readout button', () => {
  it('is a menu button that follows the zoom and is not disabled', () => {
    mount();
    expect(button().getAttribute('aria-haspopup')).toBe('menu');
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(button().hasAttribute('aria-controls')).toBe(false);
    expect(button().hasAttribute('aria-disabled')).toBe(false);
    expect(button().getAttribute('aria-label')).toBe('Zoom menu, 100%');
    act(() => runtime.view.setViewport({ zoom: 2 / 3, panX: 0, panY: 0 }));
    expect(field().value).toBe('67%');
    expect(button().getAttribute('aria-label')).toBe('Zoom menu, 67%');
    expect(button().querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('opens on a click, with the panel focused and nothing highlighted, and a second click closes', () => {
    mount();
    clickOpen();
    expect(button().getAttribute('aria-expanded')).toBe('true');
    expect(button().getAttribute('aria-controls')).toBe(panel().id);
    expect(document.activeElement).toBe(panel());
    expect(document.querySelector('[data-active]')).toBeNull();
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    clickOpen();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it.each([
    ['Enter', 'view.zoomIn'],
    [' ', 'view.zoomIn'],
    ['ArrowDown', 'view.zoomIn'],
    ['ArrowUp', 'view.zoom400'],
  ])('%s on the button opens and focuses the right row', (k, first) => {
    mount();
    button().focus();
    key(button(), k);
    expect(document.activeElement).toBe(row(first));
  });

  it('does not open from a held key, nor with a modifier', () => {
    mount();
    key(button(), 'Enter', { repeat: true });
    key(button(), 'ArrowDown', { ctrlKey: true });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('the panel', () => {
  it('has the roles, names and test ids of the spec, in order, with separators between the groups', () => {
    mount();
    clickOpen();
    const root = panel();
    expect(root.getAttribute('role')).toBe('menu');
    expect(root.getAttribute('aria-label')).toBe('Zoom');
    expect(root.getAttribute('aria-orientation')).toBe('vertical');
    expect(root.getAttribute('tabindex')).toBe('-1');
    expect(root.parentElement).toBe(document.body);
    expect([...root.children].map((c) => c.getAttribute('data-testid') ?? c.getAttribute('role'))).toEqual([
      ...COMMANDS.slice(0, 2).map((c) => `zoom-menu-item-${c}`),
      'separator',
      ...COMMANDS.slice(2, 4).map((c) => `zoom-menu-item-${c}`),
      'separator',
      ...COMMANDS.slice(4).map((c) => `zoom-menu-item-${c}`),
    ]);
    const labels = [...root.querySelectorAll('[role^=menuitem]')].map(
      (r) => r.querySelector('.bp-menu-label')?.textContent,
    );
    expect(labels).toEqual([
      'Zoom In',
      'Zoom Out',
      'Zoom to Fit',
      'Zoom to Selection',
      '25%',
      '50%',
      '100%',
      '200%',
      '400%',
    ]);
    for (const command of PRESETS) {
      expect(row(command).getAttribute('role')).toBe('menuitemradio');
    }
    for (const command of COMMANDS.slice(0, 4)) {
      expect(row(command).getAttribute('role')).toBe('menuitem');
    }
    expect(root.getAttribute('data-checkable')).toBe('true');
    expect(root.querySelectorAll('.bp-menu-check')).toHaveLength(9);
    expect(row('view.zoomIn').getAttribute('aria-keyshortcuts')).toBe('Control+=');
    expect(row('view.zoom100').getAttribute('aria-keyshortcuts')).toBe('Control+1');
    expect(row('view.zoom25').hasAttribute('aria-keyshortcuts')).toBe(false);
    expect(row('view.zoom100').querySelector('.bp-menu-shortcut')?.textContent).toBe('Ctrl+1');
    expect(row('view.zoom100').querySelector('.bp-menu-shortcut')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('is placed under the app bar, from the button left edge', () => {
    mount();
    document.body.insertAdjacentHTML('afterbegin', '<header></header>');
    clickOpen();
    expect(panel().style.top).toBe('0px');
    expect(panel().style.left).toBe('8px'); // jsdom has no layout: the button is at 0, and the window edge keeps 8px
  });

  it('checks the preset equal to the zoom, and only that one', () => {
    mount();
    const checkedRows = () =>
      [...panel().querySelectorAll('[aria-checked=true]')].map((r) => r.getAttribute('data-testid'));
    clickOpen();
    expect(checkedRows()).toEqual(['zoom-menu-item-view.zoom100']);
    expect(row('view.zoom200').getAttribute('aria-checked')).toBe('false');
    act(() => runtime.view.setViewport({ zoom: 4, panX: 0, panY: 0 }));
    expect(checkedRows()).toEqual(['zoom-menu-item-view.zoom400']);
    act(() => runtime.view.setViewport({ zoom: 0.3333, panX: 0, panY: 0 }));
    expect(checkedRows()).toEqual([]);
  });

  it('disables the rows that do not apply, keeps them reachable, and a click on one does nothing and keeps it open', () => {
    mount();
    runtime.view.setViewport({ zoom: 64, panX: 0, panY: 0 });
    clickOpen();
    expect(row('view.zoomIn').getAttribute('aria-disabled')).toBe('true');
    expect(row('view.zoomFit').getAttribute('aria-disabled')).toBe('true'); // an empty page
    expect(row('view.zoomSelection').getAttribute('aria-disabled')).toBe('true');
    expect(row('view.zoomOut').hasAttribute('aria-disabled')).toBe(false);
    for (const command of PRESETS) {
      expect(row(command).hasAttribute('aria-disabled')).toBe(false);
    }
    fireEvent.click(row('view.zoomIn'), { detail: 1 });
    expect(screen.queryByRole('menu')).not.toBeNull();
    expect(zoom()).toBe(64);
    key(panel(), 'ArrowDown'); // Zoom In is reachable
    expect(document.activeElement).toBe(row('view.zoomIn'));
    key(row('view.zoomIn'), 'Enter');
    expect(screen.queryByRole('menu')).not.toBeNull();
    act(() => runtime.view.setViewport({ zoom: 0.025, panX: 0, panY: 0 }));
    expect(row('view.zoomOut').getAttribute('aria-disabled')).toBe('true');
  });

  it('enables Zoom to Fit and Zoom to Selection once there is something', () => {
    mount();
    clickOpen();
    act(() => insertArtboard(runtime.editor)); // selects it
    expect(row('view.zoomFit').hasAttribute('aria-disabled')).toBe(false);
    expect(row('view.zoomSelection').hasAttribute('aria-disabled')).toBe(false);
    act(() => runtime.editor.setSelection({ ids: [] }));
    expect(row('view.zoomSelection').getAttribute('aria-disabled')).toBe('true');
  });
});

describe('choosing a row', () => {
  it('a click runs the command, closes, and (opened by pointer) focuses the canvas area', () => {
    mount();
    runtime.view.setSize({ width: 1000, height: 600 });
    clickOpen();
    fireEvent.click(row('view.zoom200'), { detail: 1 });
    expect(zoom()).toBe(2);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('main'));
    expect(field().value).toBe('200%');
  });

  it('by keyboard, runs the command and leaves focus on the button', () => {
    mount();
    button().focus();
    key(button(), 'Enter'); // Zoom In, focused
    key(document.activeElement as Element, 'Enter');
    expect(zoom()).toBe(1.5);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button());
    expect(button().getAttribute('aria-label')).toBe('Zoom menu, 150%');
  });

  it('press, drag and release on another row runs that row', () => {
    mount();
    clickOpen();
    fireEvent.pointerDown(row('view.zoom50'), { button: 0 });
    fireEvent.pointerUp(row('view.zoom400'));
    expect(zoom()).toBe(4);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('Space also runs a row, and Left and Right do nothing', () => {
    mount();
    button().focus();
    key(button(), 'ArrowUp'); // 400%
    key(row('view.zoom400'), 'ArrowLeft');
    key(row('view.zoom400'), 'ArrowRight');
    expect(screen.queryByRole('menu')).not.toBeNull();
    expect(document.activeElement).toBe(row('view.zoom400'));
    key(row('view.zoom400'), ' ');
    expect(zoom()).toBe(4);
  });

  it('wraps with the arrow keys over every row, and Home and End go to the ends', () => {
    mount();
    button().focus();
    key(button(), 'Enter');
    key(document.activeElement as Element, 'ArrowUp');
    expect(document.activeElement).toBe(row('view.zoom400'));
    key(document.activeElement as Element, 'ArrowDown');
    expect(document.activeElement).toBe(row('view.zoomIn'));
    key(document.activeElement as Element, 'End');
    expect(document.activeElement).toBe(row('view.zoom400'));
    key(document.activeElement as Element, 'Home');
    expect(document.activeElement).toBe(row('view.zoomIn'));
    key(document.activeElement as Element, 'ArrowDown');
    key(document.activeElement as Element, 'ArrowDown');
    expect(document.activeElement).toBe(row('view.zoomFit'));
  });

  it('typeahead finds a row by its label', () => {
    mount();
    button().focus();
    key(button(), 'Enter');
    key(document.activeElement as Element, 'z');
    key(document.activeElement as Element, 'o');
    key(document.activeElement as Element, 'o');
    key(document.activeElement as Element, 'm');
    key(document.activeElement as Element, ' ');
    key(document.activeElement as Element, 'o');
    expect(document.activeElement).toBe(row('view.zoomOut'));
  });
});

describe('closing', () => {
  it('Escape closes and focuses the button', () => {
    mount();
    button().focus();
    key(button(), 'Enter');
    key(document.activeElement as Element, 'Escape');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button());
  });

  it('Escape on the button while it is open also closes', () => {
    mount();
    clickOpen();
    button().focus();
    key(button(), 'Escape');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('Tab closes, focuses the button and is left to the browser', () => {
    mount();
    button().focus();
    key(button(), 'Enter');
    const notPrevented = key(document.activeElement as Element, 'Tab');
    expect(notPrevented).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button());
    key(button(), 'Enter');
    key(document.activeElement as Element, 'Tab', { shiftKey: true });
    expect(document.activeElement).toBe(button());
  });

  it('a click elsewhere closes it, moves no focus, and swallows that click', () => {
    mount();
    clickOpen();
    const main = screen.getByRole('main');
    const seen = vi.fn<() => void>();
    main.addEventListener('pointerdown', seen);
    main.addEventListener('click', seen);
    expect(fireEvent.pointerDown(main)).toBe(false);
    fireEvent.click(main, { detail: 1 });
    expect(seen).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.pointerDown(main);
    fireEvent.click(main, { detail: 1 });
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it('an outside click does not change the selection', () => {
    mount();
    insertArtboard(runtime.editor);
    clickOpen();
    const before = runtime.editor.getState().selection;
    fireEvent.pointerDown(screen.getByRole('main'));
    expect(runtime.editor.getState().selection).toBe(before);
  });

  it.each<[string, () => void]>([
    ['window blur', () => fireEvent.blur(window)],
    ['a resize', () => fireEvent(window, new Event('resize'))],
  ])('%s closes it', (_label, trigger) => {
    mount();
    clickOpen();
    act(trigger);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('a dialog opening closes it without moving focus', () => {
    const restore = installModalDialog();
    mount();
    clickOpen();
    screen.getByRole('main').focus();
    act(() => runtime.dialogs.showError({ title: 't', message: 'm', workState: 'w' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('main'));
    restore();
  });

  it('a wheel over the canvas closes it, and one over the panel does not', () => {
    mount();
    clickOpen();
    fireEvent.wheel(panel());
    expect(screen.queryByRole('menu')).not.toBeNull();
    fireEvent.wheel(screen.getByRole('main'));
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('with the hamburger and the context menu', () => {
  it('opening the hamburger by a click only closes the dropdown, and the next click opens it', () => {
    mount(true);
    clickOpen();
    const menuButton = screen.getByTestId('app-menu-button');
    expect(fireEvent.pointerDown(menuButton)).toBe(false);
    fireEvent.click(menuButton, { detail: 1 });
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.pointerDown(menuButton);
    fireEvent.click(menuButton, { detail: 1 });
    expect(screen.getByTestId('app-menu-panel-root')).toBeTruthy();
    expect(screen.queryByTestId('zoom-menu-panel')).toBeNull();
  });

  it('a click on the readout with the hamburger open only closes the hamburger', () => {
    mount(true);
    fireEvent.click(screen.getByTestId('app-menu-button'), { detail: 1 });
    expect(fireEvent.pointerDown(button())).toBe(false);
    fireEvent.click(button(), { detail: 1 });
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.pointerDown(button());
    clickOpen();
    expect(screen.queryByTestId('app-menu-panel-root')).toBeNull();
    expect(panel()).toBeTruthy();
  });

  it('F10 closes the dropdown and opens the hamburger on its first row', () => {
    mount(true);
    button().focus();
    key(button(), 'Enter');
    fireEvent.keyDown(window, { key: 'F10' });
    expect(screen.queryByTestId('zoom-menu-panel')).toBeNull();
    expect(screen.getByTestId('app-menu-panel-root')).toBeTruthy();
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it('a right-click on the canvas with the dropdown open only closes it', () => {
    mount(true);
    clickOpen();
    const main = screen.getByRole('main');
    fireEvent.pointerDown(main, { button: 2 });
    fireEvent.contextMenu(main, { clientX: 300, clientY: 300 });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('the context menu key does not open it over the dropdown', () => {
    mount(true);
    button().focus();
    key(button(), 'Enter');
    fireEvent.keyDown(document.activeElement as Element, { key: 'F10', shiftKey: true });
    expect(screen.queryByTestId('context-menu-panel-root')).toBeNull();
    expect(screen.getAllByRole('menu')).toHaveLength(1);
  });
});

describe('the zoom keys and the page shortcuts', () => {
  it('do nothing while the dropdown is open, and work again once it is closed', () => {
    mount();
    const run = vi.fn<(id: string) => void>();
    let isOpen = false;
    onOpenChange.mockImplementation((open: boolean) => {
      isOpen = open;
    });
    const stop = listenForShortcuts(window, {
      os: 'windows',
      run: (id) => {
        run(id);
        return true;
      },
      menuOpen: () => isOpen,
      dialogOpen: () => false,
    });
    clickOpen();
    fireEvent.keyDown(document.activeElement as Element, { key: '2', code: 'Digit2', ctrlKey: true, bubbles: true });
    expect(run).not.toHaveBeenCalled();
    fireEvent.keyDown(document.activeElement as Element, { key: 'Escape' });
    fireEvent.keyDown(window, { key: '2', code: 'Digit2', ctrlKey: true });
    expect(run).toHaveBeenCalledWith('view.zoom200');
    stop();
  });
});
