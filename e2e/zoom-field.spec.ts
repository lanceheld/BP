// Issue #14, slice 14e: typing a zoom into the app bar's readout (docs/ui/canvas-navigation.md sections 6b and 6c), with
// the real mouse and keyboard. The renderer's viewport (`__bpTest.viewport()`) and the view store's
// (`__bpTest.document.view()`) are checked as well as the field, so a test proves what the canvas draws and not only what
// the field says.
import { expect, test, type Page } from '@playwright/test';
import { artboard, rect } from './support/doc';
import { hooks, type Viewport } from './support/hooks';
import { pressKeys, type Keys } from './support/keys';
import { idle, open, pageErrors } from './support/page';

type Os = 'windows' | 'mac';

const NODES = {
  home: artboard('home', 0, 0, 400, 600, [], { name: 'Home' }),
  card: rect('card', 20, 20, 80, 40),
};

async function setup(page: Page, os: Os = 'windows'): Promise<void> {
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
const panel = (page: Page) => page.getByTestId('zoom-menu-panel');
const row = (page: Page, id: string) => page.getByTestId(`zoom-menu-item-${id}`);
const canvasArea = (page: Page) => page.getByTestId('canvas-area');
const host = (page: Page) => page.locator('.bp-canvas-host');

/** The drawn and stored viewports agree on `zoom`, and the field and the caret's name show `text`. */
async function expectZoom(page: Page, zoom: number, text: string): Promise<Viewport> {
  await expect.poll(async () => (await drawn(page)).zoom).toBeCloseTo(zoom, 9);
  await idle(page);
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

/** The field's selected range, as `[start, end]`. */
const selectedRange = (page: Page) =>
  field(page).evaluate((el) => [(el as HTMLInputElement).selectionStart, (el as HTMLInputElement).selectionEnd]);

/** The field is focused with all of its text selected. */
async function expectAllSelected(page: Page): Promise<void> {
  await expect(field(page)).toBeFocused();
  await expect.poll(async () => selectedRange(page)).toEqual([0, (await field(page).inputValue()).length]);
}

/** Clicks the field, which selects its text, and types `text` over it. */
async function typeOver(page: Page, text: string): Promise<void> {
  await field(page).click();
  await expectAllSelected(page);
  await page.keyboard.type(text);
}

async function canvasBox(page: Page) {
  const box = await page.getByTestId('canvas').boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

/** Moves the pointer over the canvas and zooms with one notch of the wheel and the Control key (negative zooms in). */
async function ctrlWheel(page: Page, deltaY: number): Promise<void> {
  const box = await canvasBox(page);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, deltaY);
  await page.keyboard.up('Control');
}

/** Sets the viewport through the hook (a zoom no real input lands on exactly) and waits for the frame. */
async function setZoom(page: Page, zoom: number): Promise<void> {
  await page.evaluate((z) => window.__bpTest!.setViewport({ zoom: z, panX: 0, panY: 0 }), zoom);
  await idle(page);
}

test.afterEach(({ page }) => {
  expect(pageErrors.get(page)).toEqual([]);
});

test.describe('editable zoom readout', () => {
  test.beforeEach(async ({ page }) => {
    await setup(page);
  });

  test('a click selects the text; 150 and Enter zooms about the canvas center and focuses the canvas', async ({
    page,
  }) => {
    // A pan first, so that keeping the center fixed isn't the same as keeping the pan.
    const box = await canvasBox(page);
    await page.mouse.move(box.x + 500, box.y + 400);
    await page.mouse.wheel(70, 130);
    await expect.poll(async () => (await stored(page)).panY).toBeLessThan(0);
    await idle(page);
    const center = await centerPoint(page);

    await typeOver(page, '150');
    await expect(field(page)).toHaveValue('150');
    // Typing alone applies nothing.
    expect((await drawn(page)).zoom).toBe(1);
    await page.keyboard.press('Enter');

    await expectZoom(page, 1.5, '150%');
    await expectCenter(page, center);
    await expect(canvasArea(page)).toBeFocused();
  });

  for (const [typed, zoom, shown] of [
    ['150%', 1.5, '150%'],
    [' 150 % ', 1.5, '150%'],
    ['33.5%', 0.335, '34%'],
    ['33,5', 0.335, '34%'],
    ['.5', 0.025, '2.5%'],
    ['1', 0.025, '2.5%'],
    ['9999', 64, '6400%'],
    ['10000', 64, '6400%'],
  ] as const) {
    test(`typing "${typed}" and Enter gives ${shown}`, async ({ page }) => {
      const center = await centerPoint(page);
      await typeOver(page, typed);
      await page.keyboard.press('Enter');
      await expectZoom(page, zoom, shown);
      await expectCenter(page, center);
      await expect(canvasArea(page)).toBeFocused();
    });
  }

  for (const typed of ['abc', '-5', '+5', '0', '1e3', '%50', '1,600']) {
    test(`typing "${typed}" and Enter changes nothing and reverts`, async ({ page }) => {
      await setZoom(page, 2);
      const before = await expectZoom(page, 2, '200%');
      await typeOver(page, typed);
      await expect(field(page)).toHaveValue(typed);
      await page.keyboard.press('Enter');
      await expectZoom(page, 2, '200%');
      expect(await drawn(page)).toEqual(before);
      await expect(canvasArea(page)).toBeFocused();
      await expect(field(page)).not.toHaveAttribute('aria-invalid');
    });
  }

  test('emptying the field and pressing Enter reverts', async ({ page }) => {
    await field(page).click();
    await expectAllSelected(page);
    await page.keyboard.press('Backspace');
    await expect(field(page)).toHaveValue('');
    await page.keyboard.press('Enter');
    await expectZoom(page, 1, '100%');
    await expect(canvasArea(page)).toBeFocused();
  });

  test('Escape reverts a valid edit, focuses the canvas and leaves the selection alone', async ({ page }) => {
    await page.evaluate(() => window.__bpTest!.document.setSelection(['card']));
    await idle(page);
    await typeOver(page, '200');
    await page.keyboard.press('Escape');
    await expectZoom(page, 1, '100%');
    await expect(canvasArea(page)).toBeFocused();
    expect(await hooks(page, (h) => h.document.selection())).toEqual(['card']);
  });

  test('Tab applies a valid edit and moves to the caret, then to Preview', async ({ page }) => {
    const center = await centerPoint(page);
    await typeOver(page, '33,5');
    await page.keyboard.press('Tab');
    await expectZoom(page, 0.335, '34%');
    await expectCenter(page, center);
    await expect(menuButton(page)).toBeFocused();

    await page.keyboard.press('Tab');
    await expect(page.getByTestId('preview-button')).toBeFocused();

    // Back into the field: it takes the focus with its text selected.
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    await expectAllSelected(page);
    await page.keyboard.type('250');
    await page.keyboard.press('Shift+Tab');
    await expectZoom(page, 2.5, '250%');
    await expect(field(page)).not.toBeFocused();
  });

  test('Tab reverts an invalid edit', async ({ page }) => {
    await typeOver(page, 'abc');
    await page.keyboard.press('Tab');
    await expectZoom(page, 1, '100%');
    await expect(menuButton(page)).toBeFocused();
  });

  test('a click on the canvas applies a valid edit', async ({ page }) => {
    const center = await centerPoint(page);
    await typeOver(page, '50');
    const box = await canvasBox(page);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expectZoom(page, 0.5, '50%');
    await expectCenter(page, center);
    await expect(field(page)).not.toBeFocused();
  });

  test('leaving an unedited field keeps the exact zoom', async ({ page }) => {
    await setZoom(page, 2 / 3);
    for (const key of ['Enter', 'Tab', 'Escape']) {
      await field(page).click();
      await expect(field(page)).toBeFocused();
      await page.keyboard.press(key);
      await expect(field(page)).not.toBeFocused();
      await expectZoom(page, 2 / 3, '67%');
    }
  });

  test('a later click places the caret and a double-click selects again', async ({ page }) => {
    await field(page).click();
    await expectAllSelected(page);
    // At the far left of the right-aligned text, so the caret lands before the first character.
    await field(page).click({ position: { x: 3, y: 14 } });
    await expect.poll(() => selectedRange(page)).toEqual([0, 0]);
    await field(page).dblclick();
    await expect
      .poll(async () => {
        const [start, end] = await selectedRange(page);
        return end! - start!;
      })
      .toBeGreaterThan(0);
  });

  test('arrows, Home, End and Alt+Down move the caret, not the zoom, and open no menu', async ({ page }) => {
    await field(page).click();
    await expectAllSelected(page);
    for (const key of ['ArrowUp', 'ArrowDown', 'Home', 'End', 'ArrowLeft', 'ArrowRight', 'Alt+ArrowDown']) {
      await page.keyboard.press(key);
    }
    await expect(field(page)).toBeFocused();
    await expect(panel(page)).toHaveCount(0);
    await expectZoom(page, 1, '100%');
  });

  test('Space types a space in the field and does not pan', async ({ page }) => {
    await field(page).click();
    await expectAllSelected(page);
    await page.keyboard.press('End');
    await page.keyboard.down('Space');
    await expect(field(page)).toHaveValue('100% ');
    // The canvas isn't made ready to pan (no hand cursor) while Space is held in the field.
    await expect(host(page)).not.toHaveAttribute('data-bp-pan');
    await page.keyboard.up('Space');
    await expect(field(page)).toBeFocused();
    await idle(page);
    expect(await drawn(page)).toEqual({ zoom: 1, panX: 0, panY: 0 });
  });

  test('the caret opens the dropdown, and choosing a preset updates the field', async ({ page }) => {
    const center = await centerPoint(page);
    await menuButton(page).click();
    await expect(panel(page)).toBeVisible();
    await row(page, 'view.zoom400').click();
    await expect(panel(page)).toHaveCount(0);
    await expectZoom(page, 4, '400%');
    await expectCenter(page, center);

    // From the keyboard: focus comes back to the caret, and the field has the new level.
    await menuButton(page).focus();
    await page.keyboard.press('ArrowUp');
    await expect(row(page, 'view.zoom400')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await expectZoom(page, 2, '200%');
    await expect(menuButton(page)).toBeFocused();
  });

  test('a click on the caret applies the typed level first, and the menu shows it checked', async ({ page }) => {
    await typeOver(page, '50');
    await menuButton(page).click();
    await expect(panel(page)).toBeVisible();
    await expect(row(page, 'view.zoom50')).toHaveAttribute('aria-checked', 'true');
    await expect(row(page, 'view.zoom100')).toHaveAttribute('aria-checked', 'false');
    await expectZoom(page, 0.5, '50%');

    // A preset then replaces the typed level.
    await row(page, 'view.zoom200').click();
    await expectZoom(page, 2, '200%');
  });

  test('a press on the field while the menu is open only closes the menu', async ({ page }) => {
    await menuButton(page).click();
    await expect(panel(page)).toBeVisible();
    await field(page).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(field(page)).not.toBeFocused();
    await expectZoom(page, 1, '100%');
  });

  test('an unedited field follows a wheel zoom and stays selected', async ({ page }) => {
    await field(page).click();
    await expectAllSelected(page);
    await ctrlWheel(page, -100);
    const zoom = Math.exp(0.25); // one notch (canvas-navigation.md section 5)
    await expect.poll(async () => (await drawn(page)).zoom).toBeCloseTo(zoom, 6);
    await expect(field(page)).toHaveValue('128%');
    await expectAllSelected(page);
    // Typing replaces the new value, and Enter applies it.
    await page.keyboard.type('300');
    await page.keyboard.press('Enter');
    await expectZoom(page, 3, '300%');
  });

  test('an unfocused field follows key and wheel zooms', async ({ page }) => {
    await canvasArea(page).focus();
    await pressKeys(page, 'Mod+2', 'windows');
    await expectZoom(page, 2, '200%');
    await pressKeys(page, 'Mod+Minus', 'windows');
    await expectZoom(page, 1.5, '150%');
    await ctrlWheel(page, -100);
    const zoom = 1.5 * Math.exp(0.25);
    await expect.poll(async () => (await drawn(page)).zoom).toBeCloseTo(zoom, 6);
    await expect(field(page)).toHaveValue(`${Math.round(zoom * 100)}%`);
  });

  test('an edited field keeps its text through a wheel zoom; Enter applies it over the new zoom', async ({ page }) => {
    await typeOver(page, '250');
    await ctrlWheel(page, -100);
    await expect.poll(async () => (await drawn(page)).zoom).toBeCloseTo(Math.exp(0.25), 6);
    await idle(page);
    await expect(field(page)).toHaveValue('250');
    await expect(menuButton(page)).toHaveAccessibleName('Zoom menu, 128%');
    const center = await centerPoint(page);
    await page.keyboard.press('Enter');
    await expectZoom(page, 2.5, '250%');
    await expectCenter(page, center);
  });

  test('Escape after a wheel zoom reverts an edited field to the new zoom', async ({ page }) => {
    await typeOver(page, '250');
    await ctrlWheel(page, -100);
    await expect.poll(async () => (await drawn(page)).zoom).toBeCloseTo(Math.exp(0.25), 6);
    await expect(field(page)).toHaveValue('250');
    await page.keyboard.press('Escape');
    await expectZoom(page, Math.exp(0.25), '128%');
  });

  test('a modal dialog reverts the typed text and applies nothing', async ({ page }) => {
    await typeOver(page, '250');
    // Setup's inserts are unsaved changes, so New asks. Not awaited in the page: `run` waits for the answer.
    const running = page.evaluate(() => window.__bpTest!.document.run('file.new'));
    const dialog = page.getByRole('alertdialog', { name: 'Save your changes?' });
    await expect(dialog).toBeVisible();
    await expect(field(page)).toHaveValue('100%');
    expect((await drawn(page)).zoom).toBe(1);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await running;
    await expectZoom(page, 1, '100%');
  });
});

for (const os of ['windows', 'mac'] as const) {
  test(`zoom keys typed in the field are prevented and zoom neither the canvas nor the page on ${os}`, async ({
    page,
  }) => {
    await setup(page, os);
    await setZoom(page, 2);
    // Records, after the app has handled it, whether each modified key was kept from the browser.
    await page.evaluate(() => {
      const seen: [string, boolean][] = [];
      (window as unknown as { seenKeys: typeof seen }).seenKeys = seen;
      window.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && !['Control', 'Meta', 'Shift'].includes(e.key)) {
          seen.push([e.code, e.defaultPrevented]);
        }
      });
    });
    const metrics = () =>
      page.evaluate(() => [window.devicePixelRatio, window.innerWidth, window.visualViewport!.scale]);
    const before = await metrics();
    await field(page).click();
    await expectAllSelected(page);

    const prevented: Keys[] = ['Mod+Equal', 'Mod+Shift+Equal', 'Mod+Minus', 'Mod+0'];
    for (const keys of prevented) {
      await pressKeys(page, keys, os);
    }
    // The number pad's plus isn't in the keymap, but with Cmd or Ctrl it zooms a browser too.
    await page.keyboard.press(`${os === 'mac' ? 'Meta' : 'Control'}+NumpadAdd`);
    const seen = await page.evaluate(() => (window as unknown as { seenKeys: [string, boolean][] }).seenKeys);
    expect(seen).toEqual([
      ['Equal', true],
      ['Equal', true],
      ['Minus', true],
      ['Digit0', true],
      ['NumpadAdd', true],
    ]);
    // The other zoom keys are Mod shortcuts, which a text field keeps from running.
    for (const keys of ['Mod+1', 'Mod+2', 'Mod+3'] as const) {
      await pressKeys(page, keys, os);
    }

    await idle(page);
    await expect(field(page)).toBeFocused();
    expect(await drawn(page)).toEqual({ zoom: 2, panX: 0, panY: 0 });
    await expect(field(page)).toHaveValue('200%');
    expect(await metrics()).toEqual(before);
  });
}
