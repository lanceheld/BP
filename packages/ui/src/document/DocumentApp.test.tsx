// @vitest-environment jsdom
// The whole app in StrictMode, as both entries run it: name, marker, tab title, shortcuts and beforeunload.
import { CommandError } from '@bp/commands';
import { PlatformFsError, type FileHandle, type PlatformFs, type PlatformWindow } from '@bp/platform';
import type { CanvasKit, Renderer } from '@bp/render';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { createFakePlatform } from '../testing/fake-platform';
import { insertArtboard } from '../testing/insert-artboard';
import { installModalDialog } from '../testing/modal-dialog';
import type { DocumentRuntime } from './runtime';

const runtimes = vi.hoisted((): DocumentRuntime[] => []);
vi.mock('./runtime', async (original) => {
  const actual = await original<typeof import('./runtime')>();
  return {
    ...actual,
    createDocumentRuntime: (...args: Parameters<typeof actual.createDocumentRuntime>) => {
      const runtime = actual.createDocumentRuntime(...args);
      runtimes.push(runtime);
      return runtime;
    },
  };
});

let uninstall = () => {};
beforeEach(() => {
  runtimes.length = 0;
  uninstall = installModalDialog();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  uninstall();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

const LANDING: FileHandle = Object.freeze({ name: 'Landing.bp' });

function setup(fs: Partial<PlatformFs> = {}, os = 'windows', platformWindow: Partial<PlatformWindow> = {}) {
  window.history.replaceState(null, '', `/?os=${os}`);
  const platform = createFakePlatform({ saveFile: async (handle) => handle ?? LANDING, ...fs }, platformWindow);
  const page = (p = platform) => (
    <StrictMode>
      <App platform={p} load={() => new Promise(() => {})} />
    </StrictMode>
  );
  const view = render(page());
  // StrictMode makes two runtimes and keeps one, so edit both.
  const edit = () =>
    act(() => {
      for (const { editor } of runtimes) {
        insertArtboard(editor);
      }
    });
  return { ...view, edit, rerenderWith: (p = platform) => view.rerender(page(p)) };
}

const title = () => screen.getByTestId('doc-title');
/** Presses Ctrl (Cmd on mac) and a key, and waits for what it starts. */
const press = async (key: string, extra: KeyboardEventInit = {}) => {
  const event = new KeyboardEvent('keydown', {
    key,
    code: `Key${key.toUpperCase()}`,
    ctrlKey: true,
    bubbles: true,
    cancelable: true,
    ...extra,
  });
  await act(async () => void document.body.dispatchEvent(event));
  return event;
};
const leaving = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

describe('App and the document', () => {
  it('starts untitled and clean', () => {
    setup();
    expect(title().textContent).toBe('Untitled');
    expect(title().dataset.edited).toBe('false');
    expect(screen.queryByTestId('doc-edited-marker')).toBeNull();
    expect(document.title).toBe('Blank Page');
    expect(leaving()).toBe(false);
  });

  it('shows the marker and warns before leaving once edited; saving clears both', async () => {
    const { edit } = setup();
    edit();
    expect(title().dataset.edited).toBe('true');
    expect(screen.getByTestId('doc-edited-marker')).toBeTruthy();
    expect(document.title).toBe('* Untitled - Blank Page');
    expect(leaving()).toBe(true);

    const event = await press('s');

    expect(event.defaultPrevented).toBe(true);
    expect(title().textContent).toBe('Landing.bp');
    expect(title().dataset.edited).toBe('false');
    expect(document.title).toBe('Landing.bp - Blank Page');
    expect(leaving()).toBe(false);
  });

  it('warns before leaving while busy, also when clean', async () => {
    let finish: (handle: FileHandle | null) => void = () => {};
    setup({ saveFile: () => new Promise((resolve) => (finish = resolve)) });
    await press('s');
    expect(title().dataset.edited).toBe('false');
    expect(leaving()).toBe(true);

    // A second one is refused, and the browser's own Save is still prevented.
    expect((await press('s')).defaultPrevented).toBe(true);
    expect(screen.queryByRole('alertdialog')).toBeNull();

    await act(async () => finish(null));
    expect(leaving()).toBe(false);
  });

  it('a failed Save As leaves a clean document edited, and says so', async () => {
    setup({ saveFile: () => Promise.reject(new PlatformFsError('no_space')) });

    await press('S', { shiftKey: true });

    expect(screen.getByTestId('error-dialog-title').textContent).toBe('Can’t save the file');
    expect(title().dataset.edited).toBe('true'); // though the editor isn't dirty
    expect(runtimes.every((r) => !r.editor.getState().dirty)).toBe(true);
    expect(leaving()).toBe(true);
  });

  it('asks before Close; shortcuts do nothing but stay prevented while it asks', async () => {
    const saveFile = vi.fn<PlatformFs['saveFile']>(async () => LANDING);
    const { edit } = setup({ saveFile });
    edit();
    await press('w');
    expect(screen.getByTestId('unsaved-dialog')).toBeTruthy();

    expect((await press('s')).defaultPrevented).toBe(true);
    expect((await press('o')).defaultPrevented).toBe(true);
    expect(saveFile).not.toHaveBeenCalled();

    await act(async () => void fireEvent.click(screen.getByTestId('unsaved-discard')));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(title().dataset.edited).toBe('false');
  });

  it('a request to close the window asks once, and unmounting stops listening', async () => {
    let listener: (() => Promise<void>) | null = null;
    const close = vi.fn<() => Promise<void>>(async () => {});
    const onCloseRequested: PlatformWindow['onCloseRequested'] = (next) => {
      listener = next;
      return () => {
        listener = listener === next ? null : listener;
      };
    };
    const { edit, rerenderWith, unmount } = setup({}, 'windows', { onCloseRequested, close });
    edit();
    const request = () => act(async () => listener?.());

    await request();
    await request();
    expect(screen.getAllByRole('alertdialog')).toHaveLength(1);
    expect(screen.getByTestId('unsaved-dialog')).toBeTruthy();

    await act(async () => void fireEvent.click(screen.getByTestId('unsaved-cancel')));
    expect(close).not.toHaveBeenCalled();
    rerenderWith(createFakePlatform()); // ignored: the runtime keeps the first platform
    expect(listener).not.toBeNull();

    await request();
    await act(async () => void fireEvent.click(screen.getByTestId('unsaved-discard')));
    expect(close).toHaveBeenCalledOnce();

    unmount();
    expect(listener).toBeNull();
  });

  it('shows the download message', async () => {
    setup({ savesByDownload: () => true });
    await press('s');
    expect(screen.getByTestId('toast').textContent).toContain('Downloaded a copy of “Landing.bp”.');
  });

  it('uses Cmd and the dot on macOS', async () => {
    const { edit } = setup({}, 'mac');
    edit();
    expect(document.title).toBe('• Untitled - Blank Page');
    expect((await press('s')).defaultPrevented).toBe(false);
    await press('s', { ctrlKey: false, metaKey: true });
    expect(title().textContent).toBe('Landing.bp');
  });

  it('keeps its document when the platform prop changes, and stops listening when unmounted', async () => {
    const { edit, rerenderWith, unmount } = setup();
    edit();
    const made = runtimes.length;
    rerenderWith(createFakePlatform());
    expect(runtimes).toHaveLength(made);
    expect(title().dataset.edited).toBe('true');

    unmount();
    expect(leaving()).toBe(false);
    expect((await press('s')).defaultPrevented).toBe(false);
  });

  describe('Undo, Redo and Delete keys', () => {
    const key = (init: KeyboardEventInit, target: EventTarget = document.body) => {
      const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
      act(() => void target.dispatchEvent(event));
      return event;
    };
    const live = () => runtimes.find((r) => r.editor.getState().document.nodes['a'] !== undefined) ?? runtimes[0]!;
    // StrictMode makes two runtimes and the keys act on one: the artboard is "present" while every runtime has it.
    const present = () => runtimes.every((r) => r.editor.getState().document.nodes['a'] !== undefined);

    it('Ctrl+Z, Ctrl+Shift+Z and Delete run once each, through the same table as the menu', () => {
      const { edit } = setup();
      edit();
      expect(present()).toBe(true);
      expect(key({ key: 'z', code: 'KeyZ', ctrlKey: true }).defaultPrevented).toBe(true);
      expect(present()).toBe(false);
      key({ key: 'Z', code: 'KeyZ', ctrlKey: true, shiftKey: true });
      expect(present()).toBe(true);
      expect(key({ key: 'Delete', code: 'Delete' }).defaultPrevented).toBe(true);
      expect(present()).toBe(false);
      key({ key: 'z', code: 'KeyZ', ctrlKey: true, repeat: true });
      expect(present()).toBe(false);
    });

    it('Backspace deletes too, a planned key is kept from the browser, and Ctrl+C is not (ADR 0020)', () => {
      const { edit } = setup();
      edit();
      expect(key({ key: 'Backspace', code: 'Backspace' }).defaultPrevented).toBe(true);
      expect(present()).toBe(false);
      expect(key({ key: 'v', code: 'KeyV' }).defaultPrevented).toBe(true);
      expect(key({ key: 'r', code: 'KeyR', ctrlKey: true }).defaultPrevented).toBe(true);
      expect(key({ key: 'c', code: 'KeyC', ctrlKey: true }).defaultPrevented).toBe(false);
      expect(present()).toBe(false);
    });

    it('leaves the keys to a text field', () => {
      const { edit } = setup();
      edit();
      const input = document.body.appendChild(document.createElement('input'));
      expect(key({ key: 'z', code: 'KeyZ', ctrlKey: true }, input).defaultPrevented).toBe(false);
      expect(key({ key: 'Delete', code: 'Delete' }, input).defaultPrevented).toBe(false);
      expect(present()).toBe(true);
      input.remove();
    });

    it('does nothing while the menu is open, but Ctrl+S is still kept from the browser', async () => {
      const { edit } = setup();
      edit();
      fireEvent.click(screen.getByTestId('app-menu-button'), { detail: 1 });
      expect(key({ key: 'z', code: 'KeyZ', ctrlKey: true }).defaultPrevented).toBe(false);
      expect(key({ key: 'Delete', code: 'Delete' }).defaultPrevented).toBe(false);
      expect(present()).toBe(true);
      expect(key({ key: 's', code: 'KeyS', ctrlKey: true }).defaultPrevented).toBe(true);
      expect(live().session.getState().busy).toBeNull();
      expect(live().session.getState().edited).toBe(true);
    });

    it('does nothing while the canvas context menu is open, but Ctrl+S is still kept from the browser', async () => {
      window.history.replaceState(null, '', '/?os=windows');
      const renderer = {
        setDocument: vi.fn<(...args: unknown[]) => void>(),
        setViewport: vi.fn<(...args: unknown[]) => void>(),
        resize: vi.fn<(...args: unknown[]) => void>(),
        setChromeFont: vi.fn<(...args: unknown[]) => void>(),
        dispose: vi.fn<(...args: unknown[]) => void>(),
        setOverlayState: vi.fn<(...args: unknown[]) => void>(),
        hitTestOverlay: vi.fn<() => null>(() => null),
        hitTestDocument: vi.fn<() => null>(() => null),
        overlayLayout: { selection: null },
      };
      render(
        <StrictMode>
          <App
            platform={createFakePlatform({ saveFile: async (handle) => handle ?? LANDING })}
            load={() => Promise.resolve({} as CanvasKit)}
            loadFont={() => new Promise<ArrayBuffer>(() => {})}
            createRenderer={() => renderer as unknown as Renderer}
          />
        </StrictMode>,
      );
      await act(async () => {});
      act(() => runtimes.forEach((r) => insertArtboard(r.editor)));
      (document.activeElement as HTMLElement | null)?.blur();
      expect(key({ key: 'F10', shiftKey: true }).defaultPrevented).toBe(true);
      expect(screen.getByTestId('context-menu-panel-root')).toBeTruthy();
      expect(screen.getByTestId('context-menu-item-edit.delete').getAttribute('aria-disabled')).toBeNull();
      expect(key({ key: 'Delete', code: 'Delete' }, document.activeElement as Element).defaultPrevented).toBe(false);
      expect(key({ key: 'z', code: 'KeyZ', ctrlKey: true }).defaultPrevented).toBe(false);
      expect(present()).toBe(true);
      expect(key({ key: 's', code: 'KeyS', ctrlKey: true }).defaultPrevented).toBe(true);
      expect(live().session.getState().busy).toBeNull();
      expect(live().session.getState().edited).toBe(true);
      // Closed again, the keys work.
      key({ key: 'Escape' }, document.activeElement as Element);
      expect(screen.queryByTestId('context-menu-panel-root')).toBeNull();
      expect(key({ key: 'Delete', code: 'Delete' }).defaultPrevented).toBe(true);
      expect(present()).toBe(false);
    });

    it('does nothing while a dialog is open', () => {
      const { edit } = setup();
      edit();
      act(() => runtimes.forEach((r) => r.dialogs.showError({ title: 't', message: 'm', workState: 'w' })));
      expect(key({ key: 'z', code: 'KeyZ', ctrlKey: true }).defaultPrevented).toBe(false);
      expect(present()).toBe(true);
    });

    it('a refused Delete shows its message on the toast and changes nothing', () => {
      const { edit } = setup();
      edit();
      for (const r of runtimes) {
        vi.spyOn(r.editor, 'dispatch').mockReturnValue({ ok: false, error: new CommandError('master_in_use', 'x') });
      }
      key({ key: 'Delete', code: 'Delete' });
      expect(screen.getByTestId('toast').textContent).toBe(
        'Can’t delete this main component because instances of it still exist.',
      );
      expect(present()).toBe(true);
    });
  });
});

describe('the canvas context menu in the app', () => {
  function mountWithRenderer() {
    window.history.replaceState(null, '', '/?os=windows');
    const renderer = {
      setDocument: vi.fn<(...args: unknown[]) => void>(),
      setViewport: vi.fn<(...args: unknown[]) => void>(),
      resize: vi.fn<(...args: unknown[]) => void>(),
      setChromeFont: vi.fn<(...args: unknown[]) => void>(),
      dispose: vi.fn<(...args: unknown[]) => void>(),
      setOverlayState: vi.fn<(...args: unknown[]) => void>(),
      hitTestOverlay: vi.fn<() => null>(() => null),
      hitTestDocument: vi.fn<() => null>(() => null),
      overlayLayout: { selection: null },
    };
    render(
      <StrictMode>
        <App
          platform={createFakePlatform({ saveFile: async (handle) => handle ?? LANDING })}
          load={() => Promise.resolve({} as CanvasKit)}
          loadFont={() => new Promise<ArrayBuffer>(() => {})}
          createRenderer={() => renderer as unknown as Renderer}
        />
      </StrictMode>,
    );
    return renderer;
  }

  it('a right-button press, drag and release leaves the viewport, the selection and the editor alone', async () => {
    const renderer = mountWithRenderer();
    await act(async () => {});
    act(() => runtimes.forEach((r) => insertArtboard(r.editor)));
    const canvas = screen.getByTestId('canvas');
    const viewportCalls = renderer.setViewport.mock.calls.length;
    const before = runtimes.map((r) => r.editor.getState().selection);
    const at = (x: number, y: number, buttons: number) => ({ clientX: x, clientY: y, buttons, pointerType: 'mouse' });
    fireEvent.pointerDown(canvas, { button: 2, ...at(300, 200, 2) });
    fireEvent.pointerMove(canvas, { button: -1, ...at(360, 260, 2) });
    fireEvent.pointerMove(canvas, { button: -1, ...at(420, 320, 2) });
    fireEvent.pointerUp(canvas, { button: 2, ...at(420, 320, 0) });
    await act(async () => {});
    expect(renderer.setViewport.mock.calls.length).toBe(viewportCalls);
    expect(renderer.hitTestDocument).not.toHaveBeenCalled();
    expect(screen.queryByTestId('context-menu-panel-root')).toBeNull();
    runtimes.forEach(({ editor }, i) => {
      expect(editor.getState().inGesture).toBe(false);
      expect(editor.getState().selection).toBe(before[i]);
    });
    // The `contextmenu` that a right-click ends with is what hit tests and opens it.
    fireEvent.contextMenu(canvas, { button: 2, clientX: 420, clientY: 320 });
    expect(renderer.hitTestDocument).toHaveBeenCalled();
    expect(screen.getByTestId('context-menu-panel-root')).toBeTruthy();
    expect(renderer.setViewport.mock.calls.length).toBe(viewportCalls);
  });
});
