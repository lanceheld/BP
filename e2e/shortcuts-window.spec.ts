import { expect, test, type Page } from '@playwright/test';
import { DESKTOP_PORT } from './ports';
import { artboard } from './support/doc';
import { closeHome } from './support/home';
import { hooks } from './support/hooks';
import { pressKeys, type Keys } from './support/keys';
import { idle, open, pageErrors } from './support/page';
import { appReady } from './support/ready';

// The Keyboard Shortcuts window in the web build (issue #12, slice 12d; docs/ui/keyboard-shortcuts-window.md section 7).
// The list is read against `__bpTest.keymap.bindings()`, and keys pressed under it against `__bpTest.keymap.log()`.
// The last block drives the two things only a desktop app has (the macOS menu bar and a window close request) through
// the desktop build with a stand-in for Tauri, as native-menu.spec.ts and exit.spec.ts do.

type Os = 'mac' | 'windows' | 'linux';
const OSES: readonly Os[] = ['mac', 'windows', 'linux'];

const item = (page: Page, id: string) => page.getByTestId(`app-menu-item-${id}`);
const dialog = (page: Page) => page.getByTestId('shortcuts-dialog');
const list = (page: Page) => page.getByTestId('shortcuts-list');
const close = (page: Page) => page.getByTestId('shortcuts-close');
const row = (page: Page, id: string) => page.getByTestId(`shortcuts-row-${id}`);
const menuButton = (page: Page) => page.getByTestId('app-menu-button');
const log = (page: Page) => hooks(page, (h) => h.keymap.log());
const scrollTop = (page: Page) => list(page).evaluate((el) => el.scrollTop);

async function load(page: Page, os: Os): Promise<void> {
  await open(page, { os });
  await page.waitForFunction(() => {
    try {
      // Both getters throw until `App` has registered them.
      return window.__bpTest?.document.state() !== undefined && window.__bpTest.keymap.bindings().length > 0;
    } catch {
      return false;
    }
  });
}

async function expectOpen(page: Page): Promise<void> {
  await expect(dialog(page)).toBeVisible();
  await expect(list(page)).toBeFocused();
}

/** Help > Keyboard Shortcuts… with the mouse. */
async function openWithPointer(page: Page): Promise<void> {
  await menuButton(page).click();
  await item(page, 'help').click();
  await item(page, 'help.shortcuts').click();
  await expectOpen(page);
}

/** The same from the keyboard: End for Help, the last menu, then into it and Enter on the row. */
async function openWithKeyboard(page: Page): Promise<void> {
  await menuButton(page).focus();
  await page.keyboard.press('ArrowDown');
  await expect(item(page, 'file')).toBeFocused();
  await page.keyboard.press('End');
  await expect(item(page, 'help')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('app-menu-panel-help')).toBeVisible();
  // Focused directly: the number of rows above it differs by OS.
  await item(page, 'help.shortcuts').focus();
  await page.keyboard.press('Enter');
  await expectOpen(page);
}

const HEADINGS: Readonly<Record<Os, readonly string[]>> = {
  mac: ['Tools', 'File', 'Edit', 'Object', 'View', 'Window'],
  windows: ['Tools', 'File', 'Edit', 'Object', 'View', 'Window', 'Help'],
  linux: ['Tools', 'File', 'Edit', 'Object', 'View', 'Window', 'Help'],
};

interface Sample {
  id: string;
  label: string;
  planned?: true;
  mac: readonly [shown: string, spoken: string] | null;
  other: readonly [shown: string, spoken: string] | null;
}

/** Representative rows of every group: a plain label, submenu prefixes, overrides and both OS-only commands. */
const SAMPLES: readonly Sample[] = [
  { id: 'tool.select', label: 'Select', planned: true, mac: ['V', 'V'], other: ['V', 'V'] },
  { id: 'file.save', label: 'Save', mac: ['⌘S', 'Command S'], other: ['Ctrl+S', 'Control S'] },
  { id: 'file.saveAs', label: 'Save As', mac: ['⇧⌘S', 'Command Shift S'], other: ['Ctrl+Shift+S', 'Control Shift S'] },
  {
    id: 'file.export.batch',
    label: 'Export: Batch',
    planned: true,
    mac: ['⇧⌘E', 'Command Shift E'],
    other: ['Ctrl+Shift+E', 'Control Shift E'],
  },
  { id: 'edit.undo', label: 'Undo', mac: ['⌘Z', 'Command Z'], other: ['Ctrl+Z', 'Control Z'] },
  { id: 'edit.delete', label: 'Delete', mac: ['⌫', 'Backspace'], other: ['Delete', 'Delete'] },
  {
    id: 'object.align.left',
    label: 'Align: Left',
    planned: true,
    mac: ['⌃⌘←', 'Control Command Left Arrow'],
    other: ['Ctrl+Shift+Left', 'Control Shift Left Arrow'],
  },
  { id: 'view.zoom100', label: 'Zoom to 100%', mac: ['⌘1', 'Command 1'], other: ['Ctrl+1', 'Control 1'] },
  {
    id: 'view.squareGrid',
    label: 'Show / Hide Square Grid',
    planned: true,
    mac: ["⌘'", 'Command Quote'],
    other: ["Ctrl+'", 'Control Quote'],
  },
  {
    id: 'view.panel.layers',
    label: 'Show / Hide Layers Panel',
    mac: ['⌘Y', 'Command Y'],
    other: ['Ctrl+Y', 'Control Y'],
  },
  {
    id: 'window.recordPreview',
    label: 'Start / Stop Recording',
    planned: true,
    mac: ['⌃⌘R', 'Control Command R'],
    other: null,
  },
  { id: 'help.docs', label: 'Blank Page Help', planned: true, mac: null, other: ['F1', 'F1'] },
];

for (const os of OSES) {
  test.describe(`keyboard shortcuts window on ${os}`, () => {
    test.afterEach(({ page }) => {
      expect(pageErrors.get(page) ?? []).toEqual([]);
    });

    test('opens from Help with its groups and the keys of this OS', async ({ page }) => {
      await load(page, os);
      await openWithPointer(page);
      await expect(page.getByRole('dialog', { name: 'Keyboard Shortcuts' })).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(1);
      await expect(page.getByRole('region', { name: 'Shortcut list' })).toBeFocused();
      await expect(page.getByTestId('app-menu-panel-root')).toHaveCount(0);
      await expect(close(page)).toHaveText('Close');
      await expect(dialog(page).getByRole('heading', { level: 3 })).toHaveText([...HEADINGS[os]]);
      for (const heading of HEADINGS[os]) {
        await expect(dialog(page).getByRole('table', { name: heading, exact: true })).toBeVisible();
      }

      for (const sample of SAMPLES) {
        const keys = os === 'mac' ? sample.mac : sample.other;
        if (keys === null) {
          await expect(row(page, sample.id), sample.id).toHaveCount(0);
          continue;
        }
        await expect(row(page, sample.id).getByRole('rowheader'), sample.id).toHaveText(
          sample.planned ? `${sample.label} Not yet available` : sample.label,
        );
        await expect(row(page, sample.id).locator('kbd'), sample.id).toHaveText(keys[0]);
        await expect(row(page, sample.id).locator('kbd'), sample.id).toHaveAttribute('aria-hidden', 'true');
        await expect(row(page, sample.id).locator('td .bp-visually-hidden'), sample.id).toHaveText(keys[1]);
      }
    });

    test('lists every bound command once and no unbound one', async ({ page }) => {
      await load(page, os);
      const bound = await hooks(page, (h) =>
        h.keymap
          .bindings()
          .filter((b) => b.primary)
          .map((b) => b.id),
      );
      expect(bound.length).toBeGreaterThan(60);
      await openWithPointer(page);
      const listed = await dialog(page)
        .locator('[data-testid^="shortcuts-row-"]')
        .evaluateAll((rows) => rows.map((r) => r.getAttribute('data-testid')!.replace('shortcuts-row-', '')));
      expect([...listed].sort()).toEqual([...bound].sort());
      // Real commands, in the menus, that have no key.
      for (const id of ['help.shortcuts', 'file.revert', 'app.exit']) {
        await expect(row(page, id), id).toHaveCount(0);
      }
      // Nothing in a row can be clicked or focused.
      await expect(list(page).locator('button, a, input, [tabindex]')).toHaveCount(0);
    });

    test('the list scrolls from the keyboard and Tab wraps between it and Close', async ({ page }) => {
      await load(page, os);
      await openWithPointer(page);
      expect(await scrollTop(page)).toBe(0);
      await page.keyboard.press('PageDown');
      await expect.poll(() => scrollTop(page)).toBeGreaterThan(0);

      // A browser may still be animating one scroll and drop a key that arrives during it. Each of these keys can be
      // pressed again without changing what is checked, so each is pressed until it takes effect.
      const press = (key: string, check: () => Promise<void>) =>
        expect(async () => {
          await page.keyboard.press(key);
          await check();
        }).toPass();
      const fromEnd = () => list(page).evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
      await press('End', async () => expect(await fromEnd()).toBeLessThan(1));
      await press('Home', async () => expect(await scrollTop(page)).toBe(0));
      await press('ArrowDown', async () => expect(await scrollTop(page)).toBeGreaterThan(0));

      for (const key of ['Tab', 'Shift+Tab']) {
        for (let round = 0; round < 2; round++) {
          await page.keyboard.press(key);
          await expect(close(page), `${key}: list to Close`).toBeFocused();
          await page.keyboard.press(key);
          await expect(list(page), `${key}: Close to list`).toBeFocused();
        }
      }
    });

    test('Escape and Close close it and return focus', async ({ page }) => {
      await load(page, os);

      // Opened with the pointer: focus goes to the canvas area (app-menu.md section 5).
      await openWithPointer(page);
      await page.keyboard.press('Escape');
      await expect(dialog(page)).toHaveCount(0);
      await expect(page.getByRole('main')).toBeFocused();

      await openWithPointer(page);
      await close(page).click();
      await expect(dialog(page)).toHaveCount(0);
      await expect(page.getByRole('main')).toBeFocused();

      // Opened with the keyboard: focus goes back to the menu button.
      await openWithKeyboard(page);
      await page.keyboard.press('Escape');
      await expect(dialog(page)).toHaveCount(0);
      await expect(menuButton(page)).toBeFocused();

      for (const key of ['Enter', 'Space']) {
        await openWithKeyboard(page);
        await page.keyboard.press('Tab');
        await expect(close(page)).toBeFocused();
        await page.keyboard.press(key);
        await expect(dialog(page), `${key} on Close`).toHaveCount(0);
        await expect(menuButton(page)).toBeFocused();
        await expect(page.getByTestId('app-menu-panel-root')).toHaveCount(0);
      }
    });

    test('bound keys are blocked while it is open, and tool letters do nothing', async ({ page }) => {
      await load(page, os);
      await page.evaluate(
        (node) => {
          const doc = window.__bpTest!.document;
          const pageId = (JSON.parse(doc.json()) as { pages: { id: string }[] }).pages[0]!.id;
          doc.dispatch('node.insert', { parentId: pageId, node }); // selects it, so Delete has something to lose
        },
        artboard('board', 100, 100, 400, 300, [], { name: 'Board' }),
      );
      // A zoom that Mod+0 and Mod+1 would both change.
      await page.evaluate(() => window.__bpTest!.setViewport({ zoom: 1.5, panX: 0, panY: 0 }));
      await idle(page);
      await openWithPointer(page);

      const state = () =>
        hooks(page, (h) => ({ json: h.document.json(), selection: h.document.selection(), viewport: h.viewport() }));
      const before = await state();
      await page.evaluate(() => {
        const w = window as unknown as { __bpPrevented: boolean[]; __bpSamePage?: true };
        w.__bpPrevented = [];
        w.__bpSamePage = true; // gone after a reload
        const seen: KeyboardEvent[] = [];
        window.addEventListener(
          'keydown',
          (event) => {
            if (!['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) {
              seen.push(event);
              queueMicrotask(() => w.__bpPrevented.push(event.defaultPrevented));
            }
          },
          { capture: true },
        );
      });
      const prevented = () =>
        page.evaluate(() => (window as unknown as { __bpPrevented: boolean[] }).__bpPrevented.splice(0));

      const blocked: readonly (readonly [Keys, string])[] = [
        ['Mod+R', 'object.repeatGrid.make'],
        ['Mod+0', 'view.zoomFit'],
        ['Mod+1', 'view.zoom100'],
        ['Delete', 'edit.delete'],
      ];
      for (const [keys, id] of blocked) {
        await hooks(page, (h) => h.keymap.clear());
        await pressKeys(page, keys, os);
        await expect.poll(() => log(page), { message: keys }).toEqual([{ id, keys, outcome: 'blocked' }]);
        expect(await prevented(), `${keys} is prevented`).toEqual([true]);
      }

      await hooks(page, (h) => h.keymap.clear());
      await page.keyboard.press('v');
      await page.keyboard.press('r');
      expect(await log(page), 'tool letters are not dispatched').toEqual([]);

      expect(await state()).toEqual(before);
      expect(await page.evaluate(() => (window as unknown as { __bpSamePage?: true }).__bpSamePage)).toBe(true);
      await expectOpen(page);
    });

    test('choosing it again, or clicking outside it, leaves the one window as it is', async ({ page }) => {
      await load(page, os);
      const box = (await menuButton(page).boundingBox())!;
      await openWithPointer(page);
      // The page under a modal dialog is inert, so the menu button can't be reached: a click there is on the backdrop,
      // and it can't take the focus.
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await menuButton(page).evaluate((el) => (el as HTMLElement).focus());
      await expect(menuButton(page)).not.toBeFocused();
      await expect(page.getByTestId('app-menu-panel-root')).toHaveCount(0);
      await expect(page.getByRole('dialog')).toHaveCount(1);
      await expect(dialog(page)).toBeVisible();
      // One Escape is enough, so nothing stacked.
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);
    });

    test('at 960x600 it fits the window and only the list scrolls', async ({ page }) => {
      await page.setViewportSize({ width: 960, height: 600 });
      await load(page, os);
      await openWithPointer(page);
      const boxes = async () => ({
        dialog: (await dialog(page).boundingBox())!,
        title: (await dialog(page).getByRole('heading', { level: 2 }).boundingBox())!,
        close: (await close(page).boundingBox())!,
      });
      const before = await boxes();
      expect(before.dialog.width).toBeCloseTo(480, 0);
      expect(before.dialog.height).toBeLessThanOrEqual(552.5);
      expect(before.dialog.x).toBeGreaterThanOrEqual(0);
      expect(before.dialog.y).toBeGreaterThanOrEqual(0);
      expect(before.dialog.x + before.dialog.width).toBeLessThanOrEqual(960);
      expect(before.dialog.y + before.dialog.height).toBeLessThanOrEqual(600);
      await expect(close(page)).toBeInViewport({ ratio: 1 });
      expect(await list(page).evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
      expect(await list(page).evaluate((el) => el.scrollWidth - el.clientWidth), 'no sideways scrolling').toBe(0);
      expect(await dialog(page).evaluate((el) => el.scrollHeight - el.clientHeight)).toBeLessThanOrEqual(0);

      const last = list(page).locator('[data-testid^="shortcuts-row-"]').last();
      await expect(last).not.toBeInViewport();
      await page.keyboard.press('End');
      await expect(last).toBeInViewport({ ratio: 1 });
      expect(await boxes(), 'the title and footer stay put').toEqual(before);
      expect(await dialog(page).evaluate((el) => el.scrollTop)).toBe(0);
      expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(0);
    });
  });
}

test('it is disabled while a file command is running', async ({ page }) => {
  await page.addInitScript(() => {
    // A picker that stays open until the test cancels it. The app uses the pickers only where both exist, and Firefox
    // and WebKit have neither.
    Object.assign(window, {
      showSaveFilePicker: () => Promise.reject(new DOMException('', 'AbortError')),
      showOpenFilePicker: () =>
        new Promise((_, reject) => {
          Object.assign(window, { __bpCancelPicker: () => reject(new DOMException('', 'AbortError')) });
        }),
    });
  });
  await load(page, 'windows');
  await pressKeys(page, 'Mod+O', 'windows');
  await page.waitForFunction(() => '__bpCancelPicker' in window);
  await menuButton(page).click();
  await item(page, 'help').click();
  await expect(item(page, 'help.shortcuts')).toHaveAttribute('aria-disabled', 'true');
  await item(page, 'help.shortcuts').click({ force: true });
  await expect(dialog(page)).toHaveCount(0);

  await page.evaluate(() => (window as unknown as { __bpCancelPicker(): void }).__bpCancelPicker());
  await expect(item(page, 'help.shortcuts')).not.toHaveAttribute('aria-disabled', 'true');
  await item(page, 'help.shortcuts').click();
  await expectOpen(page);
  expect(pageErrors.get(page) ?? []).toEqual([]);
});

test.describe('in the macOS desktop app', () => {
  type Call = { cmd: string; args: Record<string, unknown> };
  type Channel = { onmessage(message: unknown): void };
  type Desktop = { calls: Call[] };

  async function loadDesktop(page: Page): Promise<void> {
    await page.addInitScript(() => {
      const calls: Call[] = [];
      const invoke = async (cmd: string, args: Record<string, unknown>) => {
        calls.push({ cmd, args });
        return cmd === 'recent_list' ? [] : null; // an empty recent files list (ADR 0022 §8)
      };
      Object.defineProperty(navigator, 'userAgentData', { get: () => undefined });
      Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' });
      Object.assign(window, { calls, __TAURI_INTERNALS__: { invoke, transformCallback: () => 1 } });
    });
    await page.goto(`http://127.0.0.1:${DESKTOP_PORT}/`);
    await expect
      .poll(async () => (await commands(page)).sort())
      .toEqual(['menu_set', 'recent_list', 'recovery_claim', 'window_guard_close']);
    await appReady(page);
    await closeHome(page);
  }

  const commands = (page: Page) => page.evaluate(() => (window as unknown as Desktop).calls.map((c) => c.cmd));

  /** Sends what Rust would send on the channel that the page passed to `cmd`. */
  const send = (page: Page, cmd: string, arg: string, message: unknown) =>
    page.evaluate(
      ([cmd, arg, message]) => {
        const call = (window as unknown as Desktop).calls.find((c) => c.cmd === cmd)!;
        (call.args[arg as string] as Channel).onmessage(message);
      },
      [cmd, arg, message] as const,
    );

  /** The last `enabled` the page sent for the Keyboard Shortcuts item, or undefined if it never changed. */
  const itemEnabled = (page: Page) =>
    page.evaluate(
      () =>
        (window as unknown as Desktop).calls
          .filter((c) => c.cmd === 'menu_update')
          .flatMap((c) => c.args.items as { id: string; enabled: boolean }[])
          .filter((i) => i.id === 'help.shortcuts')
          .at(-1)?.enabled,
    );

  test('the menu bar item opens it, is disabled while it is open, and does not stack', async ({ page }) => {
    await loadDesktop(page);
    await send(page, 'menu_set', 'onCommand', 'help.shortcuts');
    await expectOpen(page);
    await expect(row(page, 'file.save').locator('kbd')).toHaveText('⌘S');
    await expect.poll(() => itemEnabled(page)).toBe(false);

    await send(page, 'menu_set', 'onCommand', 'help.shortcuts');
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(() => itemEnabled(page)).toBe(true);
  });

  test('a window close request dismisses it and then closes', async ({ page }) => {
    await loadDesktop(page);
    await send(page, 'menu_set', 'onCommand', 'help.shortcuts');
    await expectOpen(page);

    await send(page, 'window_guard_close', 'onRequest', 1);
    await expect(dialog(page)).toHaveCount(0);
    await expect.poll(() => commands(page)).toContain('window_close');
    await expect.poll(() => commands(page)).toContain('window_close_handled');
    await expect(page.getByRole('dialog')).toHaveCount(0); // a clean document: no prompt
  });
});
