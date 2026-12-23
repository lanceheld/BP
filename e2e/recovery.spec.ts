import type { Page } from '@playwright/test';
import { expect, test } from './support/persistent';
import { readFileSync } from 'node:fs';
import { WEB_PORT } from './ports';

// Recovery copies and the restore prompt (issue #9, slice 9a; ADR 0021 "Tests", docs/ui/recovery-prompt.md). The store
// is the browser's own IndexedDB and Web Locks. Each test has a fresh context, so it starts with no copy.
type Hooks = {
  document: {
    dispatch(type: string, args: unknown): void;
    json(): string;
    state(): { name: string; edited: boolean; hasHandle: boolean; busy: string | null };
    recovery(): { phase: 'checking' | 'ready'; writes: number; lastError: string | null };
  };
};
type TestWindow = { __bpTest?: Hooks };

const URL_APP = `http://127.0.0.1:${WEB_PORT}/?os=windows&home=0`;
/** Noon, local time, so five minutes earlier is the same day. */
const NOW = new Date(2026, 2, 10, 12, 0, 0);

const fixture = JSON.parse(readFileSync(new URL('./fixtures/render-basic.bp', import.meta.url), 'utf8')) as {
  nodes: Record<string, Record<string, unknown>>;
};

const prompt = (page: Page) => page.getByTestId('recovery-dialog');
const title = (page: Page) => page.getByTestId('doc-title');

const json = (page: Page) => page.evaluate(() => (window as unknown as TestWindow).__bpTest!.document.json());
const recovery = (page: Page) => page.evaluate(() => (window as unknown as TestWindow).__bpTest!.document.recovery());

/** Waits for the hooks, and then for the recovery check: it has finished, or it is asking. */
async function ready(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    try {
      const phase = (window as unknown as TestWindow).__bpTest!.document.recovery().phase; // `!`: also with the prompt up
      return phase === 'ready' || document.querySelector('[data-testid="recovery-dialog"]') !== null;
    } catch {
      return false; // the hooks aren't registered yet
    }
  });
}

async function load(page: Page): Promise<void> {
  page.on('dialog', (dialog) => void dialog.accept()); // the `beforeunload` box of an edited document
  await page.goto(URL_APP);
  await ready(page);
}

/** Adds an artboard through the real editor and returns the document. */
async function edit(page: Page, name: string): Promise<string> {
  const node = { ...fixture.nodes.board, id: `id-${name}`, name, children: [] };
  await page.evaluate((n) => {
    const { document: hooks } = (window as unknown as TestWindow).__bpTest!;
    const { pages } = JSON.parse(hooks.json()) as { pages: { id: string }[] };
    hooks.dispatch('node.insert', { parentId: pages[0]!.id, node: n });
  }, node);
  return json(page);
}

/** Waits until the copy is written. */
async function written(page: Page, writes = 1): Promise<void> {
  await expect.poll(async () => (await recovery(page)).writes, { timeout: 15_000 }).toBeGreaterThanOrEqual(writes);
  expect((await recovery(page)).lastError).toBeNull();
}

/** A real click first: browsers show the `beforeunload` box only on a page the user has touched. */
async function reload(page: Page): Promise<void> {
  await page.getByTestId('doc-title').click();
  await page.reload();
  await ready(page);
}

async function expectBlank(page: Page): Promise<void> {
  await expect.poll(async () => (await recovery(page)).phase).toBe('ready');
  await expect(prompt(page)).toHaveCount(0);
  await expect(title(page)).toHaveText('Untitled');
  await expect(title(page)).toHaveAttribute('data-edited', 'false');
  expect(Object.keys((JSON.parse(await json(page)) as { nodes: object }).nodes)).toEqual([]);
}

/** Saves with Ctrl+S, as `Untitled.bp`: a mocked picker over the origin private file system, or a real download. */
async function save(page: Page, browserName: string): Promise<void> {
  const download = browserName === 'chromium' ? null : page.waitForEvent('download');
  await page.keyboard.press('Control+S');
  await download;
  await expect(title(page)).toHaveText('Untitled.bp');
  await expect(title(page)).toHaveAttribute('data-edited', 'false');
}

/** How many copies are stored. */
const copies = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const open = indexedDB.open('bp-recovery');
        open.onsuccess = () => {
          const count = open.result.transaction('meta').objectStore('meta').count();
          count.onsuccess = () => {
            open.result.close();
            resolve(count.result);
          };
        };
      }),
  );

test.beforeEach(async ({ context, browserName }) => {
  await context.addInitScript((chromium) => {
    if (chromium) {
      // The picker's handles write for real. The other browsers have no pickers and download (ADR 0014 §5).
      Object.assign(window, {
        showSaveFilePicker: async (options: { suggestedName: string }) =>
          (await navigator.storage.getDirectory()).getFileHandle(options.suggestedName, { create: true }),
      });
    }
  }, browserName === 'chromium');
});

test('edit, reload without saving, restore: the same document, edited, under its name', async ({
  page,
  browserName,
}) => {
  await page.clock.setFixedTime(NOW);
  await load(page);
  await edit(page, 'First');
  await save(page, browserName);
  // The save deletes any copy of 'First'; once it is gone, no earlier write is still under way.
  await expect.poll(() => copies(page)).toBe(0);
  const { writes } = await recovery(page);
  const edited = await edit(page, 'Second');
  await written(page, writes + 1);

  await page.clock.setFixedTime(new Date(NOW.getTime() + 5 * 60_000));
  await reload(page);

  const dialog = page.getByRole('alertdialog', { name: 'Restore your unsaved work?' });
  await expect(dialog).toContainText('“Untitled.bp” had unsaved changes');
  await expect(page.getByTestId('recovery-time')).toHaveText('5 minutes ago');
  await expect(page.getByTestId('recovery-time')).toHaveAttribute('datetime', NOW.toISOString());
  await expect(page.getByTestId('recovery-restore')).toBeFocused();
  await expect(page.getByTestId('workspace')).toHaveAttribute('inert', '');

  await page.getByTestId('recovery-restore').click();

  await expect(prompt(page)).toHaveCount(0);
  await expect(page.locator('main')).toBeFocused();
  await expect(title(page)).toHaveAttribute('data-edited', 'true');
  await expect(page).toHaveTitle('* Untitled.bp - Blank Page');
  expect(await json(page)).toBe(edited);
  expect(await page.evaluate(() => (window as unknown as TestWindow).__bpTest!.document.state())).toMatchObject({
    name: 'Untitled.bp',
    edited: true,
    hasHandle: false,
  });

  // Not saved since, so it is offered again: the copy is this window's now.
  await written(page);
  await reload(page);
  await expect(prompt(page)).toBeVisible();
  await page.keyboard.press('Escape'); // never discards
  await expect(prompt(page)).toHaveCount(0);
  expect(await json(page)).toBe(edited);
});

test('discard: a blank document, and no prompt after the next reload', async ({ page }) => {
  await load(page);
  await edit(page, 'Gone');
  await written(page);
  await reload(page);
  await expect(prompt(page)).toContainText('“Untitled” had unsaved changes');

  await page.getByTestId('recovery-discard').click();

  await expectBlank(page);
  await expect(page.locator('main')).toBeFocused();
  await page.reload();
  await ready(page);
  await expectBlank(page);
});

test('a saved document, then reload: no prompt', async ({ page, browserName }) => {
  await load(page);
  await edit(page, 'Kept');
  await written(page);
  await save(page, browserName);

  // The copy is deleted right after the save, without a sign in the page.
  await expect.poll(() => copies(page)).toBe(0);
  await reload(page);
  await expectBlank(page);
});

test('two tabs: a reload offers that tab’s copy and leaves the other one', async ({ page, context }) => {
  await load(page);
  const other = await context.newPage();
  await load(other);
  const mine = await edit(page, 'Mine');
  const theirs = await edit(other, 'Theirs');
  await written(page);
  await written(other);

  await reload(page);
  await page.getByTestId('recovery-restore').click();
  await expect(prompt(page)).toHaveCount(0);
  expect(await json(page)).toBe(mine);
  expect(await json(other)).toBe(theirs);

  await reload(other);
  await other.getByTestId('recovery-restore').click();
  await expect(prompt(other)).toHaveCount(0);
  expect(await json(other)).toBe(theirs);
});
