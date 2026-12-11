import { expect, test } from '@playwright/test';
import { DESKTOP_PORT, WEB_PORT } from './ports';

const entries = [
  { name: 'web', url: `http://127.0.0.1:${WEB_PORT}/` },
  { name: 'desktop', url: `http://127.0.0.1:${DESKTOP_PORT}/` },
];

for (const { name, url } of entries) {
  test.describe(`${name} entry`, () => {
    test('loads the empty canvas without errors', async ({ page }) => {
      const errors: string[] = [];
      page.on('console', (msg) => {
        if (msg.type() === 'error') {
          errors.push(`console: ${msg.text()}`);
        }
      });
      page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));

      await page.goto(url);
      await expect(page).toHaveTitle('Blank Page');

      const canvas = page.getByTestId('canvas');
      await expect(canvas).toBeVisible();

      const viewport = page.viewportSize();
      const box = await canvas.boundingBox();
      expect(viewport).not.toBeNull();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThan(0);
      expect(box!.height).toBeGreaterThan(0);
      expect(box!.width).toBe(viewport!.width);
      expect(box!.height).toBe(viewport!.height);

      expect(errors).toEqual([]);
    });
  });
}
