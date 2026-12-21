// Issue #14, slice 14c: the zoom dropdown on the app bar's readout (docs/ui/canvas-navigation.md sections 6 and 6a). The
// renderer's viewport (`__bpTest.viewport()`) and the view store's (`__bpTest.document.view()`) are checked as well as
// the readout, so the test proves both what the canvas draws and what the next command starts from.
import { expect, test, type Locator, type Page } from '@playwright/test';
import { artboard, rect } from './support/doc';
import { hooks, type Rect, type Viewport } from './support/hooks';
import { pressKeys, type Keys } from './support/keys';
import { idle, open, pageErrors } from './support/page';

const NODES = {
  // Artboards at the origin and to its right; their union is 0,0 to 900,600.
  home: artboard('home', 0, 0, 400, 600, [], { name: 'Home' }),
  detail: artboard('detail', 500, 100, 400, 300, [], { name: 'Detail' }),
  card: rect('card', 20, 20, 80, 40),
};

/** The fit padding of `FIT_PADDING_PX`. */
const PADDING = 40;
/** `--bp-size-app-bar-height`, `--bp-size-zoom-readout-width`, `--bp-size-menu-min-width` and `--bp-space-3`. */
const APP_BAR_HEIGHT = 40;
const READOUT_WIDTH = 76;
const MENU_MIN_WIDTH = 220;
const SPACE_3 = 8;

/** The rows, top to bottom: the command id, its label and the shortcut shown on it (Windows keys). */
const ROWS = [
  { id: 'view.zoomIn', label: 'Zoom In', keys: 'Ctrl+=' },
  { id: 'view.zoomOut', label: 'Zoom Out', keys: 'Ctrl+-' },
  { id: 'view.zoomFit', label: 'Zoom to Fit', keys: 'Ctrl+0' },
  { id: 'view.zoomSelection', label: 'Zoom to Selection', keys: 'Ctrl+3' },
  { id: 'view.zoom25', label: '25%', keys: null },
  { id: 'view.zoom50', label: '50%', keys: null },
  { id: 'view.zoom100', label: '100%', keys: 'Ctrl+1' },
  { id: 'view.zoom200', label: '200%', keys: 'Ctrl+2' },
  { id: 'view.zoom400', label: '400%', keys: null },
];
const PRESETS = ROWS.filter((r) => r.id.match(/zoom\d+$/));

async function setup(page: Page): Promise<void> {
  await open(page, { os: 'windows', settle: false });
  await page.waitForFunction(() => {
    try {
      return window.__bpTest?.document.state() !== undefined;
    } catch {
      return false; // `document` throws until the app has registered its runtime
    }
  });
  await expect(page.getByTestId('workspace')).toHaveAttribute('data-os', 'windows');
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
/** The readout: the box, its text field (the value) and its caret button (the menu). */
const readoutBox = (page: Page) => page.getByTestId('zoom-readout');
const field = (page: Page) => page.getByTestId('zoom-readout-input');
const menuButton = (page: Page) => page.getByTestId('zoom-menu-button');
const panel = (page: Page) => page.getByTestId('zoom-menu-panel');
const row = (page: Page, id: string) => page.getByTestId(`zoom-menu-item-${id}`);
const hamburgerButton = (page: Page) => page.getByTestId('app-menu-button');
const hamburgerPanel = (page: Page) => page.getByTestId('app-menu-panel-root');
const contextPanel = (page: Page) => page.getByTestId('context-menu-panel-root');
const selection = (page: Page) => hooks(page, (h) => h.document.selection());

/** Two animation frames: enough for a menu that a handled event opened to render, before asserting that none did. */
const frames = (page: Page) =>
  page.evaluate(() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));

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

async function expectCenter(page: Page, center: { x: number; y: number }): Promise<void> {
  const after = await centerPoint(page);
  expect(after.x).toBeCloseTo(center.x, 6);
  expect(after.y).toBeCloseTo(center.y, 6);
}

async function openByClick(page: Page): Promise<void> {
  await menuButton(page).click();
  await expect(panel(page)).toBeVisible();
  await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'true');
}

async function expectClosed(page: Page): Promise<void> {
  await expect(panel(page)).toHaveCount(0);
  await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'false');
}

async function box(locator: Locator): Promise<Rect> {
  const b = await locator.boundingBox();
  if (b === null) {
    throw new Error('not visible');
  }
  return b;
}

const press = (page: Page, keys: Keys) => pressKeys(page, keys, 'windows');

test.describe('zoom dropdown', () => {
  test.beforeEach(async ({ page }) => {
    await setup(page);
  });

  test.afterEach(({ page }) => {
    expect(pageErrors.get(page)).toEqual([]);
  });

  test('opens on a click with the rows in order and 100% checked, and a second click closes it', async ({ page }) => {
    await expect(menuButton(page)).toHaveAttribute('aria-haspopup', 'menu');
    await expect(menuButton(page)).toHaveAttribute('aria-expanded', 'false');
    await expect(menuButton(page)).not.toHaveAttribute('aria-disabled', /.*/);
    await openByClick(page);

    await expect(panel(page)).toHaveAttribute('role', 'menu');
    await expect(panel(page)).toHaveAttribute('aria-label', 'Zoom');
    await expect(menuButton(page)).toHaveAttribute('aria-controls', (await panel(page).getAttribute('id'))!);

    const rows = panel(page).locator('[role^="menuitem"]');
    expect(await rows.evaluateAll((els) => els.map((e) => e.getAttribute('data-testid')))).toEqual(
      ROWS.map((r) => `zoom-menu-item-${r.id}`),
    );
    for (const r of ROWS) {
      const el = row(page, r.id);
      await expect(el).toContainText(r.label);
      if (r.keys !== null) {
        await expect(el).toContainText(r.keys);
      }
      await expect(el).toHaveAttribute('role', PRESETS.includes(r) ? 'menuitemradio' : 'menuitem');
    }
    await expect(panel(page).getByRole('separator')).toHaveCount(2);

    // Only the preset equal to the zoom is checked: 100% at load.
    for (const r of PRESETS) {
      await expect(row(page, r.id)).toHaveAttribute('aria-checked', r.id === 'view.zoom100' ? 'true' : 'false');
    }
    // Nothing is disabled at 100% with a visible document, except Zoom to Selection with nothing selected.
    for (const r of ROWS) {
      const disabled = r.id === 'view.zoomSelection';
      if (disabled) {
        await expect(row(page, r.id)).toHaveAttribute('aria-disabled', 'true');
      } else {
        await expect(row(page, r.id)).not.toHaveAttribute('aria-disabled', 'true');
      }
    }

    await menuButton(page).click();
    await expectClosed(page);
  });

  test('the check follows the zoom, and no preset is checked between presets', async ({ page }) => {
    await page.evaluate(() => window.__bpTest!.setViewport({ zoom: 4, panX: 0, panY: 0 }));
    await idle(page);
    await openByClick(page);
    for (const r of PRESETS) {
      await expect(row(page, r.id)).toHaveAttribute('aria-checked', r.id === 'view.zoom400' ? 'true' : 'false');
    }
    await page.keyboard.press('Escape');
    await expectClosed(page);

    await page.evaluate(() => window.__bpTest!.setViewport({ zoom: 0.75, panX: 0, panY: 0 }));
    await idle(page);
    await openByClick(page);
    for (const r of PRESETS) {
      await expect(row(page, r.id)).toHaveAttribute('aria-checked', 'false');
    }
  });

  test('choosing 200% sets it about the canvas center, closes the menu and returns focus to the canvas area', async ({
    page,
  }) => {
    const center = await centerPoint(page);
    await openByClick(page);
    await row(page, 'view.zoom200').click();

    await expectClosed(page);
    await expectZoom(page, 2, '200%');
    await expectCenter(page, center);
    await expect(page.getByTestId('canvas-area')).toBeFocused();

    await openByClick(page);
    await expect(row(page, 'view.zoom200')).toHaveAttribute('aria-checked', 'true');
    await expect(row(page, 'view.zoom100')).toHaveAttribute('aria-checked', 'false');
  });

  test('the new presets 25%, 50% and 400% set that zoom about the center', async ({ page }) => {
    const center = await centerPoint(page);
    for (const [id, zoom, text] of [
      ['view.zoom25', 0.25, '25%'],
      ['view.zoom50', 0.5, '50%'],
      ['view.zoom400', 4, '400%'],
    ] as const) {
      await openByClick(page);
      await row(page, id).click();
      await expectClosed(page);
      await expectZoom(page, zoom, text);
      await expectCenter(page, center);
    }
  });

  test('from the keyboard: Enter, Down and Enter run Zoom Out; Up and Up Up Enter choose 100%; focus ends on the button', async ({
    page,
  }) => {
    await page.evaluate(() => window.__bpTest!.setViewport({ zoom: 2, panX: 0, panY: 0 }));
    await idle(page);
    await menuButton(page).focus();

    // Enter opens with the first row (Zoom In) focused; Down moves to Zoom Out.
    await page.keyboard.press('Enter');
    await expect(panel(page)).toBeVisible();
    await expect(row(page, 'view.zoomIn')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(row(page, 'view.zoomOut')).toBeFocused();
    await page.keyboard.press('Enter');
    await expectClosed(page);
    await expectZoom(page, 1.5, '150%');
    await expect(menuButton(page)).toBeFocused();

    // Enter, then Enter on the first row: Zoom In, back to 200%.
    await page.keyboard.press('Enter');
    await expect(row(page, 'view.zoomIn')).toBeFocused();
    await page.keyboard.press('Enter');
    await expectClosed(page);
    await expectZoom(page, 2, '200%');
    await expect(menuButton(page)).toBeFocused();

    // Up opens with the last row focused: 400%, then 200%, then 100%.
    await page.keyboard.press('ArrowUp');
    await expect(row(page, 'view.zoom400')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowUp');
    await expect(row(page, 'view.zoom100')).toBeFocused();
    await page.keyboard.press('Enter');
    await expectClosed(page);
    await expectZoom(page, 1, '100%');
    await expect(menuButton(page)).toBeFocused();
  });

  test('Space and Down open the menu on the first row', async ({ page }) => {
    await menuButton(page).focus();
    await page.keyboard.press('Space');
    await expect(row(page, 'view.zoomIn')).toBeFocused();
    await page.keyboard.press('Escape');
    await expectClosed(page);
    await expect(menuButton(page)).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(row(page, 'view.zoomIn')).toBeFocused();
  });

  test('Zoom to Selection is disabled with nothing selected and works after selecting a rectangle', async ({
    page,
  }) => {
    await openByClick(page);
    await expect(row(page, 'view.zoomSelection')).toHaveAttribute('aria-disabled', 'true');
    const before = await drawn(page);
    // A click on a disabled row does nothing and keeps the menu open.
    await row(page, 'view.zoomSelection').click({ force: true });
    await expect(panel(page)).toBeVisible();
    expect(await drawn(page)).toEqual(before);
    await page.keyboard.press('Escape');
    await expectClosed(page);

    await page.evaluate(() => window.__bpTest!.document.setSelection(['card']));
    await idle(page);
    await openByClick(page);
    await expect(row(page, 'view.zoomSelection')).not.toHaveAttribute('aria-disabled', 'true');
    await row(page, 'view.zoomSelection').click();
    await expectClosed(page);

    const { width, height } = await stored(page);
    // The card is 80 x 40 at (20, 20) on the artboard at the origin: center (60, 40).
    const zoom = Math.min((width - 2 * PADDING) / 80, (height - 2 * PADDING) / 40);
    const v = await expectZoom(page, zoom, `${Math.round(zoom * 100)}%`);
    expect(v.panX + 60 * v.zoom).toBeCloseTo(width / 2, 6);
    expect(v.panY + 40 * v.zoom).toBeCloseTo(height / 2, 6);
  });

  test('Zoom to Fit frames every artboard', async ({ page }) => {
    const { width, height } = await stored(page);
    await openByClick(page);
    await row(page, 'view.zoomFit').click();
    await expectClosed(page);

    const fit = Math.min((width - 2 * PADDING) / 900, (height - 2 * PADDING) / 600);
    const v = await expectZoom(page, fit, `${Math.round(fit * 100)}%`);
    expect(v.panX + 450 * v.zoom).toBeCloseTo(width / 2, 6);
    expect(v.panY + 300 * v.zoom).toBeCloseTo(height / 2, 6);
  });

  test('Zoom In is disabled at 6400% and Zoom Out at 2.5%, reached with the keys', async ({ page }) => {
    await page.getByTestId('canvas-area').focus();
    await page.evaluate(() => window.__bpTest!.setViewport({ zoom: 48, panX: 0, panY: 0 }));
    await idle(page);
    await press(page, 'Mod+Equal');
    await idle(page);
    await expectZoom(page, 64, '6400%');

    await openByClick(page);
    await expect(row(page, 'view.zoomIn')).toHaveAttribute('aria-disabled', 'true');
    await expect(row(page, 'view.zoomOut')).not.toHaveAttribute('aria-disabled', 'true');
    // Disabled: a click does nothing and the menu stays open.
    await row(page, 'view.zoomIn').click({ force: true });
    await expect(panel(page)).toBeVisible();
    await expectZoom(page, 64, '6400%');
    await page.keyboard.press('Escape');
    await expectClosed(page);

    await page.getByTestId('canvas-area').focus();
    await page.evaluate(() => window.__bpTest!.setViewport({ zoom: 0.03125, panX: 0, panY: 0 }));
    await idle(page);
    await press(page, 'Mod+Minus');
    await idle(page);
    await expectZoom(page, 0.025, '2.5%');

    await openByClick(page);
    await expect(row(page, 'view.zoomOut')).toHaveAttribute('aria-disabled', 'true');
    await expect(row(page, 'view.zoomIn')).not.toHaveAttribute('aria-disabled', 'true');
    await row(page, 'view.zoomOut').click({ force: true });
    await expect(panel(page)).toBeVisible();
    await expectZoom(page, 0.025, '2.5%');
  });

  test('Escape closes it and focuses the button; Tab closes it too', async ({ page }) => {
    await openByClick(page);
    await page.keyboard.press('Escape');
    await expectClosed(page);
    await expect(menuButton(page)).toBeFocused();

    await menuButton(page).focus();
    await page.keyboard.press('Enter');
    await expect(panel(page)).toBeVisible();
    await page.keyboard.press('Tab');
    await expectClosed(page);
    await expect(panel(page)).toHaveCount(0);
  });

  test('an outside click on the canvas closes it and leaves the selection alone', async ({ page }) => {
    await page.evaluate(() => window.__bpTest!.document.setSelection(['card']));
    await idle(page);
    await openByClick(page);
    const area = await box(page.getByTestId('canvas-area'));
    // Empty canvas to the right of the artboards (zoom 1, no pan: they end at x = 900).
    await page.mouse.click(area.x + 1100, area.y + 700);
    await expectClosed(page);
    await frames(page);
    expect(await selection(page)).toEqual(['card']);
    await expectZoom(page, 1, '100%');
  });

  test('a wheel over the canvas while it is open closes it and moves nothing', async ({ page }) => {
    await openByClick(page);
    const area = await box(page.getByTestId('canvas-area'));
    await page.mouse.move(area.x + 600, area.y + 500);
    await page.mouse.wheel(0, 200);
    await expectClosed(page);
    await idle(page);
    expect(await drawn(page)).toEqual({ zoom: 1, panX: 0, panY: 0 });
  });

  test('the hamburger and the dropdown are never both open', async ({ page }) => {
    await openByClick(page);
    // The dismissing click is consumed: it closes the dropdown and opens nothing.
    await hamburgerButton(page).click();
    await expectClosed(page);
    await frames(page);
    await expect(hamburgerPanel(page)).toHaveCount(0);

    await hamburgerButton(page).click();
    await expect(hamburgerPanel(page)).toBeVisible();
    await expect(panel(page)).toHaveCount(0);

    // The other way: a click on the readout only closes the hamburger.
    await menuButton(page).click();
    await expect(hamburgerPanel(page)).toHaveCount(0);
    await frames(page);
    await expectClosed(page);

    await menuButton(page).click();
    await expect(panel(page)).toBeVisible();
    await expect(hamburgerPanel(page)).toHaveCount(0);

    // F10 closes the dropdown and opens the hamburger.
    await page.keyboard.press('F10');
    await expect(hamburgerPanel(page)).toBeVisible();
    await expectClosed(page);
  });

  test('a right-click on the canvas while the dropdown is open only closes it', async ({ page }) => {
    await openByClick(page);
    const area = await box(page.getByTestId('canvas-area'));
    await page.mouse.click(area.x + 1100, area.y + 700, { button: 'right' });
    await expectClosed(page);
    await frames(page);
    await expect(contextPanel(page)).toHaveCount(0);

    // The next right-click opens the context menu, which the dropdown then closes.
    await page.mouse.click(area.x + 1100, area.y + 700, { button: 'right' });
    await expect(contextPanel(page)).toBeVisible();
    await menuButton(page).click();
    await expect(contextPanel(page)).toHaveCount(0);
    await frames(page);
    await expectClosed(page);
  });

  test('the panel sits at the bottom of the app bar, left-aligned with the readout when it fits', async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 900 });
    await expect.poll(async () => (await stored(page)).width).toBeGreaterThan(1000);
    const bar = await box(page.locator('header').first());
    expect(bar.height).toBe(APP_BAR_HEIGHT);
    await openByClick(page);
    const readout = await box(readoutBox(page));
    const p = await box(panel(page));
    expect(p.y).toBeCloseTo(bar.y + bar.height, 1); // no gap
    expect(p.y).toBeCloseTo(APP_BAR_HEIGHT, 1);
    expect(p.width).toBeGreaterThanOrEqual(MENU_MIN_WIDTH);
    expect(p.width).toBeGreaterThan(readout.width);
    const vw = 1920;
    // Left on the readout's left edge unless that would pass the right window edge by less than 8px.
    const expected = Math.min(readout.x, vw - SPACE_3 - p.width);
    expect(p.x).toBeCloseTo(expected, 1);
    expect(p.x + p.width).toBeLessThanOrEqual(vw - SPACE_3 + 0.5);
  });

  test('in a narrow window the panel moves left to stay inside', async ({ page }) => {
    await page.setViewportSize({ width: 520, height: 700 });
    await expect.poll(async () => (await stored(page)).width).toBeGreaterThan(0);
    await idle(page);
    await openByClick(page);
    const readout = await box(readoutBox(page));
    const p = await box(panel(page));
    expect(p.y).toBeCloseTo(APP_BAR_HEIGHT, 1);
    expect(p.x).toBeGreaterThanOrEqual(0);
    expect(p.x + p.width).toBeLessThanOrEqual(520 - SPACE_3 + 0.5);
    expect(p.x).toBeCloseTo(Math.min(readout.x, 520 - SPACE_3 - p.width), 1);
    // The readout is near the right edge, so the panel does not start at its left edge.
    expect(readout.x + p.width).toBeGreaterThan(520 - SPACE_3);
    expect(p.x).toBeLessThan(readout.x);
  });

  test('the readout is 76px wide and its text is not clipped at 6400%', async ({ page }) => {
    const initial = await box(readoutBox(page));
    expect(initial.width).toBe(READOUT_WIDTH);
    await page.evaluate(() => window.__bpTest!.setViewport({ zoom: 64, panX: 0, panY: 0 }));
    await idle(page);
    await expect(field(page)).toHaveValue('6400%');

    const b = await box(readoutBox(page));
    expect(b.width).toBe(READOUT_WIDTH);
    const fits = await readoutBox(page).evaluate((readout) => {
      const input = readout.querySelector('input')!;
      const button = readout.querySelector('button')!;
      const icon = button.querySelector('svg')!;
      const t = input.getBoundingClientRect();
      const c = button.getBoundingClientRect();
      const i = icon.getBoundingClientRect();
      const r = readout.getBoundingClientRect();
      return {
        boxOverflow: readout.scrollWidth - readout.clientWidth,
        textOverflow: input.scrollWidth - input.clientWidth,
        fieldLeft: t.left - r.left,
        fieldBeforeCaret: c.left - t.right,
        caretRight: r.right - c.right,
        iconInside: Math.min(i.left - c.left, c.right - i.right),
      };
    });
    expect(fits.boxOverflow).toBeLessThanOrEqual(0);
    expect(fits.textOverflow).toBeLessThanOrEqual(0);
    expect(fits.fieldLeft).toBeGreaterThanOrEqual(0);
    expect(fits.fieldBeforeCaret).toBeGreaterThanOrEqual(0);
    expect(fits.caretRight).toBeGreaterThanOrEqual(0);
    expect(fits.iconInside).toBeGreaterThanOrEqual(0);
  });
});
