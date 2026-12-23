// @vitest-environment jsdom
// The Keyboard Shortcuts window in the whole app (docs/ui/keyboard-shortcuts-window.md).
import type { FileHandle, PlatformFs, PlatformWindow } from '@bp/platform';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { isEnabled, readCommandState, runCommand } from '../commands/app-commands';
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
});
afterEach(() => {
  cleanup();
  uninstall();
  window.history.replaceState(null, '', '/');
});

const LANDING: FileHandle = Object.freeze({ name: 'Landing.bp' });

async function setup(os = 'windows', fs: Partial<PlatformFs> = {}) {
  window.history.replaceState(null, '', `/?os=${os}&home=0`);
  let requestClose: () => Promise<void> = async () => {};
  const close = vi.fn<PlatformWindow['close']>(async () => {});
  const platform = createFakePlatform(
    { saveFile: async (handle) => handle ?? LANDING, ...fs },
    {
      close,
      onCloseRequested: (listener) => {
        requestClose = listener;
        return () => {};
      },
    },
  );
  render(
    <StrictMode>
      <App platform={platform} load={() => new Promise(() => {})} />
    </StrictMode>,
  );
  await act(async () => {}); // the recovery check (ADR 0021 §6): until then the app takes no input
  // StrictMode makes two runtimes; the app keeps the one whose dialogs it renders.
  const open = () => {
    act(() => {
      for (const runtime of runtimes) {
        runCommand('help.shortcuts', runtime);
      }
    });
  };
  const edit = () =>
    act(() => {
      for (const { editor } of runtimes) {
        insertArtboard(editor);
      }
    });
  return { open, edit, close, requestClose: () => act(async () => await requestClose()) };
}

const dialog = () => screen.getByTestId('shortcuts-dialog') as HTMLDialogElement;
const row = (id: string) => screen.getByTestId(`shortcuts-row-${id}`);

describe('help.shortcuts', () => {
  it('is disabled while a file command runs, and while any dialog is open', async () => {
    window.history.replaceState(null, '', '/?os=windows&home=0');
    await setup('windows', { saveFile: () => new Promise(() => {}) });
    const runtime = runtimes[0] as DocumentRuntime;
    const enabled = () => isEnabled('help.shortcuts', readCommandState(runtime));
    expect(enabled()).toBe(true);

    act(() => void runtime.run('file.save'));
    expect(enabled()).toBe(false);
    expect(runCommand('help.shortcuts', runtime)).toBe(false);
    expect(screen.queryByTestId('shortcuts-dialog')).toBeNull();
  });

  it('opens one dialog however often it runs', async () => {
    const { open } = await setup();
    open();
    open();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(runtimes.map((runtime) => runCommand('help.shortcuts', runtime))).not.toContain(true);
  });

  it('is disabled while another dialog is open', async () => {
    await setup();
    const runtime = runtimes[0] as DocumentRuntime;
    act(() => runtime.dialogs.showError({ title: 'Title', message: 'Message.', workState: 'State.' }));
    expect(runCommand('help.shortcuts', runtime)).toBe(false);
  });
});

describe('the Keyboard Shortcuts window', () => {
  it('is a dialog named by its title, with the focus on the scrolling list', async () => {
    const { open } = await setup();
    open();

    expect(screen.getByRole('dialog', { name: 'Keyboard Shortcuts' })).toBe(dialog());
    expect(dialog().open).toBe(true);
    const list = screen.getByRole('region', { name: 'Shortcut list' });
    expect(list.dataset.testid).toBe('shortcuts-list');
    expect(list.tabIndex).toBe(0);
    expect(document.activeElement).toBe(list);
    expect(screen.getByRole('button', { name: 'Close' }).dataset.testid).toBe('shortcuts-close');
  });

  it('keeps Tab between the list and Close, in both directions', async () => {
    const { open } = await setup();
    open();
    const list = screen.getByTestId('shortcuts-list');
    const close = screen.getByTestId('shortcuts-close');

    // From the list the browser moves to Close itself, so nothing is prevented.
    expect(fireEvent.keyDown(list, { key: 'Tab' })).toBe(true);
    close.focus();
    expect(fireEvent.keyDown(close, { key: 'Tab' })).toBe(false);
    expect(document.activeElement).toBe(list);
    expect(fireEvent.keyDown(list, { key: 'Tab', shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(close);
  });

  it('has a table per group, named by its heading, with Command and Shortcut columns', async () => {
    const { open } = await setup();
    open();

    const table = screen.getByRole('table', { name: 'Tools' });
    expect(within(table).getByRole('columnheader', { name: 'Command' })).toBeTruthy();
    expect(within(table).getByRole('columnheader', { name: 'Shortcut' })).toBeTruthy();
    expect(within(table).getByRole('rowheader', { name: 'Select Not yet available' })).toBeTruthy();
    expect(screen.getByTestId('shortcuts-group-file')).toBeTruthy();
    expect(screen.getByTestId('shortcuts-group-help')).toBeTruthy();
    expect(screen.queryByTestId('shortcuts-row-help.shortcuts')).toBeNull();
  });

  it.each([
    ['windows', 'Ctrl+Shift+S', 'Control Shift S'],
    ['mac', '⇧⌘S', 'Command Shift S'],
  ])('shows the keys on %s, and spells them out for a screen reader', async (os, shown, spoken) => {
    const { open } = await setup(os);
    open();

    const cell = within(row('file.saveAs')).getByRole('cell');
    const keys = cell.querySelector('kbd');
    expect(keys?.textContent).toBe(shown);
    expect(keys?.getAttribute('aria-hidden')).toBe('true');
    expect(cell.querySelector('.bp-visually-hidden')?.textContent).toBe(spoken);
    expect(screen.queryByTestId('shortcuts-row-help.docs') === null).toBe(os === 'mac');
  });

  it('marks planned rows only', async () => {
    const { open } = await setup();
    open();
    expect(row('object.group').textContent).toContain('Not yet available');
    expect(row('file.save').textContent).not.toContain('Not yet available');
  });

  const escape = () => act(() => void dialog().dispatchEvent(new Event('cancel', { cancelable: true })));

  it.each([
    ['Escape', escape],
    ['Close', () => act(() => void fireEvent.click(screen.getByTestId('shortcuts-close')))],
  ])('is dismissed by %s, and the focus goes back', async (_name, dismiss) => {
    const { open } = await setup();
    const button = screen.getByTestId('app-menu-button');
    button.focus();
    open();

    dismiss();

    expect(screen.queryByTestId('shortcuts-dialog')).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('a close request dismisses it and closes a clean window', async () => {
    const { open, close, requestClose } = await setup();
    open();

    await requestClose();

    expect(screen.queryByTestId('shortcuts-dialog')).toBeNull();
    expect(close).toHaveBeenCalledOnce();
  });

  it('a close request with unsaved changes dismisses it, then asks', async () => {
    const { open, edit, close, requestClose } = await setup();
    edit();
    open();

    await requestClose();

    expect(screen.queryByTestId('shortcuts-dialog')).toBeNull();
    expect(screen.getByTestId('unsaved-dialog')).toBeTruthy();
    expect(close).not.toHaveBeenCalled();

    await act(async () => void fireEvent.click(screen.getByTestId('unsaved-discard')));
    expect(close).toHaveBeenCalledOnce();
  });
});
