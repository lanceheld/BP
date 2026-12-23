// @vitest-environment jsdom
// Open from computer and the recent files on the Home screen, in the whole app, in StrictMode
// (docs/ui/home-screen.md section 9).
import { writeBp } from '@bp/io';
import { createDocument } from '@bp/model';
import { PlatformFsError, type PlatformFs, type PlatformRecent } from '@bp/platform';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import type { DocumentRuntime } from '../document/runtime';
import { createFakePlatform } from '../testing/fake-platform';
import { createMemoryRecent } from '../testing/memory-recent';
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

let bytes: Uint8Array;
beforeAll(async () => {
  bytes = await writeBp(createDocument(), new Map());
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

async function setup(recent: PlatformRecent, fs: Partial<PlatformFs> = {}) {
  const platform = createFakePlatform({ readFile: async () => bytes, ...fs }, {}, null, undefined, recent);
  render(
    <StrictMode>
      <App platform={platform} load={() => new Promise(() => {})} />
    </StrictMode>,
  );
  await act(async () => {}); // the recovery check and the first read of the list
}

/** A list of these files, the first the newest, as an earlier session left it. */
function seeded(...names: string[]) {
  const memory = createMemoryRecent();
  const ids = [...names].reverse().map((name) => memory.seed({ name }));
  return { ...memory, ids: ids.reverse() };
}

/** StrictMode makes two runtimes and keeps one: the one on screen. */
const runtime = (): DocumentRuntime => runtimes.find((r) => r.recovery.getPhase() === 'ready')!;
const home = () => screen.queryByTestId('home-screen');
const openButton = () => screen.getByTestId('home-open');
const row = (n: number) => screen.getByTestId(`home-recent-${n}`);
const rowNames = () =>
  [...screen.getByTestId('home-recent').querySelectorAll('.bp-home-recent-name')].map((e) => e.textContent);
const click = (element: Element) => act(async () => void fireEvent.click(element));
const press = (key: string) => {
  let notPrevented = true;
  act(() => {
    notPrevented = fireEvent.keyDown(document.activeElement!, { key });
  });
  return notPrevented;
};
const focused = () => document.activeElement?.getAttribute('data-testid');
/** Reading a file takes more than a tick. */
const homeCloses = () => act(() => vi.waitFor(() => expect(runtime().home.getState()).toBe(false)));

describe('Open from computer', () => {
  it('asks for the file at once, within the click, and Home closes when it opens', async () => {
    const openFile = vi.fn<PlatformFs['openFile']>(async () => ({ name: 'Other.bp' }));
    await setup(createMemoryRecent().recent, { openFile });
    expect(openButton().textContent).toBe('Open from computer…');

    fireEvent.click(openButton());
    expect(openFile).toHaveBeenCalledOnce(); // before anything was awaited
    await homeCloses();

    expect(home()).toBeNull();
    expect(runtime().session.getState().name).toBe('Other.bp');
    expect(document.activeElement).toBe(screen.getByRole('main'));
  });

  it('Home stays when the picker is cancelled', async () => {
    await setup(createMemoryRecent().recent, { openFile: async () => null });

    await click(openButton());

    expect(home()).not.toBeNull();
    expect(screen.queryByTestId('error-dialog')).toBeNull();
    expect(document.activeElement).toBe(openButton());
  });

  it('Home stays when the file can’t be read', async () => {
    await setup(createMemoryRecent().recent, {
      openFile: async () => ({ name: 'Bad.bp' }),
      readFile: () => Promise.reject(new PlatformFsError('io')),
    });

    await click(openButton());

    expect(screen.getByTestId('error-dialog')).toBeTruthy();
    expect(home()).not.toBeNull();
  });
});

describe('the recent list', () => {
  it('lists the files newest first, with name and date', async () => {
    await setup(seeded('Checkout.bp', 'Landing.bp').recent);

    expect(screen.getByRole('heading', { level: 2, name: 'Recent' })).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Recent' }).children).toHaveLength(2);
    expect(rowNames()).toEqual(['Checkout.bp', 'Landing.bp']);
    const opened = runtime().recent.getEntries()[0]!.openedAt;
    const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(opened);
    expect(row(0).textContent).toBe(`Checkout.bp${date}`);
    expect(row(0).hasAttribute('title')).toBe(false); // the web has no paths
    expect(screen.queryByTestId('home-recent-empty')).toBeNull();
  });

  it('on desktop adds the folder, cleaned, and the full path as the title', async () => {
    const memory = createMemoryRecent();
    memory.seed({ name: 'Index.bp' }, 'C:\\Work\u202e\\App');
    await setup(memory.recent);

    expect(row(0).querySelector('.bp-home-recent-folder')?.textContent).toBe('C:\\Work\\App');
    expect(row(0).title).toBe('C:\\Work\\App\\Index.bp');
  });

  it('shows a row whose time no date can hold, without one', async () => {
    const memory = createMemoryRecent();
    const list = async () => [{ id: 'r1', name: 'Odd.bp', openedAt: 1e20 }];
    await setup({ ...memory.recent, list });

    expect(row(0).textContent).toBe('Odd.bp');
  });

  it('says when there are none', async () => {
    await setup(createMemoryRecent().recent);

    expect(screen.getByTestId('home-recent-empty').textContent).toBe('No recent files.');
    expect(screen.queryByRole('list', { name: 'Recent' })).toBeNull();
  });

  it('says when the browser can’t reopen files', async () => {
    await setup(createMemoryRecent({ supported: false }).recent);

    expect(screen.getByTestId('home-recent-empty').textContent).toBe(
      'This browser can’t reopen files. Use Open instead.',
    );
  });

  it('shows neither rows nor the empty line before the list has loaded', async () => {
    let answer = (): void => {};
    const memory = createMemoryRecent();
    const loading = new Promise<[]>((resolve) => {
      answer = () => resolve([]);
    });
    await setup({ ...memory.recent, list: () => loading });

    expect(screen.queryByTestId('home-recent-empty')).toBeNull();
    expect(screen.queryByTestId('home-recent-0')).toBeNull();

    await act(async () => answer());
    expect(screen.getByTestId('home-recent-empty')).toBeTruthy();
  });

  it('is one tab stop; Up and Down stop at the ends, Home and End jump', async () => {
    await setup(seeded('A.bp', 'B.bp', 'C.bp').recent);
    const stops = () => [0, 1, 2].map((n) => row(n).tabIndex);
    expect(stops()).toEqual([0, -1, -1]);
    act(() => row(0).focus());

    const moves: [string, number][] = [
      ['ArrowUp', 0],
      ['ArrowDown', 1],
      ['ArrowDown', 2],
      ['ArrowDown', 2],
      ['Home', 0],
      ['End', 2],
      ['ArrowUp', 1],
    ];
    for (const [key, n] of moves) {
      expect(press(key)).toBe(false);
      expect(focused()).toBe(`home-recent-${n}`);
    }
    expect(stops()).toEqual([-1, 0, -1]);
  });

  it('ignores a held Enter or Space on a row', async () => {
    await setup(seeded('A.bp').recent);

    expect(fireEvent.keyDown(row(0), { key: 'Enter', repeat: true })).toBe(false);
    expect(fireEvent.keyUp(row(0), { key: ' ' })).toBe(false);
  });
});

describe('choosing a recent file', () => {
  it('asks for it within the click, opens it and closes Home', async () => {
    const memory = seeded('A.bp', 'B.bp');
    await setup(memory.recent);

    fireEvent.click(row(1));
    expect(memory.calls.at(-1)).toEqual({ call: 'open', arg: memory.ids[1] }); // before anything was awaited
    await homeCloses();

    expect(home()).toBeNull();
    expect(runtime().session.getState().name).toBe('B.bp');
    expect(memory.names()).toEqual(['B.bp', 'A.bp']);
  });

  it('the current document’s own entry just closes Home', async () => {
    const memory = seeded('A.bp');
    await setup(memory.recent);
    await click(row(0));
    await homeCloses();
    act(() => runtime().home.show());
    const before = runtime().editor.getState().document;
    memory.calls.length = 0;

    await click(row(0));

    expect(home()).toBeNull();
    expect(runtime().editor.getState().document).toBe(before);
    expect(memory.calls).toEqual([]);
  });

  it('a refused permission is silent and keeps the row', async () => {
    const memory = seeded('A.bp');
    memory.opens.set(memory.ids[0]!, async () => null);
    await setup(memory.recent);

    await click(row(0));

    expect(home()).not.toBeNull();
    expect(screen.queryByTestId('error-dialog')).toBeNull();
    expect(focused()).toBe('home-recent-0');
  });

  it('a failure that keeps the entry keeps the row and its focus', async () => {
    const memory = seeded('A.bp', 'B.bp');
    await setup(memory.recent, { readFile: () => Promise.reject(new PlatformFsError('io')) });

    await click(row(1));
    expect(screen.queryByTestId('error-dialog-recent')).toBeNull();
    await click(screen.getByTestId('error-dialog-ok'));

    expect(home()).not.toBeNull();
    expect(focused()).toBe('home-recent-1');
  });

  it.each([
    ['the row that took its place', ['A.bp', 'B.bp', 'C.bp'], 1, 'home-recent-1', ['A.bp', 'C.bp']],
    ['the previous row when it was last', ['A.bp', 'B.bp', 'C.bp'], 2, 'home-recent-1', ['A.bp', 'B.bp']],
    ['Open from computer when none is left', ['A.bp'], 0, 'home-open', []],
  ])('a missing file loses its row, and the focus goes to %s', async (_, names, n, target, left) => {
    const memory = seeded(...(names as string[]));
    const id = memory.ids[n as number]!;
    memory.opens.set(id, () => Promise.reject(new PlatformFsError('not_found')));
    await setup(memory.recent);

    await click(row(n as number));
    expect(screen.getByTestId('error-dialog-recent').textContent).toBe('It has been removed from Open Recent.');
    expect(rowNames()).toEqual(left);
    await click(screen.getByTestId('error-dialog-ok'));

    expect(home()).not.toBeNull();
    expect(focused()).toBe(target);
  });
});
