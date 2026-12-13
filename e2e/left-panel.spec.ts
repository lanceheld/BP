import { expect, test, type Page } from '@playwright/test';
import { WEB_PORT } from './ports';

const URL = `http://127.0.0.1:${WEB_PORT}/`;
const KEY = 'bp.ui.leftPanel';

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
