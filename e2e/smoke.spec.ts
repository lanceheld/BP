import { expect, test } from '@playwright/test';
import { DESKTOP_PORT, WEB_PORT } from './ports';
import { closeHome } from './support/home';
import { appReady } from './support/ready';

const entries = [
  { name: 'web', url: `http://127.0.0.1:${WEB_PORT}/?home=0` },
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

      if (name === 'desktop') {
        // A browser has no Rust side, so this stands in for what Tauri puts in the page; it records the commands.
        await page.addInitScript(() => {
          const commands: string[] = [];
          // The recent files list is empty (ADR 0022 §8); every other command answers null.
          const invoke = async (cmd: string) => {
            commands.push(cmd);
            return cmd === 'recent_list' ? [] : null;
          };
          Object.assign(window, { commands, __TAURI_INTERNALS__: { invoke, transformCallback: () => 1 } });
        });
      }

      await page.goto(url);
      await appReady(page);
      if (name === 'desktop') {
        await closeHome(page);
      }
      await expect(page).toHaveTitle('Blank Page');

      const canvas = page.getByTestId('canvas');
      await expect(canvas).toBeVisible();

      // The canvas fills the canvas area, which sits between the tool column and the inspector, below the app bar.
      const area = await page.getByTestId('canvas-area').boundingBox();
      const box = await canvas.boundingBox();
      expect(area).not.toBeNull();
      expect(box).not.toBeNull();
      expect(box!.width).toBeGreaterThan(0);
      expect(box!.height).toBeGreaterThan(0);
      expect(box!.x).toBe(area!.x);
      expect(box!.y).toBe(area!.y);
      expect(box!.width).toBe(area!.width);
      expect(box!.height).toBe(area!.height);

      if (name === 'desktop') {
        // Without this call, closing the window would not ask about unsaved changes (ADR 0016).
        // `recovery_claim` looks for unsaved work to restore (ADR 0021), and `recent_list` reads File > Open Recent
        // (ADR 0022). They have no fixed order.
        const commands = await page.evaluate(() => (window as unknown as { commands: string[] }).commands);
        expect([...commands].sort()).toEqual(['recent_list', 'recovery_claim', 'window_guard_close']);
      }
      expect(errors).toEqual([]);
    });
  });
}
