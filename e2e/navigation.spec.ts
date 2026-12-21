// Issue #14, slice 14b: panning and zooming with the pointer (docs/ui/canvas-navigation.md section 5). Each test reads
// both the renderer's viewport and the view store's, so it proves what the canvas draws and what the next zoom starts
// from. Also covers the Space part of #12's "Modifier drags" test.
import { expect, test, type Page } from '@playwright/test';
import { artboard } from './support/doc';
import { hooks, type Point, type Viewport } from './support/hooks';
import { idle, open, pageErrors } from './support/page';

async function setup(page: Page): Promise<void> {
  await open(page, { os: 'windows', settle: false });
  await page.waitForFunction(() => {
    try {
      return window.__bpTest?.document.state() !== undefined;
    } catch {
      return false; // `document` throws until the app has registered its runtime
    }
  });
  await expect.poll(() => hooks(page, (h) => h.document.view().width)).toBeGreaterThan(0);
  await idle(page);
}

const drawn = (page: Page): Promise<Viewport> => hooks(page, (h) => h.viewport());
const stored = async (page: Page): Promise<Viewport> => {
  const { zoom, panX, panY } = await hooks(page, (h) => h.document.view());
  return { zoom, panX, panY };
};
const host = (page: Page) => page.locator('.bp-canvas-host');

/** The canvas's top-left corner and size in page px. */
async function canvasBox(page: Page) {
  const box = await page.getByTestId('canvas').boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

/** Waits for the frame, then checks that the canvas draws what the store holds, and returns it. */
async function settled(page: Page): Promise<Viewport> {
  await idle(page);
  const v = await stored(page);
  expect(await drawn(page)).toEqual(v);
  return v;
}

/** The document point under a canvas point. */
const docAt = (v: Viewport, p: Point): Point => ({ x: (p.x - v.panX) / v.zoom, y: (p.y - v.panY) / v.zoom });

test.beforeEach(async ({ page }) => {
  await setup(page);
});

test.afterEach(({ page }) => {
  expect(pageErrors.get(page)).toEqual([]);
});

test('scrolling over the canvas pans it, sideways with Shift', async ({ page }) => {
  const box = await canvasBox(page);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 120);
  await expect.poll(async () => (await stored(page)).panY).toBeLessThan(0);
  let v = await settled(page);
  expect(v.zoom).toBe(1);
  expect(v.panX).toBe(0);
  expect(v.panY).toBeCloseTo(-120, 0);

  await page.mouse.wheel(80, 0);
  await expect.poll(async () => (await stored(page)).panX).toBeLessThan(0);
  v = await settled(page);
  expect(v.panX).toBeCloseTo(-80, 0);
  expect(v.panY).toBeCloseTo(-120, 0);

  // Shift turns a vertical wheel into a sideways pan (a mouse on Windows and Linux). Some browsers swap the deltas
  // themselves; either way the pan is sideways only.
  await page.keyboard.down('Shift');
  await page.mouse.wheel(0, 50);
  await page.keyboard.up('Shift');
  await expect.poll(async () => (await stored(page)).panX).toBeLessThan(-80);
  v = await settled(page);
  expect(v.panX).toBeCloseTo(-130, 0);
  expect(v.panY).toBeCloseTo(-120, 0);
});

test('Ctrl+scroll (and a pinch, which browsers send the same way) zooms at the cursor', async ({ page }) => {
  const box = await canvasBox(page);
  const cursor = { x: 300, y: 200 };
  await page.mouse.move(box.x + cursor.x, box.y + cursor.y);
  const before = docAt(await settled(page), cursor);

  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  await expect.poll(async () => (await stored(page)).zoom).toBeGreaterThan(1);
  let v = await settled(page);
  // One mouse notch zooms by a bounded step (canvas-navigation.md section 5).
  expect(v.zoom).toBeCloseTo(Math.exp(0.25), 6);
  const after = docAt(v, cursor);
  expect(after.x).toBeCloseTo(before.x, 6);
  expect(after.y).toBeCloseTo(before.y, 6);
  await expect(page.getByTestId('zoom-readout-input')).toHaveValue('128%');

  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 100);
  await page.keyboard.up('Control');
  await expect.poll(async () => (await stored(page)).zoom).toBeLessThan(1.01);
  v = await settled(page);
  expect(v.zoom).toBeCloseTo(1, 6);
  await expect(page.getByTestId('zoom-readout-input')).toHaveValue('100%');
});

test('Space-drag pans, with the hand cursors, and letting go of Space ends it (#12 modifier drags)', async ({
  page,
}) => {
  const box = await canvasBox(page);
  await page.getByTestId('canvas-area').focus();
  await page.mouse.move(box.x + 200, box.y + 200);
  await page.keyboard.down('Space');
  await expect(host(page)).toHaveAttribute('data-bp-pan', 'ready');
  await expect(host(page)).toHaveCSS('cursor', 'grab');

  await page.mouse.down();
  await expect(host(page)).toHaveAttribute('data-bp-pan', 'active');
  await expect(host(page)).toHaveCSS('cursor', 'grabbing');
  await page.mouse.move(box.x + 260, box.y + 240, { steps: 6 });
  await page.mouse.up();
  await expect(host(page)).toHaveAttribute('data-bp-pan', 'ready');
  await page.keyboard.up('Space');
  await expect(host(page)).not.toHaveAttribute('data-bp-pan');

  const v = await settled(page);
  expect(v).toEqual({ zoom: 1, panX: 60, panY: 40 });

  // Without Space, a left drag on the canvas doesn't pan.
  await page.mouse.move(box.x + 200, box.y + 200);
  await page.mouse.down();
  await page.mouse.move(box.x + 300, box.y + 300, { steps: 4 });
  await page.mouse.up();
  expect(await settled(page)).toEqual(v);
});

test('a middle-button drag pans', async ({ page }) => {
  const box = await canvasBox(page);
  await page.mouse.move(box.x + 400, box.y + 300);
  await page.mouse.down({ button: 'middle' });
  await expect(host(page)).toHaveAttribute('data-bp-pan', 'active');
  await page.mouse.move(box.x + 350, box.y + 330, { steps: 5 });
  await page.mouse.up({ button: 'middle' });
  await expect(host(page)).not.toHaveAttribute('data-bp-pan');
  expect(await settled(page)).toEqual({ zoom: 1, panX: -50, panY: 30 });
});

test('Space types in a text field instead of panning', async ({ page }) => {
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.setAttribute('data-testid', 'scratch-input');
    document.body.append(input);
  });
  const input = page.getByTestId('scratch-input');
  await input.focus();
  await page.keyboard.press('Space');
  await expect(input).toHaveValue(' ');
  await expect(host(page)).not.toHaveAttribute('data-bp-pan');
});

test('the wheel does nothing while a dialog is open', async ({ page }) => {
  const box = await canvasBox(page);
  // An edit through the real editor, so that New asks about the changes in a dialog.
  await page.evaluate(
    (node) => {
      const doc = window.__bpTest!.document;
      const pageId = (JSON.parse(doc.json()) as { pages: { id: string }[] }).pages[0]!.id;
      doc.dispatch('node.insert', { parentId: pageId, node });
    },
    artboard('board', 0, 0, 100, 100),
  );
  // Not awaited in the page: `run` waits for the prompt. Esc below cancels it, and then it resolves.
  const running = page.evaluate(() => window.__bpTest!.document.run('file.new'));
  const dialog = page.getByRole('alertdialog', { name: 'Save your changes?' });
  await expect(dialog).toBeVisible();
  await page.mouse.move(box.x + 300, box.y + 300);
  await page.mouse.wheel(0, 120);
  expect(await stored(page)).toEqual({ zoom: 1, panX: 0, panY: 0 });
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await running;
  // The same wheel pans once the dialog is gone, so the one above reached the canvas's place and was refused.
  await page.mouse.wheel(0, 120);
  await expect.poll(async () => (await stored(page)).panY).toBeLessThan(0);
});

test('the wheel does nothing while the app menu is open, which leaves the canvas reachable', async ({ page }) => {
  const box = await canvasBox(page);
  await page.getByTestId('app-menu-button').click();
  await expect(page.getByTestId('app-menu-panel-root')).toBeVisible();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 120);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  expect(await stored(page)).toEqual({ zoom: 1, panX: 0, panY: 0 });
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('app-menu-panel-root')).toHaveCount(0);
  await page.mouse.wheel(0, 120);
  await expect.poll(async () => (await stored(page)).panY).toBeLessThan(0);
});

test('a wheel over the canvas closes an open context menu and moves nothing', async ({ page }) => {
  const box = await canvasBox(page);
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.click(at.x, at.y, { button: 'right' });
  await expect(page.getByTestId('context-menu-panel-root')).toBeVisible();
  await page.mouse.move(at.x - 200, at.y - 100); // off the menu (it opens to the right and below), on the canvas
  await page.mouse.wheel(0, 120);
  await expect(page.getByTestId('context-menu-panel-root')).toHaveCount(0);
  expect(await stored(page)).toEqual({ zoom: 1, panX: 0, panY: 0 });
  // The next wheel pans.
  await page.mouse.wheel(0, 120);
  await expect.poll(async () => (await stored(page)).panY).toBeLessThan(0);
});
