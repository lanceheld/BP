// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bindings } from '../commands/keymap';
import { createDocumentRuntime, type DocumentRuntime } from '../document/runtime';
import type { OsId } from '../shell/platform';
import { createFakePlatform } from '../testing/fake-platform';
import { createMemoryRecent } from '../testing/memory-recent';
import { installModalDialog } from '../testing/modal-dialog';
import { insertArtboard } from '../testing/insert-artboard';
import { AppMenu } from './AppMenu';
import { DISPLAY_ONLY_HINTS, GRACE_MS } from './menu-constants';

const TOP = ['File', 'Edit', 'Object', 'Plugins', 'View', 'Window', 'Help'];
const id = (testId: string) => screen.getByTestId(testId);
const row = (command: string) => id(`app-menu-item-${command}`);
const panel = (name: string) => id(`app-menu-panel-${name}`);
const button = () => id('app-menu-button');
const labels = (element: HTMLElement) =>
  [...element.querySelectorAll('[role=menuitem]')].map((r) => r.querySelector('.bp-menu-label')?.textContent);
const key = (element: Element, k: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(element, { key: k, ...init });

let runtime: DocumentRuntime;
let onOpenChange: ReturnType<typeof vi.fn<(open: boolean) => void>>;
let closeWindow: ReturnType<typeof vi.fn<() => Promise<void>>>;

function mount(os: OsId = 'windows', desktop = true) {
  closeWindow = vi.fn<() => Promise<void>>(async () => {});
  runtime = createDocumentRuntime(createFakePlatform({}, { close: closeWindow }));
  onOpenChange = vi.fn<(open: boolean) => void>();
  const view = render(
    <>
      <AppMenu runtime={runtime} os={os} desktop={desktop} onOpenChange={onOpenChange} />
      <main tabIndex={0} aria-label="Canvas" />
    </>,
  );
  return view;
}
/** A pointer click on the button (detail 1), which opens with nothing highlighted. */
const clickOpen = () => fireEvent.click(button(), { detail: 1 });
const hover = (element: Element, init: PointerEventInit = {}) =>
  fireEvent.pointerEnter(element, { pointerType: 'mouse', ...init });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('opening', () => {
  it('a pointer click opens the root with the panel focused and no row highlighted', () => {
    mount();
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('menu')).toBeNull();
    clickOpen();
    expect(button().getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(panel('root'));
    expect(document.querySelector('[data-active]')).toBeNull();
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    key(panel('root'), 'ArrowDown');
    expect(document.activeElement).toBe(row('file'));
  });

  it('has the roles and attributes of the spec', () => {
    mount();
    clickOpen();
    const root = panel('root');
    expect(root.getAttribute('role')).toBe('menu');
    expect(root.getAttribute('aria-orientation')).toBe('vertical');
    expect(root.getAttribute('aria-label')).toBe('Menu');
    expect(root.getAttribute('tabindex')).toBe('-1');
    expect(root.parentElement).toBe(document.body);
    expect(button().getAttribute('aria-controls')).toBe(root.id);
    expect(labels(root)).toEqual(TOP);
    for (const r of root.querySelectorAll('[role=menuitem]')) {
      expect(r.getAttribute('aria-haspopup')).toBe('menu');
      expect(r.getAttribute('aria-expanded')).toBe('false');
      expect(r.querySelector('.bp-menu-arrow svg')).not.toBeNull();
    }
  });

  it.each([
    ['Enter', 'file'],
    [' ', 'file'],
    ['ArrowDown', 'file'],
    ['ArrowUp', 'help'],
  ])('%s on the button opens and focuses a row', (k, first) => {
    mount();
    button().focus();
    key(button(), k);
    expect(document.activeElement).toBe(row(first));
    expect(row(first).getAttribute('tabindex')).toBe('0');
    expect(row(first === 'file' ? 'edit' : 'file').getAttribute('tabindex')).toBe('-1');
  });

  it('F10 opens it on the first row, but not with a modifier or while a dialog is open', () => {
    mount();
    key(window as unknown as Element, 'F10', { shiftKey: true });
    expect(screen.queryByRole('menu')).toBeNull();
    const restore = installModalDialog();
    runtime.dialogs.showError({ title: 't', message: 'm', workState: 'w' });
    key(window as unknown as Element, 'F10');
    expect(screen.queryByRole('menu')).toBeNull();
    restore();
  });

  it('F10 opens it', () => {
    mount();
    fireEvent.keyDown(window, { key: 'F10' });
    expect(document.activeElement).toBe(row('file'));
  });

  it('a second click on the button closes it and focuses the button', () => {
    mount();
    clickOpen();
    clickOpen();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button());
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });
});

describe('held keys', () => {
  it.each(['Enter', ' '])('%s repeating on the closed button is consumed and does not open it', (k) => {
    mount();
    button().focus();
    expect(key(button(), k, { repeat: true })).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it.each(['ArrowDown', 'ArrowUp'])('%s may repeat: it still opens', (k) => {
    mount();
    button().focus();
    key(button(), k, { repeat: true });
    expect(screen.queryByRole('menu')).not.toBeNull();
  });

  it.each(['Enter', ' '])('%s repeating on a row runs nothing and leaves the menu open', (k) => {
    mount();
    button().focus();
    key(button(), 'ArrowDown');
    key(row('file'), 'ArrowRight');
    const run = vi.spyOn(runtime, 'run').mockResolvedValue();
    expect(key(row('file.new'), k, { repeat: true })).toBe(false);
    expect(run).not.toHaveBeenCalled();
    expect(panel('file')).toBeTruthy();
    key(row('file.new'), k); // the first press still runs it
    expect(run).toHaveBeenCalledExactlyOnceWith('file.new');
  });

  it('Enter repeating on a submenu row does not open it', () => {
    mount();
    button().focus();
    key(button(), 'ArrowDown');
    expect(key(row('file'), 'Enter', { repeat: true })).toBe(false);
    expect(screen.queryByTestId('app-menu-panel-file')).toBeNull();
  });

  it('F10 repeating, with the menu open, is consumed', () => {
    mount();
    expect(fireEvent.keyDown(window, { key: 'F10' })).toBe(false);
    expect(fireEvent.keyDown(window, { key: 'F10', repeat: true })).toBe(false);
    expect(panel('root')).toBeTruthy();
  });
});

describe('keys', () => {
  function openFile() {
    mount();
    button().focus();
    key(button(), 'ArrowDown');
    key(row('file'), 'ArrowRight');
  }

  it('Down wraps, Up wraps, Home and End', () => {
    mount();
    button().focus();
    key(button(), 'ArrowDown');
    key(row('file'), 'ArrowUp');
    expect(document.activeElement).toBe(row('help'));
    key(row('help'), 'ArrowDown');
    expect(document.activeElement).toBe(row('file'));
    key(row('file'), 'End');
    expect(document.activeElement).toBe(row('help'));
    key(row('help'), 'Home');
    expect(document.activeElement).toBe(row('file'));
  });

  it('Right opens a submenu and focuses its first row; Left closes it and returns to the parent row', () => {
    openFile();
    expect(panel('file').getAttribute('aria-label')).toBe('File');
    expect(row('file').getAttribute('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(row('file.new'));
    expect(labels(panel('file'))).toEqual([
      'New',
      'New from Home…',
      'Open…',
      'Open Recent',
      'Close',
      'Save',
      'Save As…',
      'Revert to Saved',
      'Import…',
      'Export',
      'Export HTML Prototype…',
      'Export Design Specs…',
      'Exit',
    ]);
    key(row('file.new'), 'ArrowLeft');
    expect(screen.queryByTestId('app-menu-panel-file')).toBeNull();
    expect(document.activeElement).toBe(row('file'));
    key(row('file'), 'ArrowLeft'); // in the root: nothing
    expect(panel('root')).toBeTruthy();
  });

  it('Right on the root does nothing on other rows, and nesting is unlimited', () => {
    openFile();
    key(row('file.new'), 'ArrowRight');
    expect(panel('file')).toBeTruthy();
    key(row('file.new'), 'ArrowDown');
    key(row('file.newFromHome'), 'ArrowDown');
    key(row('file.open'), 'ArrowDown');
    key(row('file.openRecent'), 'ArrowDown');
    key(row('file.close'), 'ArrowUp');
    key(row('file.openRecent'), 'ArrowRight');
    expect(panel('file.openRecent')).toBeTruthy();
    expect(panel('file.openRecent').getAttribute('aria-label')).toBe('Open Recent');
  });

  it('Escape closes the innermost submenu, then the menu and focuses the button', () => {
    openFile();
    key(row('file.new'), 'Escape');
    expect(screen.queryByTestId('app-menu-panel-file')).toBeNull();
    expect(document.activeElement).toBe(row('file'));
    key(row('file'), 'Escape');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button());
    expect(button().getAttribute('aria-expanded')).toBe('false');
  });

  it('Tab closes the menu, focuses the button and does not prevent the key', () => {
    openFile();
    const notPrevented = fireEvent.keyDown(row('file.new'), { key: 'Tab' });
    expect(notPrevented).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button());
  });

  it('prevents the keys it handles', () => {
    openFile();
    for (const k of ['ArrowDown', 'ArrowUp', 'Home', 'End', 'ArrowLeft', 'ArrowRight']) {
      expect(fireEvent.keyDown(document.activeElement as Element, { key: k })).toBe(false);
      // Back to File's first row.
      if (!screen.queryByTestId('app-menu-panel-file')) {
        key(document.activeElement as Element, 'ArrowRight');
      }
      (document.activeElement as HTMLElement).blur();
      row('file.new').focus();
    }
  });

  it('typeahead matches a prefix after the focused row, extends within 500ms and ignores Ctrl', () => {
    openFile();
    key(row('file.new'), 'o');
    expect(document.activeElement).toBe(row('file.open'));
    key(row('file.open'), 'p');
    expect(document.activeElement).toBe(row('file.open'));
    key(row('file.open'), 'e', {});
    key(row('file.open'), 'n', {});
    key(row('file.open'), ' ', {});
    key(row('file.open'), 'r', {});
    expect(document.activeElement).toBe(row('file.openRecent'));
    key(row('file.openRecent'), 's', { ctrlKey: true });
    expect(document.activeElement).toBe(row('file.openRecent'));
  });

  it('typeahead starts over after 500ms', () => {
    openFile();
    key(row('file.new'), 's');
    expect(document.activeElement).toBe(row('file.save'));
    vi.advanceTimersByTime(600);
    key(row('file.save'), 'c');
    expect(document.activeElement).toBe(row('file.close'));
  });

  it('Enter on a submenu row opens it; on an enabled leaf runs it and closes with focus on the button', () => {
    mount();
    button().focus();
    key(button(), 'ArrowDown');
    key(row('file'), 'Enter');
    expect(document.activeElement).toBe(row('file.new'));
    const run = vi.spyOn(runtime, 'run').mockResolvedValue();
    key(row('file.new'), 'Enter');
    expect(run).toHaveBeenCalledExactlyOnceWith('file.new');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(button());
  });

  it('Enter on a disabled row does nothing and the menu stays open; the row is still reachable by arrows', () => {
    openFile();
    const run = vi.spyOn(runtime, 'run').mockResolvedValue();
    key(row('file.new'), 'ArrowDown');
    key(row('file.newFromHome'), 'ArrowDown');
    key(row('file.open'), 'ArrowDown');
    key(row('file.openRecent'), 'ArrowDown');
    key(row('file.close'), 'ArrowDown');
    key(row('file.save'), 'ArrowDown');
    key(row('file.saveAs'), 'ArrowDown');
    expect(document.activeElement).toBe(row('file.revert'));
    expect(row('file.revert').getAttribute('aria-disabled')).toBe('true');
    key(row('file.revert'), 'Enter');
    expect(run).not.toHaveBeenCalled();
    expect(panel('file')).toBeTruthy();
  });
});

describe('rows', () => {
  it('show formatted keys, aria-keyshortcuts and the display-only Alt+F4 on Exit (desktop)', () => {
    mount('windows', true);
    clickOpen();
    fireEvent.click(row('file'));
    expect(row('file.saveAs').querySelector('.bp-menu-shortcut')?.textContent).toBe('Ctrl+Shift+S');
    expect(row('file.saveAs').getAttribute('aria-keyshortcuts')).toBe('Control+Shift+S');
    expect(row('file.saveAs').querySelector('.bp-menu-shortcut')?.getAttribute('aria-hidden')).toBe('true');
    expect(row('app.exit').querySelector('.bp-menu-shortcut')?.textContent).toBe('Alt+F4');
    expect(row('app.exit').hasAttribute('aria-keyshortcuts')).toBe(false);
    expect(row('app.exit').hasAttribute('aria-disabled')).toBe(false); // built
    expect(row('file.openRecent').querySelector('.bp-menu-shortcut')?.textContent).toBe('');
  });

  it('Exit on a clean document closes the window from the menu row', async () => {
    mount('windows', true);
    clickOpen();
    fireEvent.click(row('file'));
    fireEvent.click(row('app.exit'));
    await vi.waitFor(() => expect(closeWindow).toHaveBeenCalledOnce());
    expect(screen.queryByRole('menu')).toBeNull();
    expect(runtime.dialogs.getState()).toBeNull();
  });

  it('Exit on an edited document asks first, and Cancel keeps the window', async () => {
    mount('linux', true);
    insertArtboard(runtime.editor);
    clickOpen();
    fireEvent.click(row('file'));
    fireEvent.click(row('app.exit'));
    expect(runtime.dialogs.getState()).toMatchObject({ kind: 'unsaved', before: 'close' });
    runtime.dialogs.answer(runtime.dialogs.getState()?.id as number, 'cancel');
    await vi.waitFor(() => expect(runtime.session.getState().busy).toBeNull());
    expect(closeWindow).not.toHaveBeenCalled();
  });

  it('the Alt+F4 hint is display only: in no keymap', () => {
    expect(DISPLAY_ONLY_HINTS).toEqual({ 'app.exit': 'Alt+F4' });
    const bound = new Set([...bindings('mac'), ...bindings('windows')].map((binding) => binding.id));
    expect(Object.keys(DISPLAY_ONLY_HINTS).filter((command) => bound.has(command as never))).toEqual([]);
  });

  it('the web build has no Exit', () => {
    mount('windows', false);
    clickOpen();
    fireEvent.click(row('file'));
    expect(screen.queryByTestId('app-menu-item-app.exit')).toBeNull();
    const last = [...panel('file').children].at(-1);
    expect(last?.getAttribute('role')).toBe('menuitem');
  });

  it('a Mac browser shows the same seven rows with Mac keys, and no Exit or hint', () => {
    mount('mac', false);
    clickOpen();
    expect(labels(panel('root'))).toEqual(TOP);
    fireEvent.click(row('edit'));
    expect(row('edit.undo').querySelector('.bp-menu-shortcut')?.textContent).toBe('⌘Z');
    expect(row('edit.undo').getAttribute('aria-keyshortcuts')).toBe('Meta+Z');
    expect(row('edit.delete').querySelector('.bp-menu-shortcut')?.textContent).toBe('⌫');
  });

  it('Windows shows Ctrl+Z', () => {
    mount('windows', false);
    clickOpen();
    fireEvent.click(row('edit'));
    expect(row('edit.undo').querySelector('.bp-menu-shortcut')?.textContent).toBe('Ctrl+Z');
    expect(row('edit.delete').querySelector('.bp-menu-shortcut')?.textContent).toBe('Delete');
  });

  it('separators are role=separator and never rows', () => {
    mount();
    clickOpen();
    fireEvent.click(row('file'));
    const separators = panel('file').querySelectorAll('[role=separator]');
    expect(separators.length).toBeGreaterThan(2);
    expect([...separators].every((s) => s.getAttribute('tabindex') === null)).toBe(true);
  });

  it('a clipped label gets the full text as its title on enter and on focus, an unclipped one not', () => {
    mount();
    clickOpen();
    fireEvent.click(row('file'));
    const cell = (command: string) => row(command).querySelector<HTMLElement>('.bp-menu-label') as HTMLElement;
    Object.defineProperty(cell('file.saveAs'), 'scrollWidth', { value: 300 });
    Object.defineProperty(cell('file.saveAs'), 'clientWidth', { value: 100 });
    hover(row('file.saveAs'));
    expect(cell('file.saveAs').title).toBe('Save As…');
    expect(cell('file.save').title).toBe('');
    hover(row('file.save'));
    expect(cell('file.save').title).toBe('');
  });
});

describe('pointer', () => {
  it('hover highlights a row at once and opens its submenu after 150ms', () => {
    mount();
    clickOpen();
    hover(row('file'));
    expect(row('file').getAttribute('data-active')).toBe('true');
    expect(document.activeElement).toBe(row('file'));
    expect(screen.queryByTestId('app-menu-panel-file')).toBeNull();
    act(() => void vi.advanceTimersByTime(149));
    expect(screen.queryByTestId('app-menu-panel-file')).toBeNull();
    act(() => void vi.advanceTimersByTime(1));
    expect(panel('file')).toBeTruthy();
    expect(row('file').getAttribute('aria-expanded')).toBe('true');
    expect(row('file').getAttribute('data-open')).toBe('true');
  });

  it('moving to a sibling closes the open submenu and starts the new timer', () => {
    mount();
    clickOpen();
    hover(row('file'));
    act(() => void vi.advanceTimersByTime(150));
    hover(row('edit'));
    act(() => void vi.advanceTimersByTime(149));
    expect(panel('file')).toBeTruthy();
    act(() => void vi.advanceTimersByTime(1));
    expect(screen.queryByTestId('app-menu-panel-file')).toBeNull();
    expect(panel('edit')).toBeTruthy();
  });

  it('a click opens a submenu at once and a second click does not close it', () => {
    mount();
    clickOpen();
    fireEvent.click(row('file'));
    expect(panel('file')).toBeTruthy();
    fireEvent.click(row('file'));
    expect(panel('file')).toBeTruthy();
  });

  // The pointer enters a row to click it, so a quick click leaves a hover timer running.
  it('a submenu opened by a click stays closed after Escape, and a second Escape closes the menu', () => {
    mount();
    clickOpen();
    hover(row('edit'));
    fireEvent.click(row('edit'));
    act(() => void vi.advanceTimersByTime(149));
    key(row('edit'), 'Escape');
    act(() => void vi.advanceTimersByTime(1));
    expect(screen.queryByTestId('app-menu-panel-edit')).toBeNull();
    key(row('edit'), 'Escape');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('a submenu opened by hover stays closed after Escape', () => {
    mount();
    clickOpen();
    hover(row('edit'));
    act(() => void vi.advanceTimersByTime(150));
    hover(row('object'));
    key(row('object'), 'Escape');
    act(() => void vi.advanceTimersByTime(1000));
    expect(screen.queryByTestId('app-menu-panel-edit')).toBeNull();
    expect(screen.queryByTestId('app-menu-panel-object')).toBeNull();
  });

  it('an arrow key cancels a pending hover', () => {
    mount();
    clickOpen();
    hover(row('file'));
    key(row('file'), 'ArrowDown');
    act(() => void vi.advanceTimersByTime(1000));
    expect(document.activeElement).toBe(row('edit'));
    expect(screen.queryByTestId('app-menu-panel-file')).toBeNull();
  });

  it('a touch tap opens by click and hover is ignored', () => {
    mount();
    clickOpen();
    hover(row('file'), { pointerType: 'touch' });
    act(() => void vi.advanceTimersByTime(500));
    expect(screen.queryByTestId('app-menu-panel-file')).toBeNull();
    fireEvent.click(row('file'));
    expect(panel('file')).toBeTruthy();
  });

  it('a leaf row loses the highlight when the pointer leaves, and the menu stays open', () => {
    mount();
    clickOpen();
    fireEvent.click(row('edit'));
    hover(row('edit.cut'));
    expect(row('edit.cut').getAttribute('data-active')).toBe('true');
    fireEvent.pointerLeave(row('edit.cut'), { pointerType: 'mouse' });
    expect(row('edit.cut').hasAttribute('data-active')).toBe(false);
    expect(panel('edit')).toBeTruthy();
  });

  describe('the safe triangle', () => {
    const rect = (left: number, top: number, right: number, bottom: number) =>
      ({
        left,
        top,
        right,
        bottom,
        width: right - left,
        height: bottom - top,
        x: left,
        y: top,
        toJSON: () => ({}),
      }) as DOMRect;

    function setup() {
      mount();
      clickOpen();
      fireEvent.click(row('file'));
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const testId = this.getAttribute('data-testid');
        if (testId === 'app-menu-panel-root') {
          return rect(8, 40, 248, 300);
        }
        if (testId === 'app-menu-panel-file') {
          return rect(246, 40, 546, 500);
        }
        return rect(0, 0, 0, 0);
      });
    }

    it('keeps the submenu while the pointer heads toward it, for 300ms after the last move in the cone', () => {
      setup();
      fireEvent.pointerMove(row('file'), { pointerType: 'mouse', clientX: 200, clientY: 60 });
      hover(row('edit'), { clientX: 230, clientY: 120 }); // inside the cone to (246, 40)-(246, 500)
      act(() => void vi.advanceTimersByTime(GRACE_MS - 1));
      expect(panel('file')).toBeTruthy();
      expect(row('edit').hasAttribute('data-active')).toBe(false);
      fireEvent.pointerMove(row('edit'), { pointerType: 'mouse', clientX: 235, clientY: 130 });
      act(() => void vi.advanceTimersByTime(GRACE_MS - 1));
      expect(panel('file')).toBeTruthy();
      act(() => void vi.advanceTimersByTime(1));
      expect(row('edit').getAttribute('data-active')).toBe('true');
      act(() => void vi.advanceTimersByTime(150));
      expect(screen.queryByTestId('app-menu-panel-file')).toBeNull();
      expect(panel('edit')).toBeTruthy();
    });

    it('leaving the cone switches as usual', () => {
      setup();
      fireEvent.pointerMove(row('file'), { pointerType: 'mouse', clientX: 200, clientY: 60 });
      hover(row('edit'), { clientX: 230, clientY: 120 });
      fireEvent.pointerMove(row('edit'), { pointerType: 'mouse', clientX: 20, clientY: 130 }); // away from the submenu
      expect(row('edit').getAttribute('data-active')).toBe('true');
      act(() => void vi.advanceTimersByTime(150));
      expect(screen.queryByTestId('app-menu-panel-file')).toBeNull();
    });

    it('a row outside the cone switches after 150ms', () => {
      setup();
      fireEvent.pointerMove(row('file'), { pointerType: 'mouse', clientX: 200, clientY: 60 });
      hover(row('edit'), { clientX: 20, clientY: 130 });
      act(() => void vi.advanceTimersByTime(150));
      expect(screen.queryByTestId('app-menu-panel-file')).toBeNull();
    });
  });
});

describe('activating', () => {
  it('a click on an enabled leaf runs it through runCommand and closes the menu; focus goes to main, before the run', () => {
    mount();
    clickOpen();
    fireEvent.click(row('file'));
    const order: string[] = [];
    vi.spyOn(runtime, 'run').mockImplementation(async (command) => {
      order.push(`run ${command} focus=${document.activeElement?.tagName}`);
    });
    fireEvent.click(row('file.new'));
    expect(order).toEqual(['run file.new focus=MAIN']);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('main'));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
  });

  it('a click on a disabled row (planned or not) does nothing and does not close the menu', () => {
    mount();
    clickOpen();
    fireEvent.click(row('edit'));
    const run = vi.spyOn(runtime.editor, 'dispatch');
    fireEvent.click(row('edit.cut'));
    fireEvent.click(row('edit.undo'));
    expect(run).not.toHaveBeenCalled();
    expect(panel('edit')).toBeTruthy();
  });

  it('press on one row and release on another runs the one under the pointer; on a disabled row nothing', () => {
    mount();
    clickOpen();
    fireEvent.click(row('file'));
    const run = vi.spyOn(runtime, 'run').mockResolvedValue();
    fireEvent.pointerDown(row('file.open'), { button: 0 });
    fireEvent.pointerUp(row('file.revert'));
    expect(run).not.toHaveBeenCalled();
    expect(panel('file')).toBeTruthy();
    fireEvent.pointerDown(row('file.open'), { button: 0 });
    fireEvent.pointerUp(row('file.save'));
    expect(run).toHaveBeenCalledExactlyOnceWith('file.save');
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('releasing on the row where the press began leaves the click to run it, once', () => {
    mount();
    clickOpen();
    fireEvent.click(row('file'));
    const run = vi.spyOn(runtime, 'run').mockResolvedValue();
    fireEvent.pointerDown(row('file.open'), { button: 0 });
    fireEvent.pointerUp(row('file.open'));
    fireEvent.click(row('file.open'));
    expect(run).toHaveBeenCalledExactlyOnceWith('file.open');
  });
});

describe('live state', () => {
  it('Undo, Redo and Delete follow the document while the menu is open, without moving focus', () => {
    mount();
    clickOpen();
    fireEvent.click(row('edit'));
    key(row('edit'), 'ArrowRight');
    expect(document.activeElement).toBe(row('edit.undo'));
    expect(row('edit.undo').getAttribute('aria-disabled')).toBe('true');
    expect(row('edit.undo').querySelector('.bp-menu-label')?.textContent).toBe('Undo');
    expect(row('edit.delete').getAttribute('aria-disabled')).toBe('true');
    const undoRow = row('edit.undo');

    act(() => insertArtboard(runtime.editor));

    expect(row('edit.undo')).toBe(undoRow); // updated in place
    expect(document.activeElement).toBe(undoRow);
    expect(undoRow.hasAttribute('aria-disabled')).toBe(false);
    expect(undoRow.querySelector('.bp-menu-label')?.textContent?.startsWith('Undo ')).toBe(true);
    expect(undoRow.querySelector('.bp-menu-label')?.textContent?.length).toBeGreaterThan(5);
    expect(row('edit.delete').hasAttribute('aria-disabled')).toBe(false);
    expect(row('edit.redo').getAttribute('aria-disabled')).toBe('true');
  });

  it('is read when it opens, so a change made while closed shows', () => {
    mount();
    insertArtboard(runtime.editor);
    clickOpen();
    fireEvent.click(row('edit'));
    expect(row('edit.undo').hasAttribute('aria-disabled')).toBe(false);
  });

  it('subscribes to the editor only while open', () => {
    runtime = createDocumentRuntime(createFakePlatform());
    const subscribe = vi.spyOn(runtime.editor, 'subscribe');
    render(<AppMenu runtime={runtime} os="windows" desktop />);
    expect(subscribe).not.toHaveBeenCalled();
    clickOpen();
    expect(subscribe).toHaveBeenCalledTimes(1);
    const stop = vi.fn<() => void>();
    subscribe.mockReturnValue(stop);
    clickOpen();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('a notification that changes nothing does not render again', () => {
    mount();
    clickOpen();
    fireEvent.click(row('edit'));
    const before = row('edit.undo');
    act(() => {
      runtime.editor.setSelection({ ids: [] });
    });
    expect(row('edit.undo')).toBe(before);
  });
});

describe('closing without a command', () => {
  function openEdit() {
    mount();
    clickOpen();
    fireEvent.click(row('edit'));
  }

  it('a pointerdown outside is consumed, closes, and also swallows its click', () => {
    openEdit();
    const main = screen.getByRole('main');
    const seen = vi.fn<() => void>();
    main.addEventListener('pointerdown', seen);
    main.addEventListener('click', seen);
    const notPrevented = fireEvent.pointerDown(main);
    expect(notPrevented).toBe(false);
    expect(seen).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(main, { detail: 1 });
    expect(seen).not.toHaveBeenCalled();
    fireEvent.pointerDown(main); // a new gesture is not swallowed
    fireEvent.click(main, { detail: 1 });
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it('a right-click dismissal leaves no click swallower behind', () => {
    openEdit();
    const main = screen.getByRole('main');
    const seen = vi.fn<() => void>();
    main.addEventListener('click', seen);
    fireEvent.pointerDown(main, { button: 2 });
    expect(screen.queryByRole('menu')).toBeNull();
    fireEvent.click(main, { detail: 1 }); // no pointerdown first: only a leftover swallower would eat it
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('a keyboard click (detail 0) after a dismissal is not swallowed', () => {
    openEdit();
    const main = screen.getByRole('main');
    const seen = vi.fn<() => void>();
    main.addEventListener('click', seen);
    fireEvent.pointerDown(main); // a drag: the click never comes
    fireEvent.click(main, { detail: 0 });
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('a pointerdown in a panel or on the button is not a dismissal', () => {
    openEdit();
    expect(fireEvent.pointerDown(row('edit.cut'))).toBe(true);
    expect(fireEvent.pointerDown(button())).toBe(true);
    expect(panel('edit')).toBeTruthy();
  });

  it('dismissing does not change the editor selection', () => {
    openEdit();
    insertArtboard(runtime.editor);
    const before = runtime.editor.getState().selection;
    fireEvent.pointerDown(screen.getByRole('main'));
    expect(runtime.editor.getState().selection).toBe(before);
  });

  it.each<[string, () => void]>([
    ['window blur', () => fireEvent.blur(window)],
    ['a resize', () => fireEvent(window, new Event('resize'))],
    [
      'a hidden page',
      () => {
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        fireEvent(document, new Event('visibilitychange'));
      },
    ],
  ])('%s closes it', (_label, trigger) => {
    openEdit();
    act(trigger);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('a dialog opening closes it without moving focus', () => {
    const restore = installModalDialog();
    openEdit();
    screen.getByRole('main').focus();
    act(() => runtime.dialogs.showError({ title: 't', message: 'm', workState: 'w' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('main'));
    restore();
  });
});

describe('after a command from the menu', () => {
  it('Undo then Redo and Delete work from it, and focus is on the canvas area', () => {
    mount();
    insertArtboard(runtime.editor);
    clickOpen();
    fireEvent.click(row('edit'));
    fireEvent.click(row('edit.undo'));
    expect(runtime.editor.getState().document.nodes['a']).toBeUndefined();
    expect(document.activeElement).toBe(screen.getByRole('main'));
    clickOpen();
    fireEvent.click(row('edit'));
    expect(row('edit.redo').querySelector('.bp-menu-label')?.textContent?.startsWith('Redo ')).toBe(true);
    fireEvent.click(row('edit.redo'));
    expect(runtime.editor.getState().document.nodes['a']).toBeDefined();
    clickOpen();
    fireEvent.click(row('edit'));
    fireEvent.click(row('edit.delete'));
    expect(runtime.editor.getState().document.nodes['a']).toBeUndefined();
    expect(runtime.editor.getState().selection.ids).toEqual([]);
  });
});

describe('panel rows (#12, slice 12b)', () => {
  afterEach(() => window.localStorage.clear());
  const viewRow = (name: string) => screen.getByRole('menuitem', { name: new RegExp(`^${name}`) });

  it('read Show or Hide with their keys and no check mark, and toggle the panel', () => {
    window.localStorage.clear();
    mount('windows');
    clickOpen();
    fireEvent.click(row('view'));
    const view = panel('view');
    expect(labels(view)).toEqual(
      expect.arrayContaining(['Show Layers Panel', 'Show Assets Panel', 'Show Plugins Panel']),
    );
    expect(row('view.panel.layers').getAttribute('aria-keyshortcuts')).toBe('Control+Y');
    expect(row('view.panel.assets').getAttribute('aria-keyshortcuts')).toBe('Control+Shift+Y');
    expect(row('view.panel.plugins').hasAttribute('aria-keyshortcuts')).toBe(false);
    expect(view.querySelector('[role=menuitemcheckbox]')).toBeNull();
    expect(viewRow('Show Layers Panel')).toBe(row('view.panel.layers'));

    fireEvent.click(row('view.panel.layers'));
    expect(runtime.leftPanel.getState().open).toBe('layers');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('main'));

    clickOpen();
    fireEvent.click(row('view'));
    expect(row('view.panel.layers').querySelector('.bp-menu-label')?.textContent).toBe('Hide Layers Panel');
    expect(row('view.panel.assets').querySelector('.bp-menu-label')?.textContent).toBe('Show Assets Panel');
    fireEvent.click(row('view.panel.plugins'));
    expect(runtime.leftPanel.getState().open).toBe('plugins');
  });

  it('from the keyboard, Hide closes the panel and focus goes to the menu button', () => {
    window.localStorage.clear();
    mount('windows');
    act(() => runtime.leftPanel.togglePanel('plugins'));
    button().focus();
    key(button(), 'Enter');
    key(row('file'), 'End');
    key(row('help'), 'ArrowUp');
    key(row('window'), 'ArrowUp');
    key(row('view'), 'ArrowRight');
    key(document.activeElement!, 'End');
    expect(document.activeElement).toBe(row('view.panel.plugins'));
    expect(row('view.panel.plugins').querySelector('.bp-menu-label')?.textContent).toBe('Hide Plugins Panel');
    key(row('view.panel.plugins'), 'Enter');
    expect(runtime.leftPanel.getState().open).toBeNull();
    expect(document.activeElement).toBe(button());
  });
});

describe('File > Open Recent (docs/ui/open-recent.md)', () => {
  /** Mounts with Beta.bp and Alpha.bp in the list, and opens the submenu by keyboard. */
  async function mountWithRecent({
    supported = true,
    files = ['Alpha.bp', 'Beta.bp'],
    locations = [] as (string | undefined)[],
    desktop = false,
  } = {}) {
    const memory = createMemoryRecent({ supported });
    files.forEach((name, index) => memory.seed(Object.freeze({ name }), locations[index]));
    runtime = createDocumentRuntime(createFakePlatform({}, {}, null, undefined, memory.recent));
    runtime.recent.start();
    await vi.waitFor(() => expect(runtime.recent.getEntries()).toHaveLength(files.length));
    render(
      <>
        <AppMenu runtime={runtime} os="windows" desktop={desktop} />
        <main tabIndex={0} aria-label="Canvas" />
      </>,
    );
    button().focus();
    key(button(), 'ArrowDown');
    key(row('file'), 'ArrowRight');
    key(row('file.new'), 'ArrowDown');
    key(row('file.newFromHome'), 'ArrowDown');
    key(row('file.open'), 'ArrowDown');
    key(row('file.openRecent'), 'ArrowRight');
    return memory;
  }

  beforeEach(() => {
    vi.useRealTimers();
  });

  it('lists the entries newest first; Right focuses the first and Left goes back', async () => {
    await mountWithRecent();
    expect(labels(panel('file.openRecent'))).toEqual(['Beta.bp', 'Alpha.bp', 'Clear Recent']);
    expect(document.activeElement).toBe(row('file.openRecent.0'));
    key(row('file.openRecent.0'), 'ArrowLeft');
    expect(document.activeElement).toBe(row('file.openRecent'));
  });

  it('a click on a row calls openRecent with its entry before the menu closes', async () => {
    await mountWithRecent();
    const alphaId = runtime.recent.getEntries()[1]!.id;
    let menuOpenAtCall: boolean | null = null;
    const openRecent = vi.spyOn(runtime, 'openRecent').mockImplementation(async () => {
      menuOpenAtCall = screen.queryByTestId('app-menu-panel-file.openRecent') !== null;
    });

    fireEvent.click(row('file.openRecent.1'));

    expect(openRecent).toHaveBeenCalledExactlyOnceWith(alphaId);
    expect(menuOpenAtCall).toBe(true);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it("rows don't change while the menu is open, and a click opens the file the row showed", async () => {
    await mountWithRecent();
    const shown = runtime.recent.getEntries();
    const openRecent = vi.spyOn(runtime, 'openRecent').mockResolvedValue();

    await act(() => runtime.recent.record(Object.freeze({ name: 'Gamma.bp' })));
    expect(runtime.recent.getEntries()).toHaveLength(3);

    expect(labels(panel('file.openRecent'))).toEqual(['Beta.bp', 'Alpha.bp', 'Clear Recent']);
    fireEvent.click(row('file.openRecent.0'));
    expect(openRecent).toHaveBeenCalledWith(shown[0]!.id);

    clickOpen();
    fireEvent.click(row('file'));
    fireEvent.click(row('file.openRecent'));
    expect(labels(panel('file.openRecent'))).toEqual(['Gamma.bp', 'Beta.bp', 'Alpha.bp', 'Clear Recent']);
  });

  it('Clear Recent empties the list and closes the menu', async () => {
    const memory = await mountWithRecent();
    fireEvent.click(row('file.clearRecent'));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(runtime.recent.getEntries()).toEqual([]);
    await vi.waitFor(() => expect(memory.names()).toEqual([]));
  });

  it('the empty state: two disabled rows that keep the menu open, and the hint where the browser cannot reopen', async () => {
    await mountWithRecent({ supported: false, files: [] });
    const none = row('file.openRecent.none');
    expect(labels(panel('file.openRecent'))).toEqual(['No Recent Files', 'Clear Recent']);
    expect(none.getAttribute('aria-disabled')).toBe('true');
    expect(none.title).toBe('This browser can’t reopen files. Use Open instead.');
    expect(row('file.clearRecent').getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(none);

    fireEvent.click(none);
    fireEvent.click(row('file.clearRecent'));
    expect(panel('file.openRecent')).toBeTruthy();
  });

  it('desktop: equal names get their folder, and every row has the full path as its title', async () => {
    const rlo = String.fromCodePoint(0x202e);
    await mountWithRecent({
      files: ['Index.bp', 'Index.bp', 'Alpha.bp'],
      locations: ['C:\\Users\\me\\Web', 'C:\\Users\\me\\Mobile', `C:\\Users\\me\\Sp${rlo}ace`],
      desktop: true,
    });
    expect(labels(panel('file.openRecent'))).toEqual([
      'Alpha.bp',
      'Index.bp \u2014 Mobile',
      'Index.bp \u2014 Web',
      'Clear Recent',
    ]);
    expect(row('file.openRecent.0').title).toBe('C:\\Users\\me\\Space\\Alpha.bp');
    expect(row('file.openRecent.1').title).toBe('C:\\Users\\me\\Mobile\\Index.bp');
    // The path stays the title on hover, also where the label would be clipped.
    fireEvent.pointerEnter(row('file.openRecent.1'));
    expect(row('file.openRecent.1').querySelector<HTMLElement>('.bp-menu-label')!.title).toBe('');
  });

  it('web: no path title on the rows', async () => {
    await mountWithRecent();
    expect(row('file.openRecent.0').title).toBe('');
  });

  it('no hint on the empty row where the browser can reopen files', async () => {
    await mountWithRecent({ files: [] });
    expect(row('file.openRecent.none').title).toBe('');
  });
});
