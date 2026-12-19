import { expect, test, type Page } from '@playwright/test';
import { WEB_PORT } from './ports';
import { hooks } from './support/hooks';
import { pressKeys } from './support/keys';
import { open, pageErrors } from './support/page';

const URL = `http://127.0.0.1:${WEB_PORT}/`;
const KEY = 'bp.ui.leftPanel';

const box = async (page: Page, id: string) => {
  const b = await page.getByTestId(id).boundingBox();
  expect(b, id).not.toBeNull();
  return b!;
};
const toggle = (page: Page, id: 'assets' | 'layers' | 'plugins') => page.getByTestId(`panel-toggle-${id}`);
const panel = (page: Page) => page.getByTestId('left-panel');
const resizer = (page: Page) => page.getByTestId('left-panel-resizer');

const expectPressed = async (page: Page, pressed: Array<'assets' | 'layers' | 'plugins'>) => {
  for (const id of ['assets', 'layers', 'plugins'] as const) {
    await expect(toggle(page, id), id).toHaveAttribute('aria-pressed', pressed.includes(id) ? 'true' : 'false');
  }
};

const expectCanvas = async (page: Page, width: number) => {
  await expect.poll(async () => (await box(page, 'canvas-area')).width).toBe(width);
  expect(await box(page, 'canvas-area')).toMatchObject({ x: 1440 - 240 - width, y: 40, height: 860 });
};

const stored = (page: Page) => page.evaluate((k) => localStorage.getItem(k), KEY);

// Left panel toggle, resize and persistence (issue #10, slice 10b; spec docs/ui/shell-layout.md section 11).
// Viewport is 1440x900. The left panel starts at x = 48 (toolbar column width).
test.describe('left panel', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(URL);
    await expect(page.getByTestId('workspace')).toBeVisible();
    // Fresh storage for each test (a fresh context has none; this guards against leakage on reload).
    await page.evaluate((k) => localStorage.removeItem(k), KEY);
    await page.reload();
    await expect(page.getByTestId('workspace')).toBeVisible();
  });

  // Drag the resizer by pointer from its centre to an absolute page x.
  const dragTo = async (page: Page, x: number) => {
    const b = await box(page, 'left-panel-resizer');
    const y = b.y + b.height / 2;
    await page.mouse.move(b.x + b.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 8 });
    await page.mouse.up();
  };

  test('toggle buttons: layout, names, open, switch and close', async ({ page }) => {
    // 1. Fresh storage.
    await expect(panel(page)).toBeAttached();
    await expect(panel(page)).toBeHidden();
    await expectPressed(page, []);
    await expectCanvas(page, 1152);
    expect(await box(page, 'toolbar-column')).toMatchObject({ x: 0, y: 40, width: 48, height: 860 });
    expect(await box(page, 'toolbar')).toMatchObject({ x: 0, y: 40, width: 48, height: 860 });

    // Toggle geometry: 40x40, 4px apart, x = 4, last bottom edge at y = 892. Order: Assets, Layers, Plugins.
    await expect(page.getByRole('group', { name: 'Panel toggles' })).toBeVisible();
    let top = 0;
    for (const [i, id] of (['assets', 'layers', 'plugins'] as const).entries()) {
      const b = await box(page, `panel-toggle-${id}`);
      expect(b).toMatchObject({ x: 4, width: 40, height: 40 });
      if (i > 0) {
        expect(b.y).toBe(top + 40 + 4);
      }
      top = b.y;
      await expect(toggle(page, id)).toHaveAccessibleName(id.charAt(0).toUpperCase() + id.slice(1));
      await expect(toggle(page, id)).toHaveAttribute('aria-controls', 'left-panel');
    }
    expect(top + 40).toBe(892);

    // 2. Open Layers.
    await toggle(page, 'layers').click();
    await expect(panel(page)).toBeVisible();
    await expect(page.getByRole('complementary', { name: 'Panels' })).toBeVisible();
    await expect(page.getByTestId('left-panel-title')).toHaveText('Layers');
    await expect(page.getByTestId('left-panel-empty')).toHaveText('Layers will appear here.');
    await expectPressed(page, ['layers']);
    expect(await box(page, 'left-panel')).toMatchObject({ x: 48, y: 40, width: 240, height: 860 });
    expect(await box(page, 'left-panel-header')).toMatchObject({ height: 40 });
    await expectCanvas(page, 912);
    expect(await box(page, 'toolbar')).toMatchObject({ width: 48, height: 860 });
    await expect(toggle(page, 'layers')).toBeFocused();

    // 3. Switch to Assets: only one open.
    await toggle(page, 'assets').click();
    await expect(page.getByTestId('left-panel-title')).toHaveText('Assets');
    await expectPressed(page, ['assets']);
    await expect(toggle(page, 'assets')).toBeFocused();
    await expectCanvas(page, 912);

    await toggle(page, 'plugins').click();
    await expect(page.getByTestId('left-panel-title')).toHaveText('Plugins');
    await expectPressed(page, ['plugins']);

    // 4. Click the open one again: closes.
    await toggle(page, 'plugins').click();
    await expect(panel(page)).toBeHidden();
    await expectPressed(page, []);
    await expectCanvas(page, 1152);
    await expect(toggle(page, 'plugins')).toBeFocused();
  });

  test('pointer drag resizes with clamping to 200 and 400', async ({ page }) => {
    await toggle(page, 'layers').click();
    await expect(resizer(page)).toBeVisible();
    await expect(resizer(page)).toHaveAttribute('role', 'separator');
    await expect(resizer(page)).toHaveAttribute('aria-valuenow', '240');
    await expect(resizer(page)).toHaveAttribute('aria-valuemin', '200');
    await expect(resizer(page)).toHaveAttribute('aria-valuemax', '400');

    // 5. +100px: 340.
    await dragTo(page, 48 + 240 + 100);
    await expect(resizer(page)).toHaveAttribute('aria-valuenow', '340');
    expect(Math.abs((await box(page, 'left-panel')).width - 340)).toBeLessThanOrEqual(1);
    expect(JSON.parse((await stored(page))!)).toEqual({ v: 1, open: 'layers', width: 340 });

    // Far right: 400. Far left: 200.
    await dragTo(page, 1400);
    await expect(resizer(page)).toHaveAttribute('aria-valuenow', '400');
    expect((await box(page, 'left-panel')).width).toBe(400);
    await expectCanvas(page, 752);

    await dragTo(page, 0);
    await expect(resizer(page)).toHaveAttribute('aria-valuenow', '200');
    expect((await box(page, 'left-panel')).width).toBe(200);
    await expectCanvas(page, 952);
    // No snap-to-collapse.
    await expect(panel(page)).toBeVisible();
  });

  test('keyboard resize and reset', async ({ page }) => {
    await toggle(page, 'layers').click();
    await resizer(page).focus();
    const now = (v: string) => expect(resizer(page)).toHaveAttribute('aria-valuenow', v);

    // 6. Arrows step 8, Shift steps 32, Home/End jump, Enter and double-click reset.
    await page.keyboard.press('ArrowRight');
    await now('248');
    expect((await box(page, 'left-panel')).width).toBe(248);
    await page.keyboard.press('ArrowLeft');
    await now('240');
    await page.keyboard.press('Shift+ArrowRight');
    await now('272');
    await page.keyboard.press('Shift+ArrowLeft');
    await now('240');
    await page.keyboard.press('Home');
    await now('200');
    await page.keyboard.press('ArrowLeft'); // clamped
    await now('200');
    await page.keyboard.press('End');
    await now('400');
    await page.keyboard.press('ArrowRight'); // clamped
    await now('400');
    await page.keyboard.press('Shift+ArrowRight');
    await now('400');
    await page.keyboard.press('Enter');
    await now('240');
    expect((await box(page, 'left-panel')).width).toBe(240);

    await page.keyboard.press('End');
    await now('400');
    await resizer(page).dblclick();
    await now('240');
    expect(JSON.parse((await stored(page))!)).toEqual({ v: 1, open: 'layers', width: 240 });
  });

  test('open panel and width persist across reload', async ({ page }) => {
    // 7. Width 320 (240 + 10 * 8), reload.
    await toggle(page, 'layers').click();
    await resizer(page).focus();
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press('ArrowRight');
    }
    await expect(resizer(page)).toHaveAttribute('aria-valuenow', '320');
    await page.reload();
    await expect(panel(page)).toBeVisible();
    await expect(page.getByTestId('left-panel-title')).toHaveText('Layers');
    await expectPressed(page, ['layers']);
    expect((await box(page, 'left-panel')).width).toBe(320);
    await expect(resizer(page)).toHaveAttribute('aria-valuenow', '320');
    await expectCanvas(page, 1440 - 48 - 320 - 240);

    // 8. Close, reload: stays closed. Reopen: width still 320.
    await toggle(page, 'layers').click();
    await expect(panel(page)).toBeHidden();
    await page.reload();
    await expect(page.getByTestId('workspace')).toBeVisible();
    await expect(panel(page)).toBeHidden();
    await expectPressed(page, []);
    await expectCanvas(page, 1152);
    await toggle(page, 'assets').click();
    await expect(page.getByTestId('left-panel-title')).toHaveText('Assets');
    expect((await box(page, 'left-panel')).width).toBe(320);
  });

  test('corrupt storage falls back to defaults', async ({ page }) => {
    // 9a. Unparsable JSON: closed at 240.
    await page.evaluate((k) => localStorage.setItem(k, '{nope'), KEY);
    await page.reload();
    await expect(page.getByTestId('workspace')).toBeVisible();
    await expect(panel(page)).toBeHidden();
    await expectPressed(page, []);
    await toggle(page, 'layers').click();
    expect((await box(page, 'left-panel')).width).toBe(240);

    // 9b. Bad `open`, out-of-range width: closed, clamped to 400.
    await page.evaluate((k) => localStorage.setItem(k, '{"v":1,"open":"x","width":9999}'), KEY);
    await page.reload();
    await expect(page.getByTestId('workspace')).toBeVisible();
    await expect(panel(page)).toBeHidden();
    await expectPressed(page, []);
    await toggle(page, 'layers').click();
    expect((await box(page, 'left-panel')).width).toBe(400);

    // Wrong version and non-numeric width fall back too.
    await page.evaluate((k) => localStorage.setItem(k, '{"v":2,"open":"layers","width":300}'), KEY);
    await page.reload();
    await expect(page.getByTestId('workspace')).toBeVisible();
    await expect(panel(page)).toBeHidden();
    await page.evaluate((k) => localStorage.setItem(k, '{"v":1,"open":"plugins","width":"wide"}'), KEY);
    await page.reload();
    await expect(page.getByTestId('left-panel-title')).toHaveText('Plugins');
    expect((await box(page, 'left-panel')).width).toBe(240);
  });

  test('tab order: toggles, then resizer, then canvas area', async ({ page }) => {
    // 10. The tools toolbar is empty until #15, so Assets is the first stop; Shift+Tab leaves the toggles.
    await toggle(page, 'assets').focus();
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByTestId('panel-toggles').locator(':focus')).toHaveCount(0);
    await page.keyboard.press('Tab');
    await expect(toggle(page, 'assets')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(toggle(page, 'layers')).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(toggle(page, 'plugins')).toBeFocused();

    // Closed: the next stop is outside the panel.
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('left-panel').locator(':focus')).toHaveCount(0);
    await expect(toggle(page, 'plugins')).not.toBeFocused();

    // Open: resizer follows Plugins, then the canvas area (or later content), never back into the panel.
    await toggle(page, 'plugins').click();
    await page.keyboard.press('Tab');
    await expect(resizer(page)).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(resizer(page)).not.toBeFocused();
    await expect(page.getByTestId('left-panel').locator(':focus')).toHaveCount(0);
    await page.keyboard.press('Shift+Tab');
    await expect(resizer(page)).toBeFocused();
  });
});

// Panel commands by key and menu (issue #12, slice 12b; docs/ui/shell-layout.md section 11.8.6). The keymap log is
// `__bpTest.keymap.log()`; a bubble listener on `window` records whether the app prevented the last keydown, as in
// e2e/keymap.spec.ts.
type Os = 'mac' | 'windows';
type LastKeydownWindow = { __bpLastKeydown?: { key: string; prevented: boolean } | null };

/** Opens the web build on `os` with fresh storage and the keydown recorder, and waits for the keymap hooks. */
async function openFresh(page: Page, os: Os): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as LastKeydownWindow;
    w.__bpLastKeydown = null;
    window.addEventListener('keydown', (event) => {
      if (!['Shift', 'Control', 'Alt', 'Meta', 'OS', 'AltGraph'].includes(event.key)) {
        w.__bpLastKeydown = { key: event.key, prevented: event.defaultPrevented };
      }
    });
  });
  await open(page, { os });
  await page.evaluate((k) => localStorage.removeItem(k), KEY);
  await page.reload();
  await keymapReady(page);
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-os', os);
}

async function keymapReady(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    try {
      return window.__bpTest!.keymap.bindings().length > 0;
    } catch {
      return false;
    }
  });
}

const keyLog = (page: Page) => hooks(page, (h) => h.keymap.log());
const clearKeyLog = (page: Page) =>
  page.evaluate(() => {
    window.__bpTest?.keymap.clear();
    (window as unknown as LastKeydownWindow).__bpLastKeydown = null;
  });
const lastKeydown = (page: Page) =>
  page.evaluate(() => (window as unknown as LastKeydownWindow).__bpLastKeydown ?? null);
const storedJson = async (page: Page) => JSON.parse((await stored(page)) ?? 'null') as unknown;
const title = (page: Page) => page.getByTestId('left-panel-title');
const canvasArea = (page: Page) => page.getByTestId('canvas-area');

/** The 11.8.5 table. */
const TOOLTIPS: Record<Os, { title: Record<string, string>; keys: Record<string, string | null> }> = {
  mac: {
    title: { assets: 'Assets (⇧⌘Y)', layers: 'Layers (⌘Y)', plugins: 'Plugins' },
    keys: { assets: 'Meta+Shift+Y', layers: 'Meta+Y', plugins: null },
  },
  windows: {
    title: { assets: 'Assets (Ctrl+Shift+Y)', layers: 'Layers (Ctrl+Y)', plugins: 'Plugins' },
    keys: { assets: 'Control+Shift+Y', layers: 'Control+Y', plugins: null },
  },
};

for (const os of ['mac', 'windows'] as const) {
  test.describe(`panel commands by key on ${os}`, () => {
    test.beforeEach(async ({ page }) => {
      await openFresh(page, os);
    });

    test('Mod+Y and Mod+Shift+Y toggle the panels and leave focus outside the panel alone', async ({ page }) => {
      // 1. From the canvas area, Mod+Y opens Layers at 240.
      await canvasArea(page).focus();
      await clearKeyLog(page);
      await pressKeys(page, 'Mod+Y', os);
      await expect(panel(page)).toBeVisible();
      await expect(title(page)).toHaveText('Layers');
      expect((await box(page, 'left-panel')).width).toBe(240);
      await expectPressed(page, ['layers']);
      await expectCanvas(page, 912);
      await expect(canvasArea(page)).toBeFocused();
      expect((await keyLog(page)).at(-1)).toEqual({ id: 'view.panel.layers', keys: 'Mod+Y', outcome: 'ran' });
      expect(await storedJson(page)).toEqual({ v: 1, open: 'layers', width: 240 });

      // 2. Mod+Shift+Y switches to Assets.
      await pressKeys(page, 'Mod+Shift+Y', os);
      await expect(title(page)).toHaveText('Assets');
      await expectPressed(page, ['assets']);
      await expect(canvasArea(page)).toBeFocused();

      // 3. Again: closed.
      await pressKeys(page, 'Mod+Shift+Y', os);
      await expect(panel(page)).toBeHidden();
      await expectCanvas(page, 1152);
      expect(await storedJson(page)).toMatchObject({ open: null });
      await expect(canvasArea(page)).toBeFocused();
      expect(pageErrors.get(page) ?? []).toEqual([]);
    });

    test('focus on the resizer stays on a switch and goes to the toggle on a close', async ({ page }) => {
      // 4. Layers at 400, then switch with the resizer focused.
      await canvasArea(page).focus();
      await pressKeys(page, 'Mod+Y', os);
      await resizer(page).focus();
      await page.keyboard.press('End');
      await expect(resizer(page)).toHaveAttribute('aria-valuenow', '400');
      await pressKeys(page, 'Mod+Shift+Y', os);
      await expect(title(page)).toHaveText('Assets');
      await expect(resizer(page)).toBeFocused();
      await expect(resizer(page)).toHaveAttribute('aria-valuenow', '400');

      // 5. Close: focus moves to the Assets toggle, never to body.
      await pressKeys(page, 'Mod+Shift+Y', os);
      await expect(panel(page)).toBeHidden();
      await expect(toggle(page, 'assets')).toBeFocused();
      expect(await page.evaluate(() => document.activeElement === document.body)).toBe(false);
      // 11.8.2 rule 1: after a key, the focus ring shows on the toggle.
      expect(await toggle(page, 'assets').evaluate((el) => el.matches(':focus-visible'))).toBe(true);
      await pressKeys(page, 'Mod+Y', os);
      await expect(title(page)).toHaveText('Layers');
      expect((await box(page, 'left-panel')).width).toBe(400);

      // 6. Resizer focused, Mod+Y closes Layers: focus on its toggle. It stays closed after a reload.
      await resizer(page).focus();
      await pressKeys(page, 'Mod+Y', os);
      await expect(panel(page)).toBeHidden();
      await expect(toggle(page, 'layers')).toBeFocused();
      expect(await toggle(page, 'layers').evaluate((el) => el.matches(':focus-visible'))).toBe(true);
      await page.reload();
      await keymapReady(page);
      await expect(panel(page)).toBeHidden();
      await expectPressed(page, []);
    });

    test('focus on a toggle stays there, and a click closing the panel moves focus to its toggle', async ({ page }) => {
      // 7. Plugins toggle focused: Mod+Y opens and closes Layers, focus stays.
      await toggle(page, 'plugins').focus();
      await pressKeys(page, 'Mod+Y', os);
      await expect(title(page)).toHaveText('Layers');
      await expect(toggle(page, 'plugins')).toBeFocused();
      await pressKeys(page, 'Mod+Y', os);
      await expect(panel(page)).toBeHidden();
      await expect(toggle(page, 'plugins')).toBeFocused();

      // 8. Resizer focused, click the Layers toggle: in WebKit the click doesn't focus the button, so the focus rule
      // moves it there; in Chromium and Firefox the click does. Either way the toggle has focus.
      await toggle(page, 'layers').click();
      await resizer(page).focus();
      await toggle(page, 'layers').click();
      await expect(panel(page)).toBeHidden();
      await expect(toggle(page, 'layers')).toBeFocused();
    });

    test('Mod+Y during a resizer drag closes, clears the drag and keeps the width', async ({ page }) => {
      // 9. Press on the resizer, move to the absolute page x = 48 + 300 (width 300), Mod+Y with the button held.
      // The width is worked out from the absolute pointer x, so move to an absolute x as dragTo does: the resizer's
      // measured centre isn't exactly 48 + 240.
      await toggle(page, 'layers').click();
      const b = await box(page, 'left-panel-resizer');
      const y = b.y + b.height / 2;
      await page.mouse.move(b.x + b.width / 2, y);
      await page.mouse.down();
      await page.mouse.move(48 + 300, y, { steps: 6 });
      await expect(resizer(page)).toHaveAttribute('aria-valuenow', '300');
      await pressKeys(page, 'Mod+Y', os);
      await expect(panel(page)).toBeHidden();
      expect(
        await page.evaluate(() => ({ cursor: document.body.style.cursor, userSelect: document.body.style.userSelect })),
      ).toEqual({ cursor: '', userSelect: '' });
      expect(await storedJson(page)).toEqual({ v: 1, open: null, width: 300 });
      await page.mouse.up();
      await pressKeys(page, 'Mod+Y', os);
      await expect(title(page)).toHaveText('Layers');
      expect((await box(page, 'left-panel')).width).toBe(300);
      await expect(resizer(page)).not.toHaveAttribute('data-dragging', 'true');
    });

    test('in a text field the panel keys are neither run nor prevented', async ({ page }) => {
      // 10. The shell has no text field yet, so one is injected (as in e2e/keymap.spec.ts).
      await page.evaluate(() => {
        const field = document.createElement('input');
        field.dataset.testid = 'panel-keys-field';
        Object.assign(field.style, { position: 'fixed', top: '0', left: '0', width: '300px', zIndex: '1000' });
        document.body.append(field);
      });
      await page.getByTestId('panel-keys-field').focus();
      for (const keys of ['Mod+Y', 'Mod+Shift+Y'] as const) {
        await clearKeyLog(page);
        await pressKeys(page, keys, os);
        await expect.poll(() => lastKeydown(page), { message: `${keys} reached the page` }).not.toBeNull();
        expect((await lastKeydown(page))?.prevented, `${keys} is not prevented`).toBe(false);
        expect(await keyLog(page)).toEqual([]);
        await expect(panel(page)).toBeHidden();
      }
      await expectPressed(page, []);
    });

    test('the toggles show their shortcut in the tooltip, and keep their names', async ({ page }) => {
      // 11. The 11.8.5 table.
      for (const id of ['assets', 'layers', 'plugins'] as const) {
        await expect(toggle(page, id)).toHaveAttribute('title', TOOLTIPS[os].title[id]!);
        const keys = TOOLTIPS[os].keys[id];
        if (keys === null) {
          await expect(toggle(page, id)).not.toHaveAttribute('aria-keyshortcuts');
        } else {
          await expect(toggle(page, id)).toHaveAttribute('aria-keyshortcuts', keys!);
        }
      }
      await expect(page.getByRole('button', { name: 'Layers', exact: true })).toHaveAttribute(
        'data-testid',
        'panel-toggle-layers',
      );
      await expect(toggle(page, 'assets')).toHaveAccessibleName('Assets');
      await expect(toggle(page, 'plugins')).toHaveAccessibleName('Plugins');
    });
  });
}

test.describe('View menu toggles panels', () => {
  test.beforeEach(async ({ page }) => {
    await openFresh(page, 'windows');
  });

  const menuItem = (page: Page, id: string) => page.getByTestId(`app-menu-item-${id}`);
  const label = (page: Page, id: string) => menuItem(page, id).locator('.bp-menu-label');
  const shortcut = (page: Page, id: string) => menuItem(page, id).locator('.bp-menu-shortcut');

  test('the rows read Show or Hide and toggle the panel, from the pointer and the keyboard', async ({ page }) => {
    // 12. Open by click, open View.
    await page.getByTestId('app-menu-button').click();
    await menuItem(page, 'view').click();
    const view = page.getByTestId('app-menu-panel-view');
    await expect(view).toBeVisible();
    await expect(label(page, 'view.panel.layers')).toHaveText('Show Layers Panel');
    await expect(shortcut(page, 'view.panel.layers')).toHaveText('Ctrl+Y');
    await expect(label(page, 'view.panel.assets')).toHaveText('Show Assets Panel');
    await expect(shortcut(page, 'view.panel.assets')).toHaveText('Ctrl+Shift+Y');
    await expect(label(page, 'view.panel.plugins')).toHaveText('Show Plugins Panel');
    await expect(shortcut(page, 'view.panel.plugins')).toHaveText('');
    await expect(view.getByRole('menuitemcheckbox')).toHaveCount(0);
    await menuItem(page, 'view.panel.layers').click();
    await expect(title(page)).toHaveText('Layers');
    await expect(page.getByTestId('app-menu-panel-root')).toHaveCount(0);
    await expect(canvasArea(page)).toBeFocused();

    // 13. Reopen View: Hide Layers, Show Assets. Show Plugins switches.
    await page.getByTestId('app-menu-button').click();
    await menuItem(page, 'view').click();
    await expect(label(page, 'view.panel.layers')).toHaveText('Hide Layers Panel');
    await expect(label(page, 'view.panel.assets')).toHaveText('Show Assets Panel');
    await menuItem(page, 'view.panel.plugins').click();
    await expect(title(page)).toHaveText('Plugins');
    await expectPressed(page, ['plugins']);

    // 14. From the keyboard: menu button, Enter, down to View, into it, the last row (Hide Plugins Panel), Enter.
    const button = page.getByTestId('app-menu-button');
    await button.focus();
    await page.keyboard.press('Enter');
    await expect(menuItem(page, 'file')).toBeFocused();
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('ArrowDown');
    }
    await expect(menuItem(page, 'view')).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('End');
    await expect(menuItem(page, 'view.panel.plugins')).toBeFocused();
    await expect(label(page, 'view.panel.plugins')).toHaveText('Hide Plugins Panel');
    await page.keyboard.press('Enter');
    await expect(panel(page)).toBeHidden();
    await expect(button).toBeFocused();
    expect(pageErrors.get(page) ?? []).toEqual([]);
  });
});
