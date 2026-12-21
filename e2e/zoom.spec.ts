// Issue #14, slice 14a: the zoom commands, their keys and the live zoom readout (docs/ui/canvas-navigation.md). The
// renderer's viewport (`__bpTest.viewport()`) and the view store's (`__bpTest.document.view()`) are checked, so the
// test proves both what the canvas draws and what the next command starts from.
import { expect, test, type Page } from '@playwright/test';
import { artboard, rect } from './support/doc';
import { hooks, type Viewport } from './support/hooks';
import { pressKeys, type Keys, type KeysOs } from './support/keys';
import { idle, open, pageErrors } from './support/page';

type Os = 'windows' | 'mac';

const NODES = {
  // Artboards at the origin and to its right; their union is 0,0 to 900,600.
  home: artboard('home', 0, 0, 400, 600, [], { name: 'Home' }),
  detail: artboard('detail', 500, 100, 400, 300, [], { name: 'Detail' }),
  card: rect('card', 20, 20, 80, 40),
};

/** The fit padding of `FIT_PADDING_PX`. */
const PADDING = 40;

async function setup(page: Page, os: Os): Promise<void> {
  await open(page, { os, settle: false });
  await page.waitForFunction(() => {
    try {
      return window.__bpTest?.document.state() !== undefined;
    } catch {
      return false; // `document` throws until the app has registered its runtime
    }
  });
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-os', os);
  await page.evaluate((nodes) => {
    const doc = window.__bpTest!.document;
    const pageId = (JSON.parse(doc.json()) as { pages: { id: string }[] }).pages[0]!.id;
    doc.dispatch('node.insert', { parentId: pageId, node: nodes.home });
    doc.dispatch('node.insert', { parentId: pageId, node: nodes.detail });
    doc.dispatch('node.insert', { parentId: 'home', node: nodes.card });
    doc.setSelection([]);
  }, NODES);
  // The canvas reports its size before zooms can be anchored at its center.
  await expect.poll(() => hooks(page, (h) => h.document.view().width)).toBeGreaterThan(0);
  await idle(page);
}

const drawn = (page: Page): Promise<Viewport> => hooks(page, (h) => h.viewport());
const stored = (page: Page) => hooks(page, (h) => h.document.view());
const field = (page: Page) => page.getByTestId('zoom-readout-input');
const menuButton = (page: Page) => page.getByTestId('zoom-menu-button');

/** Presses `keys` with the canvas focused, then waits for the frame. */
async function press(page: Page, keys: Keys, os: Os): Promise<void> {
  await pressKeys(page, keys, os as KeysOs);
  await idle(page);
}

/** The drawn and stored zooms agree, and the readout shows `text`. */
async function expectZoom(page: Page, zoom: number, text: string): Promise<Viewport> {
  await expect.poll(async () => (await drawn(page)).zoom).toBeCloseTo(zoom, 9);
  const view = await stored(page);
  const v = await drawn(page);
  expect({ zoom: view.zoom, panX: view.panX, panY: view.panY }).toEqual(v);
  await expect(field(page)).toHaveValue(text);
  await expect(menuButton(page)).toHaveAccessibleName(`Zoom menu, ${text}`);
  return v;
}

/** The document point at the canvas center. */
async function centerPoint(page: Page): Promise<{ x: number; y: number }> {
  const { zoom, panX, panY, width, height } = await stored(page);
  return { x: (width / 2 - panX) / zoom, y: (height / 2 - panY) / zoom };
}

for (const os of ['windows', 'mac'] as const) {
  test.describe(`zoom keys on ${os}`, () => {
    test.beforeEach(async ({ page }) => {
      await setup(page, os);
      await page.getByTestId('canvas-area').focus();
    });

    test.afterEach(({ page }) => {
      expect(pageErrors.get(page)).toEqual([]);
    });

    test('100%, 200%, Zoom In and Zoom Out set the expected levels about the canvas center', async ({ page }) => {
      await expectZoom(page, 1, '100%');
      const center = await centerPoint(page);

      await press(page, 'Mod+2', os);
      await expectZoom(page, 2, '200%');
      await press(page, 'Mod+Equal', os);
      await expectZoom(page, 3, '300%');
      await press(page, 'Mod+Shift+Equal', os); // the second key for Zoom In
      await expectZoom(page, 4, '400%');
      await press(page, 'Mod+Minus', os);
      await expectZoom(page, 3, '300%');
      await press(page, 'Mod+1', os);
      await expectZoom(page, 1, '100%');
      await press(page, 'Mod+Minus', os);
      await expectZoom(page, 2 / 3, '67%');
      await press(page, 'Mod+Minus', os);
      await expectZoom(page, 0.5, '50%');

      const after = await centerPoint(page);
      expect(after.x).toBeCloseTo(center.x, 6);
      expect(after.y).toBeCloseTo(center.y, 6);
    });

    test('Zoom In and Zoom Out stop at the ends of the range', async ({ page }) => {
      await page.evaluate(() => window.__bpTest!.setViewport({ zoom: 48, panX: 0, panY: 0 }));
      await press(page, 'Mod+Equal', os);
      await expectZoom(page, 64, '6400%');
      await press(page, 'Mod+Equal', os);
      await expectZoom(page, 64, '6400%');

      await page.evaluate(() => window.__bpTest!.setViewport({ zoom: 0.03125, panX: 0, panY: 0 }));
      await press(page, 'Mod+Minus', os);
      await expectZoom(page, 0.025, '2.5%');
      await press(page, 'Mod+Minus', os);
      await expectZoom(page, 0.025, '2.5%');
    });

    test('Zoom to Fit frames every artboard, and Zoom to Selection the selection', async ({ page }) => {
      const { width, height } = await stored(page);

      await press(page, 'Mod+0', os);
      // 900 x 600 of content: the tighter side sets the zoom, with the padding on that side.
      const fit = Math.min((width - 2 * PADDING) / 900, (height - 2 * PADDING) / 600);
      let v = await expectZoom(page, fit, `${Math.round(fit * 100)}%`);
      expect(v.panX + 450 * v.zoom).toBeCloseTo(width / 2, 6);
      expect(v.panY + 300 * v.zoom).toBeCloseTo(height / 2, 6);

      await page.evaluate(() => window.__bpTest!.document.setSelection(['detail']));
      await press(page, 'Mod+3', os);
      const sel = Math.min((width - 2 * PADDING) / 400, (height - 2 * PADDING) / 300);
      v = await expectZoom(page, sel, `${Math.round(sel * 100)}%`);
      expect(v.panX + 700 * v.zoom).toBeCloseTo(width / 2, 6);
      expect(v.panY + 250 * v.zoom).toBeCloseTo(height / 2, 6);
    });

    test('Zoom to Selection does nothing with nothing selected', async ({ page }) => {
      await press(page, 'Mod+2', os);
      const before = await expectZoom(page, 2, '200%');
      await press(page, 'Mod+3', os);
      expect(await drawn(page)).toEqual(before);
    });

    test('zoom keys are ignored while a text field has focus', async ({ page }) => {
      await page.evaluate(() => {
        const input = document.createElement('input');
        input.setAttribute('data-testid', 'scratch-input');
        document.body.append(input);
      });
      await page.getByTestId('scratch-input').focus();
      await press(page, 'Mod+2', os);
      await expectZoom(page, 1, '100%');
    });
  });
}

test('the View menu runs the same zoom commands', async ({ page }) => {
  await setup(page, 'windows');
  await page.getByTestId('app-menu-button').click();
  await page.getByTestId('app-menu-item-view').hover();
  await page.getByTestId('app-menu-item-view.zoom200').click();
  await expectZoom(page, 2, '200%');

  await page.getByTestId('app-menu-button').click();
  await page.getByTestId('app-menu-item-view').hover();
  await page.getByTestId('app-menu-item-view.zoomOut').click();
  await expectZoom(page, 1.5, '150%');
  expect(pageErrors.get(page)).toEqual([]);
});
