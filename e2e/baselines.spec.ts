import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { WEB_PORT } from './ports';

// Opt-in capture of BP shell baseline screenshots (issue #10, slice 10d; docs/ui/shell-layout.md section 12.4).
// Run: BP_CAPTURE_BASELINES=1 pnpm baselines
test.skip(process.env.BP_CAPTURE_BASELINES !== '1', 'Set BP_CAPTURE_BASELINES=1 to capture baselines.');

const BASE = `http://127.0.0.1:${WEB_PORT}/`;
const OUT = fileURLToPath(new URL('../docs/ui/baselines/', import.meta.url));

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce', locale: 'en-US' });

async function open(page: Page, os: 'mac' | 'windows') {
  await page.goto(`${BASE}?os=${os}`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-os', os);
}

async function shoot(page: Page, name: string, keepFocus = false) {
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(0, 0);
  if (!keepFocus) {
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  }
  const path = `${OUT}${name}.png`;
  const buffer = await page.screenshot({ path, animations: 'disabled', caret: 'hide' });
  const dims = { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
  expect(dims, name).toEqual({ width: 1440, height: 900 });
}

test.describe('shell baselines', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'Baselines are captured in chromium only.');
  test.beforeEach(() => {
    mkdirSync(OUT, { recursive: true });
  });

  test('shell-mac-default', async ({ page }) => {
    await open(page, 'mac');
    await shoot(page, 'shell-mac-default');
  });

  test('shell-windows-default', async ({ page }) => {
    await open(page, 'windows');
    await shoot(page, 'shell-windows-default');
  });

  for (const id of ['assets', 'layers', 'plugins'] as const) {
    test(`shell-mac-${id}`, async ({ page }) => {
      await open(page, 'mac');
      await page.getByTestId(`panel-toggle-${id}`).click();
      await expect(page.getByTestId('left-panel')).toBeVisible();
      await shoot(page, `shell-mac-${id}`);
    });
  }

  test('shell-mac-prototype', async ({ page }) => {
    await open(page, 'mac');
    await page.getByTestId('mode-tab-prototype').click();
    await expect(page.getByTestId('mode-tab-prototype')).toHaveAttribute('aria-selected', 'true');
    await shoot(page, 'shell-mac-prototype');
  });

  test('shell-windows-menu-focus', async ({ page }) => {
    await open(page, 'windows');
    await page.keyboard.press('Tab');
    await expect(page.getByTestId('app-menu-button')).toBeFocused();
    await shoot(page, 'shell-windows-menu-focus', true);
  });
});
