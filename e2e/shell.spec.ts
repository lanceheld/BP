import { expect, test } from '@playwright/test';
import { WEB_PORT } from './ports';

const URL = `http://127.0.0.1:${WEB_PORT}/`;

// Workspace layout landmarks (issue #10, slice 10a; spec docs/ui/shell-layout.md). Viewport is 1440x900.
test.describe('workspace shell', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(URL);
    await expect(page.getByTestId('workspace')).toBeVisible();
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
    await expect(page.getByTestId('zoom-readout')).toHaveText('100%');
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

  test('zoom, preview and mobile preview are inert but focusable', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (err) => errors.push(err.message));
    for (const [id, name] of [
      ['zoom-readout', 'Zoom, 100%'],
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
    // Nothing changed: still Design, no new UI, no errors.
    await expect(page.getByTestId('mode-tab-design')).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByTestId('zoom-readout')).toHaveText('100%');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});
