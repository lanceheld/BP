// @vitest-environment jsdom
// The Home screen in the whole app, in StrictMode (docs/ui/home-screen.md).
import { writeBp } from '@bp/io';
import { createDocument } from '@bp/model';
import { PlatformFsError, type FileHandle, type PlatformFs, type PlatformRecovery } from '@bp/platform';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { runCommand } from '../commands/app-commands';
import type { DocumentRuntime } from '../document/runtime';
import { createFakePlatform } from '../testing/fake-platform';
import { insertArtboard } from '../testing/insert-artboard';
import { createRecoveryStore } from '../testing/memory-recovery';
import { installModalDialog } from '../testing/modal-dialog';

const runtimes = vi.hoisted((): DocumentRuntime[] => []);
vi.mock('../document/runtime', async (original) => {
  const actual = await original<typeof import('../document/runtime')>();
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
  window.history.replaceState(null, '', '/?os=windows');
});
afterEach(() => {
  cleanup();
  uninstall();
  vi.restoreAllMocks();
  window.history.replaceState(null, '', '/');
});

interface Setup {
  fs?: Partial<PlatformFs>;
  recovery?: PlatformRecovery;
}

async function setup({ fs = {}, recovery }: Setup = {}) {
  const platform = createFakePlatform(fs, {}, null, recovery);
  render(
    <StrictMode>
      <App platform={platform} load={() => new Promise(() => {})} />
    </StrictMode>,
  );
  await act(async () => {}); // the recovery check: until then the app takes no input
}

/** StrictMode makes two runtimes and keeps one: the one on screen. */
const runtime = (): DocumentRuntime => {
  const live = runtimes.find((r) => r.recovery.getPhase() === 'ready' || r.dialogs.getState() !== null);
  return live!;
};
const home = () => screen.queryByTestId('home-screen');
const tile = (id: string) => screen.getByTestId(`home-preset-${id}`);
const input = (side: 'width' | 'height') => screen.getByTestId<HTMLInputElement>(`home-custom-${side}`);
const error = (side: 'width' | 'height') => screen.getByTestId(`home-custom-${side}-error`).textContent;
const click = (element: Element) => act(async () => void fireEvent.click(element));
const press = (key: string, extra: KeyboardEventInit = {}, target: Element = document.activeElement!) => {
  let notPrevented = true;
  act(() => {
    notPrevented = fireEvent.keyDown(target, { key, ...extra });
  });
  return notPrevented;
};
const type = (side: 'width' | 'height', value: string) => fireEvent.change(input(side), { target: { value } });
const edit = () => act(() => insertArtboard(runtime().editor));
const openFromMenu = () => act(() => void runCommand('file.newFromHome', runtime()));
const artboards = () => {
  const { document: doc } = runtime().editor.getState();
  return doc.pages[0]!.children.map((id) => doc.nodes[id]!);
};

describe('Home at launch', () => {
  it('shows with the iPhone tile focused and the workspace behind it inert', async () => {
    await setup();

    expect(screen.getByRole('region', { name: 'New document' })).toBe(home());
    expect(document.activeElement).toBe(tile('iphone'));
    for (const id of ['toolbar-column', 'left-panel', 'canvas-area', 'inspector']) {
      expect(screen.getByTestId(id).hasAttribute('inert')).toBe(true);
    }
    expect(screen.getByTestId('app-menu-button').closest('[inert]')).toBeNull();
  });

  it('is skipped by ?home=0', async () => {
    window.history.replaceState(null, '', '/?os=windows&home=0');
    await setup();

    expect(home()).toBeNull();
    expect(screen.getByTestId('canvas-area').hasAttribute('inert')).toBe(false);
  });

  it('names the tiles and groups them', async () => {
    await setup();

    const group = screen.getByRole('group', { name: 'Artboard presets' });
    expect([...group.querySelectorAll('button')].map((b) => b.getAttribute('aria-label'))).toEqual([
      'iPhone, 375 by 812',
      'Android, 360 by 640',
      'Web 1920, 1920 by 1080',
      'iPad, 768 by 1024',
    ]);
    expect(tile('ipad').textContent).toContain('768 × 1024');
    expect(screen.getByRole('button', { name: 'Close Home' })).toBeTruthy();
  });
});

describe('choosing a size', () => {
  it.each([
    ['iphone', 'iPhone – 1', 375, 812],
    ['android', 'Android – 1', 360, 640],
    ['web1920', 'Web 1920 – 1', 1920, 1080],
    ['ipad', 'iPad – 1', 768, 1024],
  ])('the %s tile makes a fresh document with that artboard', async (id, name, width, height) => {
    await setup();

    await click(tile(id));

    expect(home()).toBeNull();
    expect(artboards()).toMatchObject([{ type: 'artboard', name, width, height, transform: [1, 0, 0, 1, 0, 0] }]);
    const state = runtime().session.getState();
    expect([state.name, state.edited, state.handle]).toEqual(['Untitled', false, null]);
    expect(runtime().editor.getState().canUndo).toBe(false);
    expect(runtime().editor.getState().selection.ids).toEqual([]);
    expect(document.activeElement).toBe(screen.getByRole('main'));
  });

  it('centers the artboard at no more than 100%, also when the canvas gets its size later', async () => {
    await setup();
    await click(tile('web1920'));

    act(() => runtime().view.setSize({ width: 1152, height: 860 }));

    const { viewport } = runtime().view.getState();
    expect(viewport.zoom).toBeCloseTo(1072 / 1920);
    expect(viewport.panX).toBeCloseTo(40);
  });

  it('a small artboard stays at 100%, centered', async () => {
    await setup();
    act(() => runtime().view.setSize({ width: 1000, height: 800 }));
    type('width', '10');
    type('height', '10');

    await click(screen.getByTestId('home-custom-create'));

    expect(runtime().view.getState().viewport).toEqual({ zoom: 1, panX: 495, panY: 395 });
  });

  it('a double click makes one document', async () => {
    await setup();
    const install = vi.spyOn(runtime().editor, 'reset');

    await act(async () => {
      fireEvent.click(tile('iphone'));
      fireEvent.click(tile('iphone'));
    });

    expect(install).toHaveBeenCalledOnce();
  });
});

describe('custom size', () => {
  it('starts at 1280 × 800 and creates the typed size, spaces ignored', async () => {
    await setup();
    expect([input('width').value, input('height').value]).toEqual(['1280', '800']);
    expect(screen.getByRole('textbox', { name: 'Width' })).toBe(input('width'));
    type('width', ' 1 ');
    type('height', '16384');

    await click(screen.getByTestId('home-custom-create'));

    expect(artboards()).toMatchObject([{ name: 'Custom Size – 1', width: 1, height: 16384 }]);
  });

  it.each([
    ['', 'Enter a width.', 'Enter a height.'],
    ['1.5', 'Width must be a whole number.', 'Height must be a whole number.'],
    ['0', 'Width must be between 1 and 16384.', 'Height must be between 1 and 16384.'],
    ['16385', 'Width must be between 1 and 16384.', 'Height must be between 1 and 16384.'],
  ])('refuses %j, says why and focuses the first invalid field', async (value, widthError, heightError) => {
    await setup();
    type('width', value);
    type('height', value);

    await click(screen.getByTestId('home-custom-create'));

    expect(home()).not.toBeNull();
    expect(artboards()).toEqual([]);
    expect([error('width'), error('height')]).toEqual([widthError, heightError]);
    expect(input('width').value).toBe(value); // never rewritten
    expect(document.activeElement).toBe(input('width'));
    expect([input('width').selectionStart, input('width').selectionEnd]).toEqual([0, value.length]);
    expect(input('width').getAttribute('aria-invalid')).toBe('true');
    const described = input('width').getAttribute('aria-describedby')!;
    expect(document.getElementById(described)?.textContent).toBe(widthError);
  });

  it('focuses the height when only it is invalid', async () => {
    await setup();
    type('height', 'abc');

    await click(screen.getByTestId('home-custom-create'));

    expect(document.activeElement).toBe(input('height'));
    expect(error('width')).toBe('');
    expect(input('width').hasAttribute('aria-invalid')).toBe(false);
  });

  it('validates a changed field when it loses focus; typing only ever clears an error', async () => {
    await setup();
    act(() => input('width').focus());
    type('width', 'x');
    expect(error('width')).toBe('');

    act(() => input('height').focus());
    expect(error('width')).toBe('Width must be a whole number.');

    act(() => input('width').focus());
    type('width', '');
    expect(error('width')).not.toBe('');
    type('width', '5');
    expect(error('width')).toBe('');
  });

  it('Escape restores a changed field and keeps focus; the next one closes Home', async () => {
    await setup();
    act(() => input('width').focus());
    type('width', '9');

    press('Escape');

    expect(input('width').value).toBe('1280');
    expect(document.activeElement).toBe(input('width'));
    expect(home()).not.toBeNull();
    press('Escape');
    expect(home()).toBeNull();
  });

  it('ignores Enter and Escape during IME composition, and a held Enter', async () => {
    await setup();
    act(() => input('width').focus());
    type('width', '9');

    expect(press('Enter', { isComposing: true })).toBe(false);
    press('Escape', { isComposing: true });
    expect(press('Enter', { repeat: true })).toBe(false);

    expect(input('width').value).toBe('9');
    expect(home()).not.toBeNull();
  });
});

describe('keyboard', () => {
  it('arrows, Home and End move among the tiles, wrapping, with one tab stop', async () => {
    await setup();
    const focused = () => document.activeElement?.getAttribute('data-testid');
    const moves: [string, string][] = [
      ['ArrowRight', 'android'],
      ['ArrowDown', 'web1920'],
      ['End', 'ipad'],
      ['ArrowRight', 'iphone'],
      ['ArrowLeft', 'ipad'],
      ['ArrowUp', 'web1920'],
      ['Home', 'iphone'],
      ['ArrowRight', 'android'],
    ];
    for (const [key, id] of moves) {
      expect(press(key)).toBe(false);
      expect(focused()).toBe(`home-preset-${id}`);
    }
    expect(['iphone', 'android', 'web1920', 'ipad'].map((id) => tile(id).tabIndex)).toEqual([-1, 0, -1, -1]);
  });

  it('a held Enter or Space on a tile is ignored, as is the release of a Space pressed elsewhere', async () => {
    await setup();

    expect(press('Enter', { repeat: true })).toBe(false);
    expect(press(' ', { repeat: true })).toBe(false);
    expect(fireEvent.keyUp(tile('iphone'), { key: ' ' })).toBe(false);
  });

  it('Escape closes Home from the background too, and leaves the document as it was', async () => {
    await setup();
    await click(screen.getByTestId('home-close'));
    edit();
    const before = runtime().editor.getState().document;
    openFromMenu();
    expect(document.activeElement).toBe(tile('iphone'));

    act(() => (document.activeElement as HTMLElement).blur());
    press('Escape', {}, document.body);

    expect(home()).toBeNull();
    expect(runtime().editor.getState().document).toBe(before);
    expect(document.activeElement).toBe(screen.getByRole('main'));
  });

  it('Save by shortcut does nothing on Home, but is still kept from the browser', async () => {
    const saveFile = vi.fn<PlatformFs['saveFile']>(async () => null);
    await setup({ fs: { saveFile } });

    expect(press('s', { code: 'KeyS', ctrlKey: true })).toBe(false);

    expect(saveFile).not.toHaveBeenCalled();
  });
});

describe('over an edited document', () => {
  async function editedThenHome(fs: Partial<PlatformFs> = {}) {
    await setup({ fs });
    await click(screen.getByTestId('home-close'));
    edit();
    openFromMenu();
  }

  it('asks first; Cancel keeps Home and the document, with focus back on the tile', async () => {
    await editedThenHome();
    const before = runtime().editor.getState().document;

    await click(tile('android'));
    expect(screen.getByTestId('unsaved-dialog')).toBeTruthy();
    await click(screen.getByTestId('unsaved-cancel'));

    expect(home()).not.toBeNull();
    expect(runtime().editor.getState().document).toBe(before);
    expect(document.activeElement).toBe(tile('android'));
  });

  it('Don’t Save creates the new document', async () => {
    await editedThenHome();

    await click(tile('android'));
    await click(screen.getByTestId('unsaved-discard'));

    expect(home()).toBeNull();
    expect(artboards()).toMatchObject([{ name: 'Android – 1' }]);
  });

  it('a failed save leaves Home open', async () => {
    await editedThenHome({ saveFile: () => Promise.reject(new PlatformFsError('no_space')) });

    await click(tile('android'));
    await click(screen.getByTestId('unsaved-save'));

    expect(screen.getByTestId('error-dialog')).toBeTruthy();
    expect(home()).not.toBeNull();
  });
});

describe('other ways out', () => {
  it('File > New closes Home once it succeeds', async () => {
    await setup();

    await act(async () => void press('n', { code: 'KeyN', ctrlKey: true }));

    expect(home()).toBeNull();
    expect(artboards()).toEqual([]);
  });

  it('Open closes Home on success only', async () => {
    let picked: FileHandle | null = null;
    const bytes = await writeBp(createDocument(), new Map());
    await setup({ fs: { openFile: async () => picked, readFile: async () => bytes } });

    await act(async () => runtime().run('file.open'));
    expect(home()).not.toBeNull(); // the picker was cancelled

    picked = { name: 'Other.bp' };
    await act(async () => runtime().run('file.open'));
    expect(home()).toBeNull();
  });

  it('File > Close leaves Home as it is', async () => {
    await setup();

    await act(async () => runtime().run('file.close'));

    expect(home()).not.toBeNull();
  });
});

describe('with a recovery copy', () => {
  async function leftBehind() {
    const store = createRecoveryStore();
    store.leave({ bytes: await writeBp(createDocument(), new Map()), name: 'Left.bp', savedAt: 1 });
    await setup({ recovery: store.window().recovery });
    await screen.findByTestId('recovery-dialog');
    expect(home()).not.toBeNull();
    expect(screen.getByTestId('workspace').hasAttribute('inert')).toBe(true);
  }

  it('Discard leaves Home, on the first tile', async () => {
    await leftBehind();

    await click(screen.getByTestId('recovery-discard'));
    await vi.waitFor(() => expect(screen.getByTestId('workspace').hasAttribute('inert')).toBe(false));

    expect(home()).not.toBeNull();
    expect(document.activeElement).toBe(tile('iphone'));
  });

  it('Restore closes Home, with focus on the canvas', async () => {
    await leftBehind();

    await click(screen.getByTestId('recovery-restore'));
    await vi.waitFor(() => expect(screen.getByTestId('workspace').hasAttribute('inert')).toBe(false));

    expect(home()).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('main'));
  });
});
