import { expect, test, type Page } from '@playwright/test';
import { writeBp } from '../packages/io/src/index';
import { DESKTOP_PORT } from './ports';
import { artboard, fixtureDoc } from './support/doc';
import { closeHome } from './support/home';
import { appReady } from './support/ready';

// File > Open Recent in the desktop entry (issue #9, slice 9c-2; ADR 0022 §6, §8). A browser has no Rust side, so a
// stand-in for `__TAURI_INTERNALS__` answers the commands as Rust would, as in exit.spec.ts, and records them. The real
// store is tested in `bp-fs`; this checks the page's wiring from the `recent_*` replies to the open document. The
// desktop build has no `__bpTest`, so it asserts on the title bar, the menu rows and the commands.
type Call = { cmd: string; args: unknown };
type Desktop = { calls: Call[]; clickNative(id: string): void };

/** A real `.bp` file, as `fs_read` returns it. */
const documentBytes = async () =>
  Array.from(await writeBp(fixtureDoc({ roots: ['board'], nodes: [artboard('board', 0, 0, 400, 300)] }), new Map()));

const ENTRIES = [
  { id: 'a1-1', name: 'Index.bp', location: 'C:\\Users\\me\\Web', openedAt: 3 },
  { id: 'a1-2', name: 'Index.bp', location: 'C:\\Users\\me\\Mobile', openedAt: 2 },
];

async function load(page: Page, platform: string, { gone = false } = {}): Promise<void> {
  await page.addInitScript(
    ({ platformName, entries, bytes, missing }) => {
      const calls: Call[] = [];
      const callbacks = new Map<number, (message: unknown) => void>();
      let lastCallback = 0;
      let channel: { id: number; sent: number } | null = null;
      let list = entries;
      const invoke = async (cmd: string, args: Record<string, unknown> | undefined) => {
        // A channel can't be copied out of the page, so only the other arguments are recorded.
        const { onCommand, ...rest } = args ?? {};
        calls.push({ cmd, args: structuredClone(rest) });
        switch (cmd) {
          case 'menu_set':
            channel = { id: (onCommand as { id: number }).id, sent: 0 };
            return null;
          case 'recent_list':
            return list;
          case 'recent_open': {
            if (missing) {
              throw { code: 'not_found', message: 'File or folder not found' };
            }
            const entry = list.find((item) => item.id === rest.id)!;
            return { id: 41, name: entry.name, path: `${entry.location}\\${entry.name}` };
          }
          case 'recent_add': // only the reopened grant is ever recorded here: its entry moves to the top
            list = [...list].sort((a) => (a.id === 'a1-2' ? -1 : 1));
            return list;
          case 'recent_remove':
            list = list.filter((item) => item.id !== rest.id);
            return list;
          case 'fs_read':
            return new Uint8Array(bytes).buffer;
          default:
            return null;
        }
      };
      const transformCallback = (callback: (message: unknown) => void) => {
        callbacks.set(++lastCallback, callback);
        return lastCallback;
      };
      // Detection reads userAgentData first (Chromium), then platform, so hide the first to pick the OS under test.
      Object.defineProperty(navigator, 'userAgentData', { get: () => undefined });
      Object.defineProperty(navigator, 'platform', { get: () => platformName });
      Object.assign(window, {
        calls,
        clickNative: (id: string) => callbacks.get(channel!.id)!({ index: channel!.sent++, message: id }),
        __TAURI_INTERNALS__: { invoke, transformCallback, unregisterCallback: () => {} },
      });
    },
    { platformName: platform, entries: ENTRIES, bytes: await documentBytes(), missing: gone },
  );
  await page.goto(`http://127.0.0.1:${DESKTOP_PORT}/`);
  await appReady(page);
  await closeHome(page);
}

const calls = (page: Page, ...cmds: string[]) =>
  page.evaluate((names) => (window as unknown as Desktop).calls.filter((call) => names.includes(call.cmd)), cmds);

const item = (page: Page, id: string) => page.getByTestId(`app-menu-item-${id}`);

async function openSubmenu(page: Page): Promise<void> {
  await page.getByTestId('app-menu-button').click();
  await item(page, 'file').click();
  await item(page, 'file.openRecent').click();
  await expect(page.getByTestId('app-menu-panel-file.openRecent')).toBeVisible();
}

test('desktop: Open Recent tells equal names apart, and a row opens its file by entry id', async ({ page }) => {
  await load(page, 'Win32');

  await openSubmenu(page);
  await expect(item(page, 'file.openRecent.0')).toHaveText('Index.bp \u2014 Web');
  await expect(item(page, 'file.openRecent.1')).toHaveText('Index.bp \u2014 Mobile');
  await expect(item(page, 'file.openRecent.1')).toHaveAttribute('title', 'C:\\Users\\me\\Mobile\\Index.bp');
  await item(page, 'file.openRecent.1').click();

  await expect(page.getByTestId('doc-title')).toHaveText('Index.bp');
  await expect.poll(async () => (await calls(page, 'recent_add')).length).toBe(1);
  // The page sends ids only: no path crosses to Rust.
  expect(await calls(page, 'recent_open', 'fs_read', 'recent_add')).toEqual([
    { cmd: 'recent_open', args: { id: 'a1-2' } },
    { cmd: 'fs_read', args: { id: 41 } },
    { cmd: 'recent_add', args: { grantId: 41 } },
  ]);
  await openSubmenu(page);
  await expect(item(page, 'file.openRecent.0')).toHaveText('Index.bp \u2014 Mobile');
});

test('desktop: a recent file that is gone shows the error and is removed', async ({ page }) => {
  await load(page, 'Win32', { gone: true });

  await openSubmenu(page);
  await item(page, 'file.openRecent.0').click();

  await expect(page.getByTestId('error-dialog-recent')).toHaveText('It has been removed from Open Recent.');
  expect(await calls(page, 'recent_remove', 'fs_read')).toEqual([{ cmd: 'recent_remove', args: { id: 'a1-1' } }]);
  await page.getByTestId('error-dialog-ok').click();
  await openSubmenu(page);
  await expect(item(page, 'file.openRecent.0')).toHaveText('Index.bp');
  await expect(item(page, 'file.openRecent.1')).toHaveCount(0);
});

test('macOS desktop: the bar is sent again with the rows, and choosing one opens it', async ({ page }) => {
  await load(page, 'MacIntel');
  const lastBar = async () => JSON.stringify((await calls(page, 'menu_set')).at(-1)?.args);
  await expect.poll(lastBar).toContain('"id":"file.openRecent.1"');

  // A click before the page has Rust's answer opens nothing (#198), so it is repeated until one is taken.
  await expect(async () => {
    await page.evaluate(() => (window as unknown as Desktop).clickNative('file.openRecent.1'));
    expect((await calls(page, 'recent_open')).length).toBeGreaterThan(0);
  }).toPass();

  expect((await calls(page, 'recent_open'))[0]?.args).toEqual({ id: 'a1-2' });
  await expect(page.getByTestId('doc-title')).toHaveText('Index.bp');
});
