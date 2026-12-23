import type { Page } from '@playwright/test';
import { WEB_PORT } from './ports';
import { artboard } from './support/doc';
import { expect, test } from './support/persistent';
import { downloads, pickers } from './support/pickers';
import { appReady } from './support/ready';

// The Home screen: artboard presets and a custom size (issue #13, slice 13a; docs/ui/home-screen.md sections 2 to 11).
// Recent files and Open from computer are slice 13b. The model is read through `__bpTest.document`. These specs load
// without `?home=0`, so Home shows at launch as it does for a user.

const BASE = `http://127.0.0.1:${WEB_PORT}/`;
// The software renderer, as the other specs use: WebGL in a headless browser is slow.
const URL_HOME = `${BASE}?os=windows&bpRenderer=software`;

const PRESETS = [
  { id: 'iphone', label: 'iPhone', width: 375, height: 812, name: 'iPhone – 1' },
  { id: 'android', label: 'Android', width: 360, height: 640, name: 'Android – 1' },
  { id: 'web1920', label: 'Web 1920', width: 1920, height: 1080, name: 'Web 1920 – 1' },
  { id: 'ipad', label: 'iPad', width: 768, height: 1024, name: 'iPad – 1' },
] as const;

const home = (page: Page) => page.getByTestId('home-screen');
const tile = (page: Page, id: string) => page.getByTestId(`home-preset-${id}`);
const widthInput = (page: Page) => page.getByTestId('home-custom-width');
const heightInput = (page: Page) => page.getByTestId('home-custom-height');
const widthError = (page: Page) => page.getByTestId('home-custom-width-error');
const heightError = (page: Page) => page.getByTestId('home-custom-height-error');
const create = (page: Page) => page.getByTestId('home-custom-create');
const unsaved = (page: Page) => page.getByTestId('unsaved-dialog');
const item = (page: Page, id: string) => page.getByTestId(`app-menu-item-${id}`);
const main = (page: Page) => page.locator('main');

const json = (page: Page) => page.evaluate(() => window.__bpTest!.document.json());
const state = (page: Page) => page.evaluate(() => window.__bpTest!.document.state());

/** Waits for the hooks and the canvas. */
async function ready(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    try {
      return window.__bpTest?.document.state() !== undefined;
    } catch {
      return false; // the app hasn't registered its runtime yet
    }
  });
  await appReady(page);
  await page.waitForFunction(() => Boolean(window.__bpTest?.backendKind()), undefined, { timeout: 30_000 });
}

async function load(page: Page, url = URL_HOME): Promise<void> {
  await page.goto(url);
  await ready(page);
}

/** The model's one page and its artboards, in page order. */
async function model(page: Page) {
  const doc = JSON.parse(await json(page)) as {
    pages: { children: string[] }[];
    nodes: Record<
      string,
      { type: string; name: string; width: number; height: number; transform: number[]; clipContent?: boolean }
    >;
  };
  expect(doc.pages).toHaveLength(1);
  return { roots: doc.pages[0]!.children.map((id) => doc.nodes[id]!), count: Object.keys(doc.nodes).length };
}

async function expectBlank(page: Page): Promise<void> {
  expect(await model(page)).toEqual({ roots: [], count: 0 });
}

/** Home has closed onto a fresh document holding exactly this artboard (spec section 7). */
async function expectArtboard(page: Page, want: { name: string; width: number; height: number }): Promise<void> {
  await expect(home(page)).toHaveCount(0);
  const { roots, count } = await model(page);
  expect(count).toBe(1);
  expect(roots).toHaveLength(1);
  const { name, width, height } = want;
  expect(roots[0]).toMatchObject({ type: 'artboard', name, width, height, transform: [1, 0, 0, 1, 0, 0] });
  expect(await state(page)).toMatchObject({ name: 'Untitled', edited: false, hasHandle: false, canRevert: false });
  expect(await page.evaluate(() => window.__bpTest!.document.selection())).toEqual([]);
  await expect(main(page)).toBeFocused();
}

/** Zoom to Fit with 40px padding, never above 100%, the artboard in the middle of the canvas (spec section 7). */
async function expectCentred(page: Page, width: number, height: number): Promise<void> {
  await expect
    .poll(async () => {
      const view = await page.evaluate(() => window.__bpTest!.document.view());
      const zoom = Math.min(1, (view.width - 80) / width, (view.height - 80) / height);
      return {
        zoom: Math.abs(view.zoom - zoom) < 0.001,
        x: Math.abs((width / 2) * view.zoom + view.panX - view.width / 2) <= 1,
        y: Math.abs((height / 2) * view.zoom + view.panY - view.height / 2) <= 1,
      };
    })
    .toEqual({ zoom: true, x: true, y: true });
}

async function openFileMenu(page: Page): Promise<void> {
  await page.getByTestId('app-menu-button').click();
  await item(page, 'file').click();
}

async function newFromHome(page: Page): Promise<void> {
  await openFileMenu(page);
  await item(page, 'file.newFromHome').click();
  await expect(home(page)).toBeVisible();
}

/** Makes the document behind edited, with one artboard, and returns it. */
async function edit(page: Page): Promise<string> {
  await page.evaluate(
    (node) => {
      const { document: hooks } = window.__bpTest!;
      const { pages } = JSON.parse(hooks.json()) as { pages: { id: string }[] };
      hooks.dispatch('node.insert', { parentId: pages[0]!.id, node });
    },
    artboard('existing', 0, 0, 200, 100, [], { name: 'Existing' }),
  );
  return json(page);
}

const errors = new WeakMap<Page, string[]>();

test.beforeEach(({ page }) => {
  const seen: string[] = [];
  errors.set(page, seen);
  page.on('console', (msg) => msg.type() === 'error' && seen.push(msg.text()));
  page.on('pageerror', (err) => seen.push(err.message));
  page.on('dialog', (dialog) => void dialog.accept()); // the `beforeunload` box of an edited document
});

test.afterEach(({ page }) => {
  expect(errors.get(page)).toEqual([]);
});

test.describe('at launch', () => {
  test('shows Home over a blank document, with the iPhone tile focused', async ({ page }) => {
    await load(page);
    await expect(page.getByRole('region', { name: 'New document' })).toBeVisible();
    await expect(tile(page, 'iphone')).toBeFocused();
    for (const { id, label, width, height } of PRESETS) {
      await expect(page.getByRole('button', { name: `${label}, ${width} by ${height}` })).toBeVisible();
      await expect(tile(page, id)).toContainText(`${width} × ${height}`);
    }
    await expect(widthInput(page)).toHaveValue('1280');
    await expect(heightInput(page)).toHaveValue('800');
    await expect(main(page)).toHaveAttribute('inert', '');
    await expectBlank(page);
  });

  test('?home=0 skips it', async ({ page }) => {
    await load(page, `${URL_HOME}&home=0`);
    await expect(home(page)).toHaveCount(0);
    await expect(main(page)).not.toHaveAttribute('inert');
  });
});

test.describe('preset tiles', () => {
  for (const preset of PRESETS) {
    test(`${preset.label} creates one ${preset.width} × ${preset.height} artboard`, async ({ page }) => {
      await load(page);
      await tile(page, preset.id).click();

      await expectArtboard(page, { name: preset.name, width: preset.width, height: preset.height });
      await expectCentred(page, preset.width, preset.height);
      // Not an edit: nothing to undo.
      await page.getByTestId('app-menu-button').click();
      await item(page, 'edit').click();
      await expect(item(page, 'edit.undo')).toHaveAttribute('aria-disabled', 'true');
    });
  }

  test('the arrows, Home and End move among the tiles, and Enter and Space create', async ({ page }) => {
    await load(page);
    for (const [key, id] of [
      ['ArrowRight', 'android'],
      ['ArrowDown', 'web1920'],
      ['End', 'ipad'],
      ['ArrowRight', 'iphone'],
      ['ArrowLeft', 'ipad'],
      ['ArrowUp', 'web1920'],
      ['Home', 'iphone'],
      ['ArrowRight', 'android'],
    ] as const) {
      await page.keyboard.press(key);
      await expect(tile(page, id)).toBeFocused();
    }
    // The group is one tab stop, and remembers its tile.
    await page.keyboard.press('Tab');
    await expect(widthInput(page)).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(tile(page, 'android')).toBeFocused();

    await page.keyboard.press('Enter');
    await expectArtboard(page, PRESETS[1]);

    await newFromHome(page);
    await expect(tile(page, 'iphone')).toBeFocused();
    await page.keyboard.press(' ');
    await expectArtboard(page, PRESETS[0]);
  });

  test('a tile chosen before the canvas has loaded still shows its artboard centred', async ({ page }) => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/*.wasm', async (route) => {
      await gate;
      await route.continue();
    });
    await page.goto(URL_HOME);
    await appReady(page);
    // No hooks until CanvasKit has loaded, so only the page shows that the tile was taken.
    await tile(page, 'web1920').click();
    await expect(home(page)).toHaveCount(0);
    release();
    await ready(page);
    await expectArtboard(page, PRESETS[2]);
    await expectCentred(page, 1920, 1080);
  });
});

test.describe('custom size', () => {
  for (const [how, submit] of [
    ['Enter in the width', (page: Page) => widthInput(page).press('Enter')],
    ['Enter in the height', (page: Page) => heightInput(page).press('Enter')],
    ['Create', (page: Page) => create(page).click()],
  ] as const) {
    test(`a valid size is created with ${how}`, async ({ page }) => {
      await load(page);
      await widthInput(page).fill('500');
      await heightInput(page).fill(' 300 ');
      await submit(page);
      await expectArtboard(page, { name: 'Custom Size – 1', width: 500, height: 300 });
      await expectCentred(page, 500, 300); // small: stays at 100%
    });
  }

  for (const [width, height] of [
    [1, 1],
    [16384, 16384],
  ] as const) {
    test(`the limit ${width} × ${height} is allowed`, async ({ page }) => {
      await load(page);
      await widthInput(page).fill(String(width));
      await heightInput(page).fill(String(height));
      await create(page).click();
      await expectArtboard(page, { name: 'Custom Size – 1', width, height });
    });
  }

  const messages = (side: 'Width' | 'Height') => {
    const noun = side.toLowerCase();
    return {
      empty: `Enter a ${noun}.`,
      notWhole: `${side} must be a whole number.`,
      outOfRange: `${side} must be between 1 and 16384.`,
    };
  };
  const INVALID = [
    ['', 'empty'],
    ['   ', 'empty'],
    ['1.5', 'notWhole'],
    ['abc', 'notWhole'],
    ['-5', 'notWhole'],
    ['+5', 'notWhole'],
    ['1e3', 'notWhole'],
    ['1,000', 'notWhole'],
    ['100px', 'notWhole'],
    ['0', 'outOfRange'],
    ['16385', 'outOfRange'],
  ] as const;

  for (const side of ['Width', 'Height'] as const) {
    test(`an invalid ${side.toLowerCase()} shows its message and creates nothing`, async ({ page }) => {
      await load(page);
      const input = side === 'Width' ? widthInput(page) : heightInput(page);
      const other = side === 'Width' ? heightInput(page) : widthInput(page);
      const error = side === 'Width' ? widthError(page) : heightError(page);
      const otherError = side === 'Width' ? heightError(page) : widthError(page);

      for (const [value, problem] of INVALID) {
        for (const submit of [() => input.press('Enter'), () => create(page).click()]) {
          await input.fill(value);
          await submit();
          await expect(error, JSON.stringify(value)).toHaveText(messages(side)[problem]);
          await expect(error).toHaveAttribute('role', 'alert');
          await expect(input).toHaveAttribute('aria-invalid', 'true');
          await expect(input).toHaveAccessibleDescription(messages(side)[problem]);
          await expect(input).toBeFocused();
          await expect(input).toHaveValue(value); // never clamped or rewritten
          await expect(otherError).toHaveText('');
          await expect(other).not.toHaveAttribute('aria-invalid');
          await expect(home(page)).toBeVisible();
        }
      }
      await expectBlank(page);
      expect(await state(page)).toMatchObject({ name: 'Untitled', edited: false });
    });
  }

  test('both fields invalid: two messages, width first, and the width is focused and selected', async ({ page }) => {
    await load(page);
    await widthInput(page).fill('0');
    await heightInput(page).fill('abc');
    await create(page).click();
    await expect(page.getByRole('alert')).toHaveText([
      'Width must be between 1 and 16384.',
      'Height must be a whole number.',
    ]);
    await expect(widthInput(page)).toBeFocused();
    await page.keyboard.type('640'); // replaces the selected value
    await expect(widthInput(page)).toHaveValue('640');
    await expect(widthError(page)).toHaveText('');
    await expect(heightError(page)).toHaveText('Height must be a whole number.');
    await expectBlank(page);
  });

  test('leaving a changed field validates it; typing never adds an error', async ({ page }) => {
    await load(page);
    await widthInput(page).fill('abc');
    await expect(widthError(page)).toHaveText('');
    await heightInput(page).focus();
    await expect(widthError(page)).toHaveText('Width must be a whole number.');
    await widthInput(page).fill('12');
    await expect(widthError(page)).toHaveText('');
    await expect(widthInput(page)).not.toHaveAttribute('aria-invalid');
    await expectBlank(page);
  });

  test('Escape restores a changed field, and the next Escape closes Home', async ({ page }) => {
    await load(page);
    await widthInput(page).fill('0');
    await widthInput(page).press('Enter');
    await expect(widthError(page)).not.toHaveText('');

    await page.keyboard.press('Escape');
    await expect(widthInput(page)).toHaveValue('1280');
    await expect(widthError(page)).toHaveText('');
    await expect(widthInput(page)).toBeFocused();
    await expect(home(page)).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(home(page)).toHaveCount(0);
    await expect(main(page)).toBeFocused();
    await expectBlank(page);
  });

  test('the defaults come back each time Home opens', async ({ page }) => {
    await load(page);
    await widthInput(page).fill('42');
    await page.getByTestId('home-close').click();
    await newFromHome(page);
    await expect(widthInput(page)).toHaveValue('1280');
    await expect(heightInput(page)).toHaveValue('800');
  });
});

test.describe('closing and reopening', () => {
  for (const [how, close] of [
    ['Escape', (page: Page) => page.keyboard.press('Escape')],
    ['Close', (page: Page) => page.getByRole('button', { name: 'Close Home' }).click()],
  ] as const) {
    test(`${how} returns to the unchanged document, at launch and from File > New from Home`, async ({ page }) => {
      await load(page);
      const blank = await json(page);
      await close(page);
      await expect(home(page)).toHaveCount(0);
      await expect(main(page)).toBeFocused();
      expect(await json(page)).toBe(blank);

      const edited = await edit(page);
      const view = await page.evaluate(() => window.__bpTest!.document.view());
      await newFromHome(page);
      await expect(tile(page, 'iphone')).toBeFocused();
      await expect(unsaved(page)).toHaveCount(0); // opening Home discards nothing
      await close(page);
      await expect(home(page)).toHaveCount(0);
      await expect(main(page)).toBeFocused();
      expect(await json(page)).toBe(edited);
      expect(await state(page)).toMatchObject({ edited: true });
      expect(await page.evaluate(() => window.__bpTest!.document.view())).toEqual(view);
    });
  }

  test('Escape with the app menu open closes the menu, not Home', async ({ page }) => {
    await load(page);
    await page.getByTestId('app-menu-button').click();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('app-menu-panel-root')).toHaveCount(0);
    await expect(home(page)).toBeVisible();
  });

  test('document commands are disabled while Home is open', async ({ page }) => {
    await load(page);
    await openFileMenu(page);
    for (const id of ['file.newFromHome', 'file.save', 'file.saveAs', 'file.revert']) {
      await expect(item(page, id), id).toHaveAttribute('aria-disabled', 'true');
    }
    for (const id of ['file.new', 'file.open']) {
      await expect(item(page, id), id).not.toHaveAttribute('aria-disabled', 'true');
    }
  });

  test('Ctrl+N makes a blank document and closes Home; New itself does not open it', async ({ page }) => {
    await load(page);
    await page.keyboard.press('Control+N');
    await expect(home(page)).toHaveCount(0);
    await expect(main(page)).toBeFocused();
    await expectBlank(page);
    await page.keyboard.press('Control+N');
    await expect(home(page)).toHaveCount(0);
  });
});

test.describe('over an edited document', () => {
  const choices = [
    ['a tile', (page: Page) => tile(page, 'android').click(), (page: Page) => tile(page, 'android'), PRESETS[1]],
    [
      'Create',
      (page: Page) => create(page).click(),
      (page: Page) => create(page),
      { name: 'Custom Size – 1', width: 1280, height: 800 },
    ],
  ] as const;

  for (const [what, choose, control, result] of choices) {
    test(`${what} asks about unsaved changes: Cancel keeps Home and the document, Don’t save creates`, async ({
      page,
    }) => {
      await load(page);
      await page.getByTestId('home-close').click();
      const edited = await edit(page);
      await newFromHome(page);

      await choose(page);
      await expect(unsaved(page)).toBeVisible();
      expect(await json(page)).toBe(edited);
      await page.getByTestId('unsaved-cancel').click();
      await expect(unsaved(page)).toHaveCount(0);
      await expect(home(page)).toBeVisible();
      await expect(control(page)).toBeFocused();
      expect(await json(page)).toBe(edited);
      expect(await state(page)).toMatchObject({ edited: true, busy: null });

      // Escape goes to the dialog first: it cancels, and Home stays.
      await choose(page);
      await expect(unsaved(page)).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(unsaved(page)).toHaveCount(0);
      await expect(home(page)).toBeVisible();
      expect(await json(page)).toBe(edited);

      await choose(page);
      await page.getByTestId('unsaved-discard').click();
      await expectArtboard(page, result);
    });
  }

  test('Save in the prompt writes the old document, then creates the new one', async ({ page, browserName }, info) => {
    const files = browserName === 'chromium' ? pickers : downloads;
    await files.install(page);
    await load(page);
    await page.getByTestId('home-close').click();
    await edit(page);
    await newFromHome(page);
    await tile(page, 'ipad').click();

    const { bytes } = await files.save(page, info, () => page.getByTestId('unsaved-save').click());
    expect(bytes.subarray(0, 2).toString('latin1'), 'a .bp file is a zip').toBe('PK');
    await expectArtboard(page, PRESETS[3]);
  });
});

test.describe('with a recovery copy', () => {
  async function leaveCopy(page: Page): Promise<string> {
    await load(page, `${URL_HOME}&home=0`);
    const edited = await edit(page);
    await expect
      .poll(() => page.evaluate(() => window.__bpTest!.document.recovery().writes), { timeout: 15_000 })
      .toBeGreaterThanOrEqual(1);
    await page.goto(URL_HOME);
    await expect(page.getByTestId('recovery-dialog')).toBeVisible();
    await expect(home(page)).toBeVisible(); // the dialog opens over Home
    return edited;
  }

  test('Restore closes Home and shows the restored document', async ({ page }) => {
    const edited = await leaveCopy(page);
    await page.getByTestId('recovery-restore').click();
    await expect(home(page)).toHaveCount(0);
    await expect(main(page)).toBeFocused();
    await ready(page); // the dialog can be answered before CanvasKit has loaded
    expect(await json(page)).toBe(edited);
  });

  test('Discard leaves Home open with the first tile focused', async ({ page }) => {
    await leaveCopy(page);
    await page.getByTestId('recovery-discard').click();
    await expect(page.getByTestId('recovery-dialog')).toHaveCount(0);
    await expect(home(page)).toBeVisible();
    await expect(tile(page, 'iphone')).toBeFocused();
    await ready(page);
    await expectBlank(page);
  });
});
