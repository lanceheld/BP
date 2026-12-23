import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { WEB_PORT } from './ports';
import { appReady } from './support/ready';

const fixture = JSON.parse(readFileSync(new URL('./fixtures/render-basic.bp', import.meta.url), 'utf8')) as {
  nodes: Record<string, Record<string, unknown>>;
};

// The in-app menu in the web build (issue #11, slice 11b; docs/ui/app-menu.md section 13). The editor is the real one,
// reached through `__bpTest.document`. The screenshots of each menu are in baselines.spec.ts (opt-in, not CI).
type Hooks = {
  document: {
    dispatch(type: string, args: unknown): void;
    json(): string;
    selection(): string[];
    state(): { busy: string | null };
  };
};
type TestWindow = { __bpTest?: Hooks };

const url = (os: string) => `http://127.0.0.1:${WEB_PORT}/?os=${os}&home=0`;
const TOP = [
  ['file', 'File'],
  ['edit', 'Edit'],
  ['object', 'Object'],
  ['plugins', 'Plugins'],
  ['view', 'View'],
  ['window', 'Window'],
  ['help', 'Help'],
] as const;

async function load(page: Page, os = 'windows'): Promise<void> {
  await page.goto(url(os));
  await page.waitForFunction(() => {
    try {
      return (window as unknown as TestWindow).__bpTest?.document.state() !== undefined;
    } catch {
      return false;
    }
  });
  await appReady(page);
}

const item = (page: Page, id: string) => page.getByTestId(`app-menu-item-${id}`);
const json = (page: Page) => page.evaluate(() => (window as unknown as TestWindow).__bpTest!.document.json());
const roots = (page: Page) => page.getByTestId('app-menu-panel-root').getByRole('menuitem');

test.describe('each top-level menu opens', () => {
  for (const [id, label] of TOP) {
    test(label, async ({ page }) => {
      await load(page);
      const button = page.getByTestId('app-menu-button');
      await button.click();
      await expect(button).toHaveAttribute('aria-expanded', 'true');
      const root = page.getByTestId('app-menu-panel-root');
      await expect(root).toBeVisible();
      await expect(root).toHaveAttribute('role', 'menu');
      await expect(roots(page)).toHaveText(TOP.map(([, name]) => name));
      await expect(root.getByRole('menuitem', { name: 'Blank Page' })).toHaveCount(0);
      const box = (await root.boundingBox())!;
      expect(Math.abs(box.x - 8)).toBeLessThanOrEqual(1);
      expect(Math.abs(box.y - 40)).toBeLessThanOrEqual(1);

      const row = item(page, id);
      await row.hover();
      const sub = page.getByTestId(`app-menu-panel-${id}`);
      await expect(sub).toBeVisible({ timeout: 1000 });
      await expect(sub).toHaveAttribute('role', 'menu');
      await expect(sub).toHaveAttribute('aria-label', label);
      await expect(row).toHaveAttribute('aria-expanded', 'true');
      const parentTop = (await row.boundingBox())!.y;
      const firstTop = (await sub.getByRole('menuitem').first().boundingBox())!.y;
      expect(Math.abs(firstTop - parentTop)).toBeLessThanOrEqual(5);

      if (id === 'file') {
        await expect(sub.locator('.bp-menu-label')).toHaveText([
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
        ]);
        await expect(item(page, 'app.exit')).toHaveCount(0); // a web page can't close itself
      }
      if (id === 'help') {
        await expect(sub.locator('.bp-menu-label').last()).toHaveText('About Blank Page');
      }

      await page.keyboard.press('Escape');
      await expect(sub).toHaveCount(0);
      await expect(row).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(root).toHaveCount(0);
      await expect(button).toBeFocused();
      await expect(button).toHaveAttribute('aria-expanded', 'false');
    });
  }

  test('on a Mac browser: the button and the same seven rows, with Mac keys', async ({ page }) => {
    await load(page, 'mac');
    await page.getByTestId('app-menu-button').click();
    await expect(roots(page)).toHaveText(TOP.map(([, name]) => name));
    await item(page, 'edit').click();
    await expect(item(page, 'edit.undo')).toContainText('⌘Z');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await load(page, 'windows');
    await page.getByTestId('app-menu-button').click();
    await item(page, 'edit').click();
    await expect(item(page, 'edit.undo')).toContainText('Ctrl+Z');
  });
});

test('items enable and disable with the document state', async ({ page }) => {
  await load(page);
  const button = page.getByTestId('app-menu-button');
  const openEdit = async () => {
    await button.click();
    await item(page, 'edit').click();
  };

  await openEdit();
  for (const id of ['edit.undo', 'edit.redo', 'edit.delete', 'edit.cut']) {
    await expect(item(page, id), id).toHaveAttribute('aria-disabled', 'true');
  }
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  const node = { ...fixture.nodes.board, id: 'menu-board', name: 'Menu board', children: [] };
  await page.evaluate((node) => {
    const { document: hooks } = (window as unknown as TestWindow).__bpTest!;
    const { pages } = JSON.parse(hooks.json()) as { pages: { id: string }[] };
    hooks.dispatch('node.insert', { parentId: pages[0]!.id, node });
  }, node);
  const created = await json(page);
  expect(created).toContain('Menu board');

  await openEdit();
  await expect(item(page, 'edit.undo')).not.toHaveAttribute('aria-disabled', 'true');
  const undoText = await item(page, 'edit.undo').locator('.bp-menu-label').innerText();
  expect(undoText.startsWith('Undo ')).toBe(true);
  expect(undoText.length).toBeGreaterThan('Undo'.length);
  await expect(item(page, 'edit.delete')).not.toHaveAttribute('aria-disabled', 'true');
  await expect(item(page, 'edit.redo')).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await button.click();
  await item(page, 'file').click();
  await expect(item(page, 'file.save')).not.toHaveAttribute('aria-disabled', 'true');
  await expect(item(page, 'file.revert')).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  await openEdit();
  await item(page, 'edit.undo').click();
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.getByRole('main')).toBeFocused();
  expect(await json(page)).not.toContain('Menu board');

  await openEdit();
  await expect(item(page, 'edit.undo')).toHaveAttribute('aria-disabled', 'true');
  await expect(item(page, 'edit.redo')).not.toHaveAttribute('aria-disabled', 'true');
  expect((await item(page, 'edit.redo').locator('.bp-menu-label').innerText()).startsWith('Redo ')).toBe(true);
  await item(page, 'edit.redo').click();
  expect(await json(page)).toContain('Menu board');

  // Redo selects what it restored, so Delete is enabled.
  await openEdit();
  await item(page, 'edit.delete').click();
  expect(await json(page)).not.toContain('Menu board');
  expect(await page.evaluate(() => (window as unknown as TestWindow).__bpTest!.document.selection())).toEqual([]);
  await openEdit();
  await expect(item(page, 'edit.delete')).toHaveAttribute('aria-disabled', 'true');

  // With the menu open, Mod+S starts no save and leaves it open.
  await page.keyboard.press('Control+s');
  expect(await page.evaluate(() => (window as unknown as TestWindow).__bpTest!.document.state().busy)).toBeNull();
  await expect(page.getByTestId('app-menu-panel-edit')).toBeVisible();

  // A click on a disabled row does nothing, and the menu stays open; so does Enter on it from the keyboard.
  await item(page, 'edit.cut').click({ force: true }); // aria-disabled, so not "enabled" for Playwright
  await expect(page.getByTestId('app-menu-panel-edit')).toBeVisible();
  await item(page, 'edit.undo').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(item(page, 'edit.cut')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('app-menu-panel-edit')).toBeVisible();
  await expect(item(page, 'edit.cut')).toBeFocused();
});

test('holding Enter on the menu button runs no command', async ({ page }) => {
  await load(page);
  const node = { ...fixture.nodes.board, id: 'held-board', name: 'Held board', children: [] };
  await page.evaluate((node) => {
    const { document: hooks } = (window as unknown as TestWindow).__bpTest!;
    const { pages } = JSON.parse(hooks.json()) as { pages: { id: string }[] };
    hooks.dispatch('node.insert', { parentId: pages[0]!.id, node });
  }, node);
  await page.getByTestId('app-menu-button').focus();
  // One press opens the menu on File; a held key then sends repeats, which must not open File, run New or press anything.
  await page.keyboard.down('Enter');
  for (let i = 0; i < 5; i++) {
    await page.keyboard.down('Enter');
  }
  await page.keyboard.up('Enter');
  await expect(page.getByTestId('app-menu-panel-root')).toBeVisible();
  await expect(page.getByTestId('app-menu-panel-file')).toHaveCount(0);
  await expect(page.getByTestId('app-menu-item-file')).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0); // an edited document: a New that ran would have asked
  expect(await json(page)).toContain('Held board');
  expect(await page.evaluate(() => (window as unknown as TestWindow).__bpTest!.document.state().busy)).toBeNull();
});

// The dialog that New opens has Save focused, so a key still down from the menu row must not press it.
for (const key of ['Enter', 'Space']) {
  test(`holding ${key} on New leaves the unsaved-changes dialog unanswered`, async ({ page }) => {
    await load(page);
    let downloads = 0; // what an accidental Save does when there is no file picker
    page.on('download', () => downloads++);
    await page.evaluate(() => {
      const w = window as unknown as { pickerCalls: number };
      w.pickerCalls = 0;
      if ('showSaveFilePicker' in window) {
        Object.assign(window, {
          showSaveFilePicker: () => {
            w.pickerCalls++;
            return Promise.reject(new DOMException('', 'AbortError'));
          },
        });
      }
    });
    const node = { ...fixture.nodes.board, id: 'held-board', name: 'Held board', children: [] };
    await page.evaluate((node) => {
      const { document: hooks } = (window as unknown as TestWindow).__bpTest!;
      const { pages } = JSON.parse(hooks.json()) as { pages: { id: string }[] };
      hooks.dispatch('node.insert', { parentId: pages[0]!.id, node });
    }, node);

    await page.getByTestId('app-menu-button').focus();
    await page.keyboard.press('ArrowDown');
    await expect(item(page, 'file')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(item(page, 'file.new')).toBeFocused();
    await page.keyboard.down(key);
    const save = page.getByTestId('unsaved-save');
    await expect(save).toBeFocused();
    for (let i = 0; i < 5; i++) {
      await page.keyboard.down(key); // an auto-repeat
    }
    await page.keyboard.up(key);

    await expect(page.getByTestId('unsaved-dialog')).toBeVisible();
    await expect(save).toBeFocused();
    expect(await json(page)).toContain('Held board');
    expect(await page.evaluate(() => (window as unknown as { pickerCalls: number }).pickerCalls)).toBe(0);
    expect(downloads).toBe(0);

    // A new press of the same key does answer it.
    await page.getByTestId('unsaved-discard').focus();
    await page.keyboard.press(key);
    await expect(page.getByTestId('unsaved-dialog')).toHaveCount(0);
    await expect.poll(() => json(page)).not.toContain('Held board');
  });
}
