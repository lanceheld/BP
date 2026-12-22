import { expect, test, type Dialog, type FileChooser, type Page, type TestInfo } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { WEB_PORT } from './ports';
import { appReady } from './support/ready';

// New, Open, Save, Revert and Close in the web build (issue #8, slice 8d; ADR 0015 "Tests", docs/ui/document-dialogs.md).
// The editor and session are the real ones, reached through `__bpTest.document`. `?os=` picks the modifier key and the
// look, so the keys pressed don't depend on the machine that runs the tests.
interface DocumentState {
  name: string;
  edited: boolean;
  canRevert: boolean;
  busy: string | null;
  hasHandle: boolean;
}
type Hooks = {
  document: {
    dispatch(type: string, args: unknown): void;
    json(): string;
    state(): DocumentState;
    run(id: string): Promise<void>;
  };
  overlayTitles(): { text: string }[];
  whenIdle(): Promise<void>;
};
type TestWindow = { __bpTest?: Hooks; __bpPick?: string };

const url = (os: string) => `http://127.0.0.1:${WEB_PORT}/?os=${os}`;

const fixture = JSON.parse(readFileSync(new URL('./fixtures/render-basic.bp', import.meta.url), 'utf8')) as {
  nodes: Record<string, Record<string, unknown>>;
};

async function load(page: Page, os = 'windows'): Promise<void> {
  await page.goto(url(os));
  await ready(page);
}

/** `__bpTest.document` throws until the app has registered its runtime. */
async function ready(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    try {
      return (window as unknown as TestWindow).__bpTest?.document.state() !== undefined;
    } catch {
      return false;
    }
  });
  await appReady(page);
}

const json = (page: Page) => page.evaluate(() => (window as unknown as TestWindow).__bpTest!.document.json());
const state = (page: Page) => page.evaluate(() => (window as unknown as TestWindow).__bpTest!.document.state());

/** Adds an artboard through the real editor and returns the document. */
async function edit(page: Page, name = 'Checkout'): Promise<string> {
  const node = { ...fixture.nodes.board, id: `id-${name}`, name, children: [] };
  await page.evaluate((n) => {
    const { document: hooks } = (window as unknown as TestWindow).__bpTest!;
    const { pages } = JSON.parse(hooks.json()) as { pages: { id: string }[] };
    hooks.dispatch('node.insert', { parentId: pages[0]!.id, node: n });
  }, node);
  return json(page);
}

/** Starts a file command without waiting for it: it may be waiting for a dialog. */
const run = (page: Page, id: string) =>
  page.evaluate((command) => {
    void (window as unknown as TestWindow).__bpTest!.document.run(command);
  }, id);

const artboards = (text: string) =>
  Object.values((JSON.parse(text) as { nodes: Record<string, { type: string; name: string }> }).nodes)
    .filter((node) => node.type === 'artboard')
    .map((node) => node.name);

/** The model and the canvas both show exactly these artboards. */
async function expectArtboards(page: Page, names: string[]): Promise<void> {
  expect(artboards(await json(page))).toEqual(names);
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const hooks = (window as unknown as TestWindow).__bpTest!;
        await hooks.whenIdle();
        return hooks.overlayTitles().map((title) => title.text);
      }),
    )
    .toEqual(names);
}

const title = (page: Page) => page.getByTestId('doc-title');
const marker = (page: Page) => page.getByTestId('doc-edited-marker');
const unsaved = (page: Page) => page.getByTestId('unsaved-dialog');

async function expectClean(page: Page, name: string): Promise<void> {
  await expect(title(page)).toHaveText(name);
  await expect(title(page)).toHaveAttribute('data-edited', 'false');
  await expect(marker(page)).toHaveCount(0);
  await expect.poll(() => state(page)).toMatchObject({ name, edited: false, busy: null });
}

/** How a test saves and opens files. `trigger` is what the user does to start it. */
interface Files {
  readonly saveLabel: string;
  install(page: Page): Promise<void>;
  /** Returns the saved file, in the form `open` takes. */
  save(page: Page, info: TestInfo, trigger: () => Promise<void>): Promise<{ file: string; bytes: Buffer }>;
  /** Makes a file that `open` can pick. */
  create(page: Page, info: TestInfo, name: string, content: string): Promise<string>;
  open(page: Page, file: string, trigger: () => Promise<void>): Promise<void>;
}

/**
 * File System Access with the pickers replaced: they return handles of the origin private file system, which write for
 * real and survive a reload. Like the real ones, they need a user activation when they are called.
 */
const pickers: Files = {
  saveLabel: 'Save',
  async install(page) {
    await page.addInitScript(() => {
      const pick = async (name: string | undefined, create: boolean) => {
        if (!navigator.userActivation.isActive) {
          throw new DOMException('Must be handling a user gesture to show a file picker.', 'SecurityError');
        }
        if (name === undefined) {
          throw new DOMException('The user aborted a request.', 'AbortError');
        }
        return (await navigator.storage.getDirectory()).getFileHandle(name, { create });
      };
      Object.assign(window, {
        showSaveFilePicker: (options: { suggestedName: string }) => pick(options.suggestedName, true),
        showOpenFilePicker: async () => [await pick((window as unknown as TestWindow).__bpPick, false)],
      });
    });
  },
  async save(page, _info, trigger) {
    await trigger();
    await expect.poll(async () => (await state(page)).busy).toBeNull();
    const file = 'Untitled.bp';
    const bytes = await page.evaluate(async (name) => {
      const handle = await (await navigator.storage.getDirectory()).getFileHandle(name);
      return Array.from(new Uint8Array(await (await handle.getFile()).arrayBuffer()));
    }, file);
    return { file, bytes: Buffer.from(bytes) };
  },
  async create(page, _info, name, content) {
    await page.evaluate(
      async ([fileName, text]) => {
        const handle = await (await navigator.storage.getDirectory()).getFileHandle(fileName!, { create: true });
        const stream = await handle.createWritable();
        await stream.write(text!);
        await stream.close();
      },
      [name, content],
    );
    return name;
  },
  async open(page, file, trigger) {
    await page.evaluate((name) => {
      (window as unknown as TestWindow).__bpPick = name;
    }, file);
    await trigger();
  },
};

/** The file chooser that `trigger` opens. Fails with the app's own message if it shows an error instead. */
async function chooserAfter(page: Page, trigger: () => Promise<void>): Promise<FileChooser> {
  const shown = page.waitForEvent('filechooser');
  const refused = page
    .getByTestId('error-dialog-message')
    .textContent()
    .then((text) => Promise.reject(new Error(`no file chooser; the app says: ${text}`)));
  refused.catch(() => {}); // the page may close first
  shown.catch(() => {});
  await trigger();
  return Promise.race([shown, refused]);
}

/** The way of browsers without File System Access: real downloads and the real file input. */
const downloads: Files = {
  saveLabel: 'Download a copy',
  async install(page) {
    await page.addInitScript(() => {
      for (const name of ['showOpenFilePicker', 'showSaveFilePicker']) {
        Object.defineProperty(window, name, { value: undefined });
      }
    });
    // Playwright's WebKit doesn't report a chooser opened by showPicker(), only one opened by click() (ADR 0015). The
    // real showPicker() still runs first, so if it refuses (no user activation), the app sees that and the test fails.
    if (page.context().browser()?.browserType().name() === 'webkit') {
      await page.addInitScript(() => {
        const showPicker = HTMLInputElement.prototype.showPicker;
        HTMLInputElement.prototype.showPicker = function () {
          showPicker.call(this);
          this.click();
        };
      });
    }
  },
  async save(page, info, trigger) {
    const started = page.waitForEvent('download');
    await trigger();
    const download = await started;
    const file = info.outputPath(download.suggestedFilename());
    await download.saveAs(file);
    return { file, bytes: readFileSync(file) };
  },
  async create(_page, info, name, content) {
    const file = info.outputPath(name);
    await writeFile(file, content);
    return file;
  },
  async open(page, file, trigger) {
    await (await chooserAfter(page, trigger)).setFiles(file);
  },
};

for (const [mode, files] of [
  ['File System Access', pickers],
  ['downloads', downloads],
] as const) {
  test.describe(`files through ${mode}`, () => {
    // ADR 0015: Firefox and WebKit have no pickers, so the download tests cover the only path they have.
    test.skip(({ browserName }) => files === pickers && browserName !== 'chromium', 'Chromium only (ADR 0015)');

    test.beforeEach(async ({ page }) => {
      await files.install(page);
      await load(page);
    });

    test('save, reload and open again gives an identical model', async ({ page }, info) => {
      const saved = await edit(page);
      expect(await state(page)).toMatchObject({ name: 'Untitled', edited: true, hasHandle: false });

      const { file, bytes } = await files.save(page, info, () => page.keyboard.press('Control+S'));
      expect(bytes.subarray(0, 2).toString('latin1'), 'a .bp file is a zip').toBe('PK');
      await expectClean(page, 'Untitled.bp');
      await expect(page).toHaveTitle('Untitled.bp - Blank Page');

      await page.reload();
      await ready(page);
      await expectClean(page, 'Untitled');
      await expectArtboards(page, []);

      await files.open(page, file, () => page.keyboard.press('Control+O'));
      await expectClean(page, 'Untitled.bp');
      expect(await json(page)).toBe(saved);
      await expectArtboards(page, ['Checkout']);
    });

    test('closing an edited document: Cancel keeps the model', async ({ page }) => {
      const before = await edit(page);
      await run(page, 'file.close');
      await expect(unsaved(page)).toBeVisible();
      await expect(page.getByTestId('unsaved-save')).toHaveText(files.saveLabel);
      await page.getByTestId('unsaved-cancel').click();
      await expect(unsaved(page)).toHaveCount(0);
      await expect.poll(() => state(page)).toMatchObject({ name: 'Untitled', edited: true, busy: null });
      expect(await json(page)).toBe(before);
    });

    test('closing an edited document: Don’t save leaves a blank one', async ({ page }) => {
      await edit(page);
      await run(page, 'file.close');
      await page.getByTestId('unsaved-discard').click();
      await expectClean(page, 'Untitled');
      await expect(page).toHaveTitle('Blank Page');
      await expectArtboards(page, []);
    });

    test('closing an edited document: Save writes it first', async ({ page }, info) => {
      const before = await edit(page);
      await run(page, 'file.close');
      const { file } = await files.save(page, info, () => page.getByTestId('unsaved-save').click());
      await expectClean(page, 'Untitled');
      expect((await state(page)).hasHandle).toBe(false);
      await expectArtboards(page, []);

      await files.open(page, file, () => page.keyboard.press('Control+O'));
      await expectClean(page, 'Untitled.bp');
      expect(await json(page)).toBe(before);
    });

    test('opening over an edited document picks the file first, then asks', async ({ page }, info) => {
      const saved = await edit(page, 'First');
      const { file } = await files.save(page, info, () => page.keyboard.press('Control+S'));
      await expectClean(page, 'Untitled.bp');
      const changed = await edit(page, 'Second');

      await files.open(page, file, () => page.keyboard.press('Control+O'));
      await expect(unsaved(page)).toContainText('Blank Page will then open the file you chose.');
      await page.keyboard.press('Escape');
      await expect(unsaved(page)).toHaveCount(0);
      await expect.poll(() => state(page)).toMatchObject({ edited: true, busy: null });
      expect(await json(page)).toBe(changed);

      await files.open(page, file, () => page.keyboard.press('Control+O'));
      await page.getByTestId('unsaved-discard').click();
      await expectClean(page, 'Untitled.bp');
      expect(await json(page)).toBe(saved);
    });

    test('opening a file that isn’t .bp shows the error and keeps the document', async ({ page }, info) => {
      const before = await edit(page);
      const file = await files.create(page, info, 'notes.bp', 'just some text');
      await page.getByTestId('preview-button').focus();
      await files.open(page, file, () => page.keyboard.press('Control+O'));
      await page.getByTestId('unsaved-discard').click();

      const dialog = page.getByRole('alertdialog', { name: 'Can’t open the file' });
      await expect(dialog).toBeVisible();
      await expect(page.getByTestId('error-dialog-message')).toHaveText('This isn’t a Blank Page file.');
      await expect(page.getByTestId('error-dialog-state')).toHaveText('Your current document wasn’t changed.');
      await expect(page.getByTestId('error-dialog-ok')).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(page.getByTestId('preview-button')).toBeFocused();

      // Answering "Don't save" didn't throw anything away, because nothing was opened.
      await expect.poll(() => state(page)).toMatchObject({ name: 'Untitled', edited: true, busy: null });
      expect(await json(page)).toBe(before);
    });

    test('revert asks with Cancel focused, then restores the saved document', async ({ page }, info) => {
      const saved = await edit(page, 'First');
      await files.save(page, info, () => page.keyboard.press('Control+S'));
      await expectClean(page, 'Untitled.bp');
      const changed = await edit(page, 'Second');
      expect(await state(page)).toMatchObject({ edited: true, canRevert: true });

      const dialog = page.getByRole('alertdialog', { name: 'Revert to the last saved version?' });
      await run(page, 'file.revert');
      await expect(dialog).toContainText('“Untitled.bp”');
      await expect(page.getByTestId('revert-cancel')).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      expect(await json(page)).toBe(changed);

      await run(page, 'file.revert');
      await page.getByTestId('revert-confirm').click();
      await expectClean(page, 'Untitled.bp');
      expect(await json(page)).toBe(saved);
      expect((await state(page)).canRevert).toBe(false);
    });
  });
}

test.describe('document dialogs by keyboard', () => {
  test.beforeEach(async ({ page }) => {
    await downloads.install(page);
  });

  test('Save has the focus, Esc cancels and the focus goes back', async ({ page }) => {
    await load(page);
    const before = await edit(page);
    const button = page.getByTestId('preview-button');
    await button.focus();
    await run(page, 'file.close');

    await expect(page.getByRole('alertdialog', { name: 'Save your changes?' })).toBeVisible();
    await expect(page.getByTestId('unsaved-save')).toBeFocused();
    // Dimming the page depends on tokens reaching ::backdrop (UI spec §1).
    const backdrop = await unsaved(page).evaluate((el) => getComputedStyle(el, '::backdrop').backgroundColor);
    expect(backdrop).toBe('rgba(0, 0, 0, 0.45)');

    await page.keyboard.press('Escape');
    await expect(unsaved(page)).toHaveCount(0);
    await expect(button).toBeFocused();
    await expect.poll(() => state(page)).toMatchObject({ edited: true, busy: null });
    expect(await json(page)).toBe(before);

    // It can be asked again, and Esc works from any button.
    await run(page, 'file.new');
    await expect(unsaved(page)).toContainText('Blank Page will then create a new document.');
    await page.getByTestId('unsaved-discard').focus();
    await page.keyboard.press('Escape');
    await expect(unsaved(page)).toHaveCount(0);
    await expect(button).toBeFocused();
    expect(await json(page)).toBe(before);
  });

  for (const [os, order] of [
    ['windows', ['unsaved-save', 'unsaved-discard', 'unsaved-cancel']],
    ['mac', ['unsaved-discard', 'unsaved-cancel', 'unsaved-save']],
  ] as const) {
    test(`Tab follows the visual order on ${os}`, async ({ page }) => {
      await load(page, os);
      await edit(page);
      await run(page, 'file.close');
      await expect(page.getByTestId('unsaved-save')).toBeFocused();

      const lefts = await Promise.all(order.map(async (id) => (await page.getByTestId(id).boundingBox())!.x));
      expect(lefts).toEqual([...lefts].sort((a, b) => a - b));

      await page.getByTestId(order[0]).focus();
      for (const id of order.slice(1)) {
        await page.keyboard.press('Tab');
        await expect(page.getByTestId(id)).toBeFocused();
      }
      await page.keyboard.press('Shift+Tab');
      await expect(page.getByTestId(order[1])).toBeFocused();
    });
  }

  test('Enter takes the focused button', async ({ page }, info) => {
    await load(page);
    await edit(page);
    await run(page, 'file.close');
    await expect(page.getByTestId('unsaved-save')).toBeFocused();
    const { bytes } = await downloads.save(page, info, () => page.keyboard.press('Enter'));
    expect(bytes.length).toBeGreaterThan(0);
    await expectClean(page, 'Untitled');
    await expectArtboards(page, []);
  });

  test('file shortcuts do nothing while a dialog is open', async ({ page }) => {
    await load(page);
    const before = await edit(page);
    let started = 0;
    page.on('filechooser', () => started++);
    page.on('download', () => started++);

    await run(page, 'file.close');
    await expect(unsaved(page)).toBeVisible();
    await page.keyboard.press('Control+S');
    await page.keyboard.press('Control+Shift+S');
    await page.keyboard.press('Control+O');
    await expect(unsaved(page)).toBeVisible();
    expect((await state(page)).busy).toBe('close');

    await page.keyboard.press('Escape');
    // A save would have cleared the marker.
    await expect.poll(() => state(page)).toMatchObject({ name: 'Untitled', edited: true, busy: null });
    expect(await json(page)).toBe(before);
    expect(started).toBe(0);
  });
});

test.describe('document name and edited marker', () => {
  test.beforeEach(async ({ page }) => {
    await downloads.install(page);
  });

  test('an asterisk on Windows, gone after a save and back after the next edit', async ({ page }, info) => {
    await load(page);
    await expectClean(page, 'Untitled');
    await expect(page).toHaveTitle('Blank Page');

    await edit(page, 'First');
    await expect(title(page)).toHaveAttribute('data-edited', 'true');
    await expect(marker(page)).toHaveText('*');
    await expect(title(page)).toHaveText('Untitled*, edited');
    await expect(page).toHaveTitle('* Untitled - Blank Page');

    await downloads.save(page, info, () => page.keyboard.press('Control+S'));
    await expectClean(page, 'Untitled.bp');
    await edit(page, 'Second');
    await expect(marker(page)).toBeVisible();
    await expect(page).toHaveTitle('* Untitled.bp - Blank Page');
  });

  test('a dot on macOS, where Cmd is the modifier', async ({ page }, info) => {
    await load(page, 'mac');
    await edit(page);
    await expect(marker(page)).toHaveText('');
    expect(await marker(page).boundingBox()).toMatchObject({ width: 6, height: 6 });
    await expect(page).toHaveTitle('• Untitled - Blank Page');

    await downloads.save(page, info, () => page.keyboard.press('Meta+S'));
    await expectClean(page, 'Untitled.bp');
  });

  test('a long name keeps its extension and marker, and the app bar fits a 960px window', async ({ page }, info) => {
    await page.setViewportSize({ width: 960, height: 600 });
    await load(page);
    await edit(page);
    const { file } = await downloads.save(page, info, () => page.keyboard.press('Control+S'));
    const name = `${'Landing page '.repeat(8).slice(0, 97)}.bp`;
    const bytes = readFileSync(file);
    const chooser = await chooserAfter(page, () => page.keyboard.press('Control+O'));
    await chooser.setFiles({ name, mimeType: 'application/octet-stream', buffer: bytes });
    await expectClean(page, name);
    await edit(page, 'Second');

    const bar = (await page.getByTestId('app-bar').boundingBox())!;
    expect(bar.width).toBe(960);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(960);
    const tabs = (await page.getByTestId('mode-tab-share').boundingBox())!;
    const doc = (await title(page).boundingBox())!;
    const zoom = (await page.getByTestId('zoom-readout').boundingBox())!;
    expect(doc.width).toBeLessThanOrEqual(384);
    expect(doc.x).toBeGreaterThanOrEqual(tabs.x + tabs.width);
    expect(doc.x + doc.width).toBeLessThanOrEqual(zoom.x);
    // Extension and marker are inside the title, not cut off.
    for (const part of [title(page).locator('.bp-doc-ext'), marker(page)]) {
      const box = (await part.boundingBox())!;
      expect(box.width).toBeGreaterThan(0);
      expect(box.x + box.width).toBeLessThanOrEqual(doc.x + doc.width + 0.5);
    }
  });
});

test.describe('leaving the page', () => {
  test.beforeEach(async ({ page }) => {
    await downloads.install(page);
    await load(page);
    // Browsers only ask on pages the user has interacted with.
    await page.getByTestId('canvas').click();
  });

  test('asks when the document is edited', async ({ page }) => {
    const before = await edit(page);
    await expect(marker(page)).toBeVisible();
    const asked = page.waitForEvent('dialog');
    await page.close({ runBeforeUnload: true });
    const dialog = await asked;
    expect(dialog.type()).toBe('beforeunload');
    await dialog.dismiss();
    expect(await json(page)).toBe(before);
  });

  test('doesn’t ask when the document is clean', async ({ page }) => {
    const dialogs: Dialog[] = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog);
      void dialog.accept();
    });
    const closed = page.waitForEvent('close');
    await page.close({ runBeforeUnload: true });
    await closed;
    expect(dialogs).toHaveLength(0);
  });

  test('a download while edited doesn’t ask', async ({ page }, info) => {
    const dialogs: string[] = [];
    page.on('dialog', (dialog) => {
      dialogs.push(dialog.type());
      void dialog.dismiss();
    });
    await edit(page, 'First');
    await downloads.save(page, info, () => page.keyboard.press('Control+S'));
    await expectClean(page, 'Untitled.bp');
    expect(dialogs).toEqual([]);

    // The listener does hear the question when there is one.
    await edit(page, 'Second');
    await expect(marker(page)).toBeVisible();
    await page.close({ runBeforeUnload: true });
    await expect.poll(() => dialogs).toEqual(['beforeunload']);
  });
});

test.describe('download message', () => {
  test('shows after a download, and goes by itself or on a click', async ({ page }, info) => {
    await downloads.install(page);
    await page.clock.install();
    await load(page);
    const toast = page.getByTestId('toast');
    await expect(toast).toHaveText('');

    await edit(page, 'First');
    await downloads.save(page, info, () => page.keyboard.press('Control+S'));
    await expect(toast).toHaveText(
      'Downloaded a copy of “Untitled.bp”. Your browser saves files as downloads. Look in your Downloads folder.',
    );
    await page.clock.fastForward(8000);
    await expect(toast).toHaveText('');

    await edit(page, 'Second');
    await downloads.save(page, info, () => page.keyboard.press('Control+S'));
    await expect(toast).toHaveText('Downloaded a copy of “Untitled.bp”.');
    await toast.getByText('Downloaded').click();
    await expect(toast).toHaveText('');
  });

  test('doesn’t show when the file itself was written', async ({ page, browserName }, info) => {
    test.skip(browserName !== 'chromium', 'Chromium only (ADR 0015)');
    await pickers.install(page);
    await load(page);
    await edit(page);
    await pickers.save(page, info, () => page.keyboard.press('Control+S'));
    await expectClean(page, 'Untitled.bp');
    await expect(page.getByTestId('toast')).toHaveText('');
  });
});
