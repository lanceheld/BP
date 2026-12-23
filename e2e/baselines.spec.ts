import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { WEB_PORT } from './ports';
import { docToPage } from './support/canvas';
import { artboard, rect } from './support/doc';
import { appReady } from './support/ready';

// Opt-in capture of BP shell baseline screenshots (issue #10, slice 10d; docs/ui/shell-layout.md section 12.4).
// Run: pnpm baselines
test.skip(process.env.BP_CAPTURE_BASELINES !== '1', 'Set BP_CAPTURE_BASELINES=1 to capture baselines.');

const BASE = `http://127.0.0.1:${WEB_PORT}/`;
const OUT = fileURLToPath(new URL('../docs/ui/baselines/', import.meta.url));

test.use({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1, reducedMotion: 'reduce', locale: 'en-US' });

async function open(page: Page, os: 'mac' | 'windows') {
  await page.goto(`${BASE}?os=${os}&home=0`);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-os', os);
  await appReady(page);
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

  // docs/ui/app-menu.md section 13: each top-level menu with its submenu, the window clipped to the two panels.
  for (const [id, label] of [
    ['file', 'File'],
    ['edit', 'Edit'],
    ['object', 'Object'],
    ['plugins', 'Plugins'],
    ['view', 'View'],
    ['window', 'Window'],
    ['help', 'Help'],
  ] as const) {
    test(`menu-${id}-windows`, async ({ page }) => {
      await open(page, 'windows');
      await page.getByTestId('app-menu-button').click();
      await page.getByTestId(`app-menu-item-${id}`).click();
      const root = page.getByTestId('app-menu-panel-root');
      const sub = page.getByTestId(`app-menu-panel-${id}`);
      await expect(sub).toBeVisible();
      await expect(sub).toHaveAttribute('aria-label', label);
      await page.evaluate(() => document.fonts.ready);
      await page.mouse.move(1000, 600); // no row highlighted by the pointer
      await page.getByTestId('app-menu-panel-root').focus();
      const [a, b] = [(await root.boundingBox())!, (await sub.boundingBox())!];
      const x = Math.min(a.x, b.x);
      const y = 0;
      const clip = {
        x,
        y,
        width: Math.max(a.x + a.width, b.x + b.width) - x,
        height: Math.max(a.y + a.height, b.y + b.height) + 8,
      };
      await page.screenshot({ path: `${OUT}menu-${id}-windows.png`, clip, animations: 'disabled', caret: 'hide' });
    });
  }

  // docs/ui/context-menus.md section 10: the canvas context menu, light theme, clipped to the panel.
  for (const [name, at] of [
    ['context-menu-object-windows', { x: 200, y: 180 }],
    ['context-menu-empty-windows', { x: 700, y: 500 }],
  ] as const) {
    test(name, async ({ page }) => {
      await open(page, 'windows');
      await page.waitForFunction(() => {
        try {
          return window.__bpTest?.document.state() !== undefined;
        } catch {
          return false;
        }
      });
      const nodes = {
        board: artboard('board', 100, 100, 400, 300, [], { name: 'Board' }),
        a: rect('a', 50, 40, 100, 80),
      };
      await page.evaluate(async (n) => {
        const hooks = window.__bpTest!;
        hooks.setViewport({ zoom: 1, panX: 0, panY: 0 });
        const pageId = (JSON.parse(hooks.document.json()) as { pages: { id: string }[] }).pages[0]!.id;
        hooks.document.dispatch('node.insert', { parentId: pageId, node: n.board });
        hooks.document.dispatch('node.insert', { parentId: 'board', node: n.a });
        hooks.document.setSelection([]);
        await hooks.whenIdle();
      }, nodes);
      const point = await docToPage(page, at);
      await page.mouse.click(point.x, point.y, { button: 'right' });
      const panel = page.getByTestId('context-menu-panel-root');
      await expect(panel).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      await page.mouse.move(point.x - 40, point.y - 40); // no row highlighted by the pointer
      const box = (await panel.boundingBox())!;
      await page.screenshot({ path: `${OUT}${name}.png`, clip: box, animations: 'disabled', caret: 'hide' });
    });
  }
});
