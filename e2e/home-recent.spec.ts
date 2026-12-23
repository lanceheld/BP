import type { Page, TestInfo } from '@playwright/test';
import { WEB_PORT } from './ports';
import { artboard } from './support/doc';
import { expect, test } from './support/persistent';
import { downloads, pickers } from './support/pickers';
import { appReady } from './support/ready';

// Recent files and Open from computer on the Home screen (issue #13, slice 13b; docs/ui/home-screen.md sections 9 and
// 11). Files are made by saving from the app. The recent rows need File System Access, so those tests are Chromium only
// (ADR 0022); Open from computer and the unsupported line run everywhere. Persistent context: see support/persistent.

const BASE = `http://127.0.0.1:${WEB_PORT}/`;
const URL_HOME = `${BASE}?os=windows&bpRenderer=software`;
const URL_APP = `${URL_HOME}&home=0`;

const home = (page: Page) => page.getByTestId('home-screen');
const openButton = (page: Page) => page.getByTestId('home-open');
const recent = (page: Page) => page.getByTestId('home-recent');
const row = (page: Page, index: number) => page.getByTestId(`home-recent-${index}`);
const rows = (page: Page) => recent(page).getByRole('listitem');
const emptyLine = (page: Page) => page.getByTestId('home-recent-empty');
const main = (page: Page) => page.locator('main');
const title = (page: Page) => page.getByTestId('doc-title');

const json = (page: Page) => page.evaluate(() => window.__bpTest!.document.json());
const state = (page: Page) => page.evaluate(() => window.__bpTest!.document.state());
const recentNames = (page: Page) => page.evaluate(() => window.__bpTest!.document.recent());

async function artboards(page: Page): Promise<string[]> {
  const doc = JSON.parse(await json(page)) as { nodes: Record<string, { type: string; name: string }> };
  return Object.values(doc.nodes)
    .filter((node) => node.type === 'artboard')
    .map((node) => node.name);
}

async function load(page: Page, url = URL_HOME): Promise<void> {
  await page.goto(url);
  await page.waitForFunction(() => {
    try {
      return window.__bpTest?.document.state() !== undefined;
    } catch {
      return false; // the app hasn't registered its runtime yet
    }
  });
  await appReady(page);
}

async function edit(page: Page, name: string): Promise<void> {
  await page.evaluate(
    (node) => {
      const { document: hooks } = window.__bpTest!;
      const { pages } = JSON.parse(hooks.json()) as { pages: { id: string }[] };
      hooks.dispatch('node.insert', { parentId: pages[0]!.id, node });
    },
    artboard(`id-${name}`, 0, 0, 200, 100, [], { name }),
  );
}

async function expectOpened(page: Page, file: string, board: string): Promise<void> {
  await expect(home(page)).toHaveCount(0);
  await expect(title(page)).toHaveText(file);
  await expect.poll(async () => (await state(page)).busy).toBeNull();
  expect(await artboards(page)).toEqual([board]);
  expect(await state(page)).toMatchObject({ name: file, edited: false });
  await expect(main(page)).toBeFocused();
}

const removeFile = (page: Page, name: string) =>
  page.evaluate(async (file) => (await navigator.storage.getDirectory()).removeEntry(file), name);

/**
 * Leaves `<name>.bp` files, each holding one artboard called `<name>`, listed as recent with the last name newest, then
 * loads the app again so that Home shows over a blank document. Chromium only. The page's date is set for each open:
 * 1 March 2026 for the first name, the next day for the next, so the order never depends on two equal times.
 */
async function setUpRecent(page: Page, info: TestInfo, names: readonly string[]): Promise<void> {
  // Before the first load: the app keeps the `Date.now` it started with.
  await page.clock.setFixedTime(new Date(Date.UTC(2026, 2, 1, 12)));
  await load(page, URL_APP);
  for (const name of names) {
    await edit(page, name);
    await pickers.save(page, info, () => page.keyboard.press('Control+S'));
    await page.evaluate(async (target) => {
      const root = await navigator.storage.getDirectory();
      const bytes = await (await (await root.getFileHandle('Untitled.bp')).getFile()).arrayBuffer();
      const stream = await (await root.getFileHandle(target, { create: true })).createWritable();
      await stream.write(bytes);
      await stream.close();
    }, `${name}.bp`);
    await page.keyboard.press('Control+N');
    await expect(title(page)).toHaveText('Untitled');
  }
  // Saving listed Untitled.bp: drop it, then open the named files in order.
  await page.getByTestId('app-menu-button').click();
  await page.getByTestId('app-menu-item-file').click();
  await page.getByTestId('app-menu-item-file.openRecent').click();
  await page.getByTestId('app-menu-item-file.clearRecent').click();
  await expect.poll(() => recentNames(page)).toEqual([]);
  for (const [day, name] of names.entries()) {
    await page.clock.setFixedTime(new Date(Date.UTC(2026, 2, 1 + day, 12)));
    await pickers.open(page, `${name}.bp`, () => page.keyboard.press('Control+O'));
    await expect(title(page)).toHaveText(`${name}.bp`);
    await expect.poll(async () => (await state(page)).busy).toBeNull();
  }
  const listed = names.map((name) => `${name}.bp`).reverse();
  await expect.poll(() => recentNames(page)).toEqual(listed);

  await load(page);
  await expect(rows(page)).toHaveCount(names.length);
}

const errors = new WeakMap<Page, string[]>();

test.beforeEach(({ page }) => {
  const seen: string[] = [];
  errors.set(page, seen);
  page.on('console', (msg) => msg.type() === 'error' && seen.push(msg.text()));
  page.on('pageerror', (err) => seen.push(err.message));
  page.on('dialog', (dialog) => void dialog.accept()); // the `beforeunload` box of an edited document
});

test.afterEach(({ page }) => {
  expect(errors.get(page)).toEqual([]);
});

test.describe('Open from computer', () => {
  test('opens a file and closes Home', async ({ page, browserName }, info) => {
    const files = browserName === 'chromium' ? pickers : downloads;
    await files.install(page);
    await load(page, URL_APP);
    await edit(page, 'Alpha');
    const { file } = await files.save(page, info, () => page.keyboard.press('Control+S'));

    await load(page);
    await expect(page.getByRole('button', { name: 'Open from computer…' })).toBeVisible();
    await files.open(page, file, () => openButton(page).click());

    await expectOpened(page, 'Untitled.bp', 'Alpha');
  });

  test('a cancelled picker leaves Home open with the focus on the button', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'the fake picker can be cancelled; a native file input cannot');
    await pickers.install(page);
    await load(page);
    const before = await json(page);

    await openButton(page).click(); // no file chosen: the picker rejects with AbortError
    await expect.poll(async () => (await state(page)).busy).toBeNull();

    await expect(home(page)).toBeVisible();
    await expect(openButton(page)).toBeFocused();
    await expect(page.getByTestId('error-dialog')).toHaveCount(0);
    expect(await json(page)).toBe(before);
  });
});

test.describe('recent files', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'File System Access: Chromium only (ADR 0022)');

  test.beforeEach(async ({ page }) => {
    await pickers.install(page);
  });

  test('the empty line shows when there are no recent files', async ({ page }) => {
    await load(page);

    await expect(emptyLine(page)).toHaveText('No recent files.');
    await expect(recent(page).getByRole('heading', { name: 'Recent' })).toBeVisible();
    await expect(recent(page).getByRole('list')).toHaveCount(0);
    expect(await recentNames(page)).toEqual([]);
  });

  test('a recent file opens: its row survives a reload and closes Home', async ({ page }, info) => {
    await setUpRecent(page, info, ['alpha', 'beta']);

    await expect(page.getByRole('list', { name: 'Recent' })).toBeVisible();
    await expect(row(page, 0)).toContainText('beta.bp');
    await expect(row(page, 1)).toContainText('alpha.bp');
    await expect(row(page, 1).locator('time')).toHaveText('Mar 1, 2026');
    await expect(row(page, 1)).toHaveAccessibleName(/alpha\.bp\s*Mar 1, 2026/);
    await expect(emptyLine(page)).toHaveCount(0);

    await row(page, 1).click();
    await expectOpened(page, 'alpha.bp', 'alpha');
    await expect.poll(() => recentNames(page)).toEqual(['alpha.bp', 'beta.bp']);
  });

  // No ’ in this title: it names the user data folder, and then Chromium's origin private file system fails to save.
  test('the row of the current document only closes Home', async ({ page }, info) => {
    await setUpRecent(page, info, ['alpha']);
    await row(page, 0).click();
    await expectOpened(page, 'alpha.bp', 'alpha');
    await edit(page, 'Unsaved');
    const before = await json(page);

    await page.getByTestId('app-menu-button').click();
    await page.getByTestId('app-menu-item-file').click();
    await page.getByTestId('app-menu-item-file.newFromHome').click();
    await row(page, 0).click();

    await expect(home(page)).toHaveCount(0);
    await expect(page.getByTestId('unsaved-dialog')).toHaveCount(0);
    await expect(main(page)).toBeFocused();
    expect(await json(page)).toBe(before);
  });

  test('cancelling the unsaved-changes prompt keeps Home and the document', async ({ page }, info) => {
    await setUpRecent(page, info, ['alpha']);
    await page.getByTestId('home-close').click();
    await edit(page, 'Unsaved');
    const before = await json(page);
    await page.getByTestId('app-menu-button').click();
    await page.getByTestId('app-menu-item-file').click();
    await page.getByTestId('app-menu-item-file.newFromHome').click();

    await row(page, 0).click();
    await page.getByTestId('unsaved-cancel').click();

    await expect(page.getByTestId('unsaved-dialog')).toHaveCount(0);
    await expect(home(page)).toBeVisible();
    await expect(row(page, 0)).toBeFocused();
    expect(await json(page)).toBe(before);
  });

  // Section 9: the focus goes to the row that took its place, else the previous row, else Open from computer. Rows are
  // newest first: gamma (0), beta (1), alpha (2).
  for (const { what, names, index, left, focus } of [
    {
      what: 'the row that took its place',
      names: ['alpha', 'beta', 'gamma'],
      index: 1,
      left: ['gamma.bp', 'alpha.bp'],
      focus: (page: Page) => row(page, 1),
    },
    {
      what: 'the previous row when it was last',
      names: ['alpha', 'beta', 'gamma'],
      index: 2,
      left: ['gamma.bp', 'beta.bp'],
      focus: (page: Page) => row(page, 1),
    },
    { what: 'Open from computer when it was the only one', names: ['alpha'], index: 0, left: [], focus: openButton },
  ]) {
    test(`a missing file removes its row, and the focus moves to ${what}`, async ({ page }, info) => {
      await setUpRecent(page, info, names);
      const listed = [...names].reverse().map((name) => `${name}.bp`);
      await removeFile(page, listed[index]!);
      const before = await json(page);

      await row(page, index).click();
      await expect(page.getByTestId('error-dialog-title')).toHaveText('Can’t open the file');
      await expect(page.getByTestId('error-dialog-message')).toContainText('couldn’t be found');
      await expect(page.getByTestId('error-dialog-recent')).toHaveText('It has been removed from Open Recent.');
      await page.getByTestId('error-dialog-ok').click();

      await expect(home(page)).toBeVisible();
      await expect(focus(page)).toBeFocused();
      await expect(rows(page)).toHaveCount(left.length);
      for (const [position, name] of left.entries()) {
        await expect(row(page, position)).toContainText(name);
      }
      if (left.length === 0) {
        await expect(emptyLine(page)).toHaveText('No recent files.');
      }
      await expect.poll(() => recentNames(page)).toEqual(left);
      expect(await json(page)).toBe(before);
      // The app logs the failed open: that line, and nothing else.
      expect(errors.get(page)!.splice(0)).toEqual([expect.stringContaining('open failed. {code: not_found')]);
    });
  }

  test('the list is one tab stop; Up, Down, Home and End move without wrapping', async ({ page }, info) => {
    await setUpRecent(page, info, ['alpha', 'beta', 'gamma']);

    await page.getByTestId('home-custom-create').focus();
    await page.keyboard.press('Tab');
    await expect(openButton(page)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(row(page, 0)).toBeFocused();

    for (const [key, index] of [
      ['ArrowUp', 0],
      ['ArrowDown', 1],
      ['ArrowDown', 2],
      ['ArrowDown', 2],
      ['ArrowUp', 1],
      ['End', 2],
      ['Home', 0],
      ['ArrowDown', 1],
    ] as const) {
      await page.keyboard.press(key);
      await expect(row(page, index), key).toBeFocused();
    }

    // One tab stop, which remembers its row.
    await page.keyboard.press('Shift+Tab');
    await expect(openButton(page)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(row(page, 1)).toBeFocused();
    for (const index of [0, 1, 2]) {
      await expect(row(page, index)).toHaveAttribute('tabindex', index === 1 ? '0' : '-1');
    }

    await page.keyboard.press('Enter');
    await expectOpened(page, 'beta.bp', 'beta');
  });

  test('Space opens the focused row', async ({ page }, info) => {
    await setUpRecent(page, info, ['alpha', 'beta']);
    await row(page, 0).focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press(' ');
    await expectOpened(page, 'alpha.bp', 'alpha');
  });
});

test.describe('where the browser can’t reopen files', () => {
  test.beforeEach(async ({ page }) => {
    await downloads.install(page);
  });

  test('the unsupported line stands in place of the list', async ({ page }) => {
    await load(page);

    await expect(emptyLine(page)).toHaveText('This browser can’t reopen files. Use Open instead.');
    await expect(recent(page).getByRole('list')).toHaveCount(0);
    await expect(openButton(page)).toBeVisible();
  });
});
