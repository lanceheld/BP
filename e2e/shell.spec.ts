import { expect, test } from '@playwright/test';
import { WEB_PORT } from './ports';
import { appReady } from './support/ready';

const URL = `http://127.0.0.1:${WEB_PORT}/?home=0`;

// Workspace layout landmarks (issue #10, slice 10a; spec docs/ui/shell-layout.md). Viewport is 1440x900.
test.describe('workspace shell', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(URL);
    await appReady(page);
  });

  test('layout landmarks are present', async ({ page }) => {
    for (const id of [
      'workspace',
      'app-bar',
      'mode-tabs',
      'mode-tab-design',
      'mode-tab-prototype',
      'mode-tab-share',
      'doc-title',
      'zoom-readout',
      'zoom-readout-input',
      'zoom-menu-button',
      'preview-button',
      'mobile-preview-button',
      'toolbar',
      'left-panel',
      'canvas-area',
      'inspector',
      'inspector-empty',
    ]) {
      await expect(page.getByTestId(id), id).toBeAttached();
    }

    await expect(page.getByRole('banner')).toHaveCount(1);
    await expect(page.getByRole('banner')).toHaveAttribute('data-testid', 'app-bar');
    await expect(page.getByRole('main')).toHaveCount(1);
    await expect(page.getByRole('main')).toHaveAttribute('data-testid', 'canvas-area');
    await expect(page.getByRole('toolbar', { name: 'Tools' })).toHaveAttribute('data-testid', 'toolbar');
    await expect(page.getByRole('complementary', { name: 'Properties' })).toHaveAttribute('data-testid', 'inspector');

    // The left panel is closed in 10a: in the DOM, hidden, and out of the accessibility tree.
    await expect(page.getByTestId('left-panel')).toBeHidden();
    await expect(page.getByTestId('left-panel')).toHaveAttribute('hidden', '');
    await expect(page.getByRole('complementary', { name: 'Panels' })).toHaveCount(0);

    await expect(page.getByTestId('doc-title')).toHaveText('Untitled');
    await expect(page.getByTestId('zoom-readout-input')).toHaveValue('100%');
    await expect(page.getByTestId('inspector-empty')).toBeVisible();
    await expect(page.getByTestId('inspector-empty')).toContainText('No selection');

    // The canvas lives inside the canvas area.
    await expect(page.getByTestId('canvas-area').getByTestId('canvas')).toBeVisible();
    await expect(page.getByRole('main').getByLabel('Design canvas')).toBeVisible();
  });

  test('boxes match the layout spec at 1440x900', async ({ page }) => {
    const box = async (id: string) => {
      const b = await page.getByTestId(id).boundingBox();
      expect(b, id).not.toBeNull();
      return b!;
    };
    const appBar = await box('app-bar');
    expect(appBar).toMatchObject({ x: 0, y: 0, width: 1440, height: 40 });

    const toolbar = await box('toolbar');
    expect(toolbar).toMatchObject({ x: 0, y: 40, width: 48, height: 860 });

    const inspector = await box('inspector');
    expect(inspector).toMatchObject({ x: 1200, y: 40, width: 240, height: 860 });

    const area = await box('canvas-area');
    expect(area).toMatchObject({ x: 48, y: 40, width: 1152, height: 860 });

    // No page scrolling.
    const overflow = await page.evaluate(() => ({
      x: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      y: document.documentElement.scrollHeight - document.documentElement.clientHeight,
    }));
    expect(overflow).toEqual({ x: 0, y: 0 });
  });

  test('mode tabs select by click', async ({ page }) => {
    const tabs = page.getByTestId('mode-tabs').getByRole('tab');
    await expect(tabs).toHaveCount(3);
    await expect(tabs).toHaveText(['Design', 'Prototype', 'Share']);
    const design = page.getByTestId('mode-tab-design');
    const prototype = page.getByTestId('mode-tab-prototype');
    const share = page.getByTestId('mode-tab-share');
    await expect(design).toHaveAttribute('aria-selected', 'true');
    await expect(prototype).toHaveAttribute('aria-selected', 'false');

    await share.click();
    await expect(share).toHaveAttribute('aria-selected', 'true');
    await expect(design).toHaveAttribute('aria-selected', 'false');
    await expect(prototype).toHaveAttribute('aria-selected', 'false');

    await prototype.click();
    await expect(prototype).toHaveAttribute('aria-selected', 'true');
    await expect(share).toHaveAttribute('aria-selected', 'false');

    // Mode is UI-only in 10a: the rest of the screen is unchanged.
    await expect(page.getByTestId('inspector-empty')).toBeVisible();
    await expect(page.getByTestId('canvas')).toBeVisible();
  });

  test('mode tabs select by keyboard with roving focus', async ({ page }) => {
    const design = page.getByTestId('mode-tab-design');
    const prototype = page.getByTestId('mode-tab-prototype');
    const share = page.getByTestId('mode-tab-share');

    // Only the selected tab is a tab stop.
    await expect(design).toHaveAttribute('tabindex', '0');
    await expect(prototype).toHaveAttribute('tabindex', '-1');
    await design.focus();

    await page.keyboard.press('ArrowRight');
    await expect(prototype).toBeFocused();
    await expect(prototype).toHaveAttribute('aria-selected', 'true');
    await expect(design).toHaveAttribute('aria-selected', 'false');
    await expect(prototype).toHaveAttribute('tabindex', '0');

    await page.keyboard.press('End');
    await expect(share).toBeFocused();
    await expect(share).toHaveAttribute('aria-selected', 'true');

    await page.keyboard.press('ArrowRight'); // wraps to the first tab
    await expect(design).toBeFocused();
    await expect(design).toHaveAttribute('aria-selected', 'true');

    await page.keyboard.press('ArrowLeft'); // wraps to the last tab
    await expect(share).toBeFocused();
    await expect(share).toHaveAttribute('aria-selected', 'true');

    await page.keyboard.press('Home');
    await expect(design).toBeFocused();
    await expect(design).toHaveAttribute('aria-selected', 'true');
    await expect(share).toHaveAttribute('aria-selected', 'false');
  });

  test('preview and mobile preview are inert but focusable; the zoom readout is a menu button', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    for (const [id, name] of [
      ['preview-button', 'Preview'],
      ['mobile-preview-button', 'Preview on device'],
    ] as const) {
      const button = page.getByTestId(id);
      await expect(button).toHaveAttribute('aria-disabled', 'true');
      await expect(button).toHaveAccessibleName(name);
      await expect(button).not.toHaveAttribute('disabled');
      await button.click({ force: true });
      await button.focus();
      await expect(button).toBeFocused();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Space');
    }
    // Since #14 slice 14c the readout's button opens the zoom dropdown, not inert.
    const zoomButton = page.getByTestId('zoom-menu-button');
    await expect(zoomButton).toHaveAccessibleName('Zoom menu, 100%');
    await expect(zoomButton).not.toHaveAttribute('aria-disabled', /.*/);
    await expect(zoomButton).toHaveAttribute('aria-haspopup', 'menu');
    await expect(zoomButton).toHaveAttribute('aria-expanded', 'false');
    // Nothing changed: still Design, no new UI, no errors.
    await expect(page.getByTestId('mode-tab-design')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('zoom-readout-input')).toHaveValue('100%');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

// App bar platform variant (issue #10, slice 10d; spec docs/ui/shell-layout.md section 12).
test.describe('app bar platform variant', () => {
  for (const os of ['windows', 'linux'] as const) {
    test(`?os=${os} shows the hamburger button`, async ({ page }) => {
      await page.goto(`${URL}&os=${os}`);
      await appReady(page);
      await expect(page.getByTestId('workspace')).toHaveAttribute('data-os', os);
      const button = page.getByTestId('app-menu-button');
      await expect(button).toBeVisible();
      expect(await button.boundingBox()).toMatchObject({ x: 8, y: 0, width: 40, height: 40 });
      await expect(button).toHaveAttribute('aria-label', 'Menu');
      await expect(button).toHaveAttribute('aria-haspopup', 'menu');
      await expect(button).toHaveAttribute('aria-expanded', 'false');
      await expect(button).not.toHaveAttribute('aria-disabled', /.*/);
      await expect(page.getByTestId('mode-tabs').getByTestId('app-menu-button')).toHaveCount(0);
      await expect(page.getByTestId('mode-tabs').getByRole('tab')).toHaveCount(3);
      expect((await page.getByTestId('mode-tab-design').boundingBox())?.x).toBe(56);

      // It opens the menu (docs/ui/app-menu.md); the menu itself is tested in app-menu.spec.ts.
      await button.click();
      await expect(button).toHaveAttribute('aria-expanded', 'true');
      await expect(page.getByTestId('app-menu-panel-root')).toBeVisible();
      await button.click();
      await expect(button).toHaveAttribute('aria-expanded', 'false');
      await expect(page.getByRole('menu')).toHaveCount(0);

      // Focus order: the hamburger first, then the selected tab.
      await page.reload();
      await appReady(page);
      await page.keyboard.press('Tab');
      await expect(button).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(page.getByTestId('mode-tab-design')).toBeFocused();
    });
  }

  // The web build on a Mac has no native menu bar, so it shows the button (docs/ui/app-menu.md section 1). The desktop
  // app on macOS, which hides it, is covered by a render test: E2E runs the web build.
  test('?os=mac (web) shows the hamburger and tabs start at x=56', async ({ page }) => {
    await page.goto(`${URL}&os=mac`);
    await appReady(page);
    await expect(page.getByTestId('workspace')).toHaveAttribute('data-os', 'mac');
    await expect(page.getByTestId('app-menu-button')).toBeVisible();
    expect((await page.getByTestId('mode-tab-design').boundingBox())?.x).toBe(56);
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('app-menu-button')).toBeFocused();
  });

  test('detects the OS without the param, and ignores invalid values', async ({ page }, info) => {
    test.skip(info.project.name !== 'chromium', 'The detected value depends on the browser user agent.');
    // Playwright's Desktop Chrome profile reports a Windows user agent (userAgentData.platform is "Windows"),
    // so the expectation is derived from what the browser itself reports, not assumed to be linux.
    await page.goto(URL);
    await appReady(page);
    const reported = await page.evaluate(() => {
      const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
      return (nav.userAgentData?.platform || nav.platform || nav.userAgent).toLowerCase();
    });
    const expected = /mac|iphone|ipad/.test(reported) ? 'mac' : reported.includes('win') ? 'windows' : 'linux';
    await expect(page.getByTestId('workspace')).toHaveAttribute('data-os', expected);
    await page.goto(`${URL}&os=beos`);
    await appReady(page);
    await expect(page.getByTestId('workspace')).toHaveAttribute('data-os', expected);
    await expect(page.getByTestId('app-menu-button')).toHaveCount(1);
  });
});
