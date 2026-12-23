import type { Page } from '@playwright/test';
import { expect, test } from './support/persistent';
import { readFileSync } from 'node:fs';
import { WEB_PORT } from './ports';
import { downloads, pickers } from './support/pickers';
import { appReady } from './support/ready';

// File > Open Recent lists and opens recent files (issue #9, slice 9c-1; ADR 0022 "Tests", docs/ui/open-recent.md
// section 9). The list is the browser's own IndexedDB with OPFS handles from the `pickers` helper; each test has a fresh
// context, so it starts empty. Driven through the hamburger with real clicks: only they test the activation rule.
type Hooks = {
  document: {
    dispatch(type: string, args: unknown): void;
    json(): string;
    state(): { name: string; edited: boolean; busy: string | null; hasHandle: boolean };
    recent(): string[];
    run(id: string): Promise<void>;
  };
};
type TestWindow = { __bpTest?: Hooks; __bpPermissionCalls?: number };

const URL_APP = `http://127.0.0.1:${WEB_PORT}/?os=windows&home=0`;

const fixture = JSON.parse(readFileSync(new URL('./fixtures/render-basic.bp', import.meta.url), 'utf8')) as {
  nodes: Record<string, Record<string, unknown>>;
};

async function ready(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    try {
      return (window as unknown as TestWindow).__bpTest?.document.state() !== undefined;
    } catch {
      return false;
    }
  });
  await appReady(page);
}

async function load(page: Page): Promise<void> {
  page.on('dialog', (dialog) => void dialog.accept()); // the `beforeunload` box of an edited document
  await page.goto(URL_APP);
  await ready(page);
}

async function reload(page: Page): Promise<void> {
  await page.reload();
  await ready(page);
}

const json = (page: Page) => page.evaluate(() => (window as unknown as TestWindow).__bpTest!.document.json());
const state = (page: Page) => page.evaluate(() => (window as unknown as TestWindow).__bpTest!.document.state());
const recentNames = (page: Page) => page.evaluate(() => (window as unknown as TestWindow).__bpTest!.document.recent());

/** Adds an artboard through the real editor. */
async function edit(page: Page, name: string): Promise<void> {
  const node = { ...fixture.nodes.board, id: `id-${name}`, name, children: [] };
  await page.evaluate((n) => {
    const { document: doc } = (window as unknown as TestWindow).__bpTest!;
    const { pages } = JSON.parse(doc.json()) as { pages: { id: string }[] };
    doc.dispatch('node.insert', { parentId: pages[0]!.id, node: n });
  }, node);
}

/** Starts a file command without waiting for it: it may be waiting for a dialog. */
const run = (page: Page, id: string) =>
  page.evaluate((command) => {
    void (window as unknown as TestWindow).__bpTest!.document.run(command);
  }, id);

const artboards = async (page: Page) =>
  Object.values((JSON.parse(await json(page)) as { nodes: Record<string, { type: string; name: string }> }).nodes)
    .filter((node) => node.type === 'artboard')
    .map((node) => node.name)
    .sort();

const idle = (page: Page) => expect.poll(async () => (await state(page)).busy).toBeNull();

/** Copies a file in the origin private file system, or removes one. */
const copyFile = (page: Page, from: string, to: string) =>
  page.evaluate(
    async ([source, target]) => {
      const root = await navigator.storage.getDirectory();
      const bytes = await (await (await root.getFileHandle(source!)).getFile()).arrayBuffer();
      const stream = await (await root.getFileHandle(target!, { create: true })).createWritable();
      await stream.write(bytes);
      await stream.close();
    },
    [from, to],
  );
const removeFile = (page: Page, name: string) =>
  page.evaluate(async (file) => (await navigator.storage.getDirectory()).removeEntry(file), name);

const item = (page: Page, id: string) => page.getByTestId(`app-menu-item-${id}`);
const recentPanel = (page: Page) => page.getByTestId('app-menu-panel-file.openRecent');

/** Opens File > Open Recent with clicks. */
async function openSubmenu(page: Page): Promise<void> {
  await page.getByTestId('app-menu-button').click();
  await item(page, 'file').click();
  await item(page, 'file.openRecent').click();
  await expect(recentPanel(page)).toBeVisible();
}

/** The submenu's rows, as text, without the separator. */
const rows = (page: Page) => recentPanel(page).getByRole('menuitem');

async function closeMenu(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('app-menu-panel-root')).toHaveCount(0);
}

/** Opens a file in the origin private file system through File > Open. */
async function openByPicker(page: Page, name: string): Promise<void> {
  await pickers.open(page, name, () => page.keyboard.press('Control+O'));
  await expect(page.getByTestId('doc-title')).toHaveText(name);
  await idle(page);
}

/**
 * open-recent.md section 9 setup: alpha.bp holds Alpha, beta.bp holds Alpha and Beta; the list is cleared, then both
 * are opened through File > Open, so it reads beta.bp, alpha.bp and beta.bp is open.
 */
async function setUp(page: Page): Promise<void> {
  await edit(page, 'Alpha');
  await pickers.save(page, test.info(), () => page.keyboard.press('Control+S'));
  await copyFile(page, 'Untitled.bp', 'alpha.bp');
  await edit(page, 'Beta');
  await pickers.save(page, test.info(), () => page.keyboard.press('Control+S'));
  await copyFile(page, 'Untitled.bp', 'beta.bp');
  await expect.poll(() => recentNames(page)).toEqual(['Untitled.bp']);

  await openSubmenu(page);
  await item(page, 'file.clearRecent').click();
  await expect(page.getByTestId('app-menu-panel-root')).toHaveCount(0);
  expect(await recentNames(page)).toEqual([]);
  await run(page, 'file.new');
  await expect(page.getByTestId('doc-title')).toHaveText('Untitled');

  await openByPicker(page, 'alpha.bp');
  await openByPicker(page, 'beta.bp');
  await expect.poll(() => recentNames(page)).toEqual(['beta.bp', 'alpha.bp']);
}

test.describe('File > Open Recent lists and opens recent files', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'File System Access: Chromium only (ADR 0022)');

  test.beforeEach(async ({ page }) => {
    await pickers.install(page);
    await load(page);
  });

  test('lists, opens, keeps across a reload, asks about changes, ignores the current file, removes a missing one, clears', async ({
    page,
  }) => {
    test.slow();
    await setUp(page);

    await test.step('1. the submenu lists both, newest first', async () => {
      await openSubmenu(page);
      await expect(recentPanel(page)).toHaveAttribute('aria-label', 'Open Recent');
      await expect(item(page, 'file.openRecent.0')).toHaveText('beta.bp');
      await expect(item(page, 'file.openRecent.1')).toHaveText('alpha.bp');
      await expect(item(page, 'file.openRecent.2')).toHaveCount(0);
      await expect(item(page, 'file.clearRecent')).toHaveText('Clear Recent');
      await expect(item(page, 'file.clearRecent')).not.toHaveAttribute('aria-disabled', 'true');
    });

    await test.step('2. a click opens the file and moves it to the top', async () => {
      await item(page, 'file.openRecent.1').click();
      await expect(page.getByTestId('app-menu-panel-root')).toHaveCount(0);
      await expect(page.getByTestId('doc-title')).toHaveText('alpha.bp');
      await idle(page);
      expect(await artboards(page)).toEqual(['Alpha']);
      expect((await state(page)).edited).toBe(false);
      await openSubmenu(page);
      await expect(item(page, 'file.openRecent.0')).toHaveText('alpha.bp');
      await expect(item(page, 'file.openRecent.1')).toHaveText('beta.bp');
      await closeMenu(page);
    });

    await test.step('3. the list survives a reload', async () => {
      await reload(page);
      await expect.poll(() => recentNames(page)).toEqual(['alpha.bp', 'beta.bp']);
      await openSubmenu(page);
      await expect(rows(page)).toHaveText(['alpha.bp', 'beta.bp', 'Clear Recent']);
      await closeMenu(page);
    });

    await test.step('4. unsaved changes: Cancel keeps everything, Don’t save opens', async () => {
      await edit(page, 'Gamma');
      const before = await json(page);
      await openSubmenu(page);
      await item(page, 'file.openRecent.1').click();
      await expect(page.getByTestId('unsaved-dialog')).toBeVisible();
      await page.getByTestId('unsaved-cancel').click();
      await expect(page.getByTestId('unsaved-dialog')).toHaveCount(0);
      await idle(page);
      expect(await json(page)).toBe(before);
      expect(await recentNames(page)).toEqual(['alpha.bp', 'beta.bp']);

      await openSubmenu(page);
      await item(page, 'file.openRecent.1').click();
      await page.getByTestId('unsaved-discard').click();
      await expect(page.getByTestId('doc-title')).toHaveText('beta.bp');
      await idle(page);
      expect(await artboards(page)).toEqual(['Alpha', 'Beta']);
      await expect.poll(() => recentNames(page)).toEqual(['beta.bp', 'alpha.bp']);
    });

    await test.step('5. the current document’s own entry does nothing', async () => {
      await edit(page, 'Delta');
      const before = await json(page);
      await openSubmenu(page);
      await item(page, 'file.openRecent.0').click();
      await expect(page.getByTestId('app-menu-panel-root')).toHaveCount(0);
      await expect(page.getByTestId('unsaved-dialog')).toHaveCount(0);
      await idle(page);
      expect(await json(page)).toBe(before);
      expect((await state(page)).edited).toBe(true);
    });

    await test.step('6. a missing file shows the error and leaves the list', async () => {
      await removeFile(page, 'alpha.bp');
      await run(page, 'file.revert');
      await page.getByTestId('revert-confirm').click();
      await expect.poll(() => state(page)).toMatchObject({ edited: false, busy: null });
      await openSubmenu(page);
      await expect(item(page, 'file.openRecent.1')).toHaveText('alpha.bp');
      await item(page, 'file.openRecent.1').click();
      await expect(page.getByTestId('error-dialog-title')).toHaveText('Can’t open the file');
      await expect(page.getByTestId('error-dialog-message')).toContainText('couldn’t be found');
      await expect(page.getByTestId('error-dialog-state')).toHaveText('Your current document wasn’t changed.');
      await expect(page.getByTestId('error-dialog-recent')).toHaveText('It has been removed from Open Recent.');
      await page.getByTestId('error-dialog-ok').click();
      await openSubmenu(page);
      await expect(rows(page)).toHaveText(['beta.bp', 'Clear Recent']);
      await closeMenu(page);
    });

    await test.step('7. Clear Recent empties the list, also after a reload', async () => {
      await openSubmenu(page);
      await item(page, 'file.clearRecent').click();
      await openSubmenu(page);
      await expect(item(page, 'file.openRecent.none')).toHaveText('No Recent Files');
      await expect(item(page, 'file.openRecent.none')).toHaveAttribute('aria-disabled', 'true');
      await expect(item(page, 'file.clearRecent')).toHaveAttribute('aria-disabled', 'true');
      await expect(item(page, 'file.openRecent.0')).toHaveCount(0);
      await closeMenu(page);
      await reload(page);
      await openSubmenu(page);
      await expect(rows(page)).toHaveText(['No Recent Files', 'Clear Recent']);
    });
  });

  test('keyboard: Right Arrow focuses the newest entry, Left Arrow goes back', async ({ page }) => {
    await openByPicker(page, await makeFile(page, 'alpha.bp'));
    // Away from the menu: makeFile clicked Clear Recent, and a row that opens under the pointer would take the focus.
    await page.mouse.move(1000, 700);
    await page.getByTestId('app-menu-button').focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowRight'); // File
    await expect(item(page, 'file.new')).toBeFocused();
    await page.keyboard.press('ArrowDown'); // New from Home
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(item(page, 'file.openRecent')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(item(page, 'file.openRecent.0')).toBeFocused();
    await expect(item(page, 'file.openRecent.0')).toHaveText('alpha.bp');
    await page.keyboard.press('ArrowLeft');
    await expect(item(page, 'file.openRecent')).toBeFocused();
    await expect(recentPanel(page)).toHaveCount(0);
  });

  /** After a reload the browser asks again; a patched FileSystemHandle stands in for its prompt (ADR 0022 "Tests"). */
  for (const answer of ['granted', 'denied'] as const) {
    test(`permission again after a reload: ${answer}`, async ({ page }) => {
      await page.addInitScript((given) => {
        const proto = FileSystemHandle.prototype as unknown as {
          queryPermission(d: { mode: string }): Promise<PermissionState>;
          requestPermission(d: { mode: string }): Promise<PermissionState>;
        };
        const query = proto.queryPermission;
        const request = proto.requestPermission;
        const on = () => sessionStorage.getItem('bp-ask') === '1';
        const counted = window as unknown as TestWindow;
        counted.__bpPermissionCalls = 0;
        proto.queryPermission = function (descriptor) {
          return on() && descriptor.mode === 'read' ? Promise.resolve('prompt') : query.call(this, descriptor);
        };
        proto.requestPermission = function (descriptor) {
          if (!on() || descriptor.mode !== 'read') {
            return request.call(this, descriptor);
          }
          counted.__bpPermissionCalls! += 1;
          if (!navigator.userActivation.isActive) {
            return Promise.reject(new DOMException('User activation is required.', 'SecurityError'));
          }
          return Promise.resolve(given);
        };
      }, answer);
      await openByPicker(page, await makeFile(page, 'alpha.bp'));
      await run(page, 'file.new');
      await expect(page.getByTestId('doc-title')).toHaveText('Untitled');
      await page.evaluate(() => sessionStorage.setItem('bp-ask', '1'));
      await reload(page);
      await expect.poll(() => recentNames(page)).toEqual(['alpha.bp']);
      await edit(page, 'Kept');
      const before = await json(page);

      await openSubmenu(page);
      await item(page, 'file.openRecent.0').click();
      await expect(page.getByTestId('app-menu-panel-root')).toHaveCount(0);

      if (answer === 'granted') {
        await page.getByTestId('unsaved-discard').click();
        await expect(page.getByTestId('doc-title')).toHaveText('alpha.bp');
        await idle(page);
        expect(await artboards(page)).toEqual(['Alpha']);
      } else {
        await idle(page);
        await expect(page.getByTestId('unsaved-dialog')).toHaveCount(0);
        await expect(page.getByTestId('error-dialog')).toHaveCount(0);
        expect(await json(page)).toBe(before);
        expect(await recentNames(page)).toEqual(['alpha.bp']);
      }
      expect(await page.evaluate(() => (window as unknown as TestWindow).__bpPermissionCalls)).toBe(1);
    });
  }
});

/** Saves a document with one artboard, Alpha, as `name` in the origin private file system. */
async function makeFile(page: Page, name: string): Promise<string> {
  await edit(page, 'Alpha');
  await pickers.save(page, test.info(), () => page.keyboard.press('Control+S'));
  await copyFile(page, 'Untitled.bp', name);
  await openSubmenu(page);
  await item(page, 'file.clearRecent').click();
  return name;
}

test.describe('File > Open Recent, empty', () => {
  test.beforeEach(async ({ page }) => {
    await downloads.install(page);
    await load(page);
  });

  test('two disabled rows with the hint; clicking them leaves the menu open; a download is not listed', async ({
    page,
  }, info) => {
    await openSubmenu(page);
    await expect(rows(page)).toHaveText(['No Recent Files', 'Clear Recent']);
    const none = item(page, 'file.openRecent.none');
    await expect(none).toHaveAttribute('aria-disabled', 'true');
    await expect(none).toHaveAttribute('title', 'This browser can’t reopen files. Use Open instead.');
    await expect(item(page, 'file.clearRecent')).toHaveAttribute('aria-disabled', 'true');
    await none.click({ force: true }); // aria-disabled, so not "enabled" for Playwright
    await item(page, 'file.clearRecent').click({ force: true });
    await expect(recentPanel(page)).toBeVisible();
    await closeMenu(page);

    await edit(page, 'Alpha');
    await downloads.save(page, info, () => page.keyboard.press('Control+S'));
    await expect(page.getByTestId('doc-title')).toHaveText('Untitled.bp');
    await idle(page);
    expect(await recentNames(page)).toEqual([]);
    await openSubmenu(page);
    await expect(rows(page)).toHaveText(['No Recent Files', 'Clear Recent']);
  });

  test('keyboard: Right Arrow on Open Recent focuses No Recent Files', async ({ page }) => {
    await page.getByTestId('app-menu-button').focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowDown'); // New from Home
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(item(page, 'file.openRecent')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(item(page, 'file.openRecent.none')).toBeFocused();
    await page.keyboard.press('ArrowLeft');
    await expect(item(page, 'file.openRecent')).toBeFocused();
  });
});
