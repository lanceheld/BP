import { expect, type FileChooser, type Page, type TestInfo } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';

// How E2E specs save and open files in the web build: the File System Access pickers replaced by ones over the origin
// private file system (Chromium), or the real downloads and file input of the other browsers (ADR 0015). Shared by
// document.spec.ts and recent.spec.ts (docs/ui/open-recent.md section 9).

type TestWindow = { __bpTest?: { document: { state(): { busy: string | null } } }; __bpPick?: string };

/** Waits until no file command runs. */
const idle = (page: Page) =>
  expect.poll(() => page.evaluate(() => (window as unknown as TestWindow).__bpTest!.document.state().busy)).toBeNull();

/** How a test saves and opens files. `trigger` is what the user does to start it. */
export interface Files {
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
export const pickers: Files = {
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
    await idle(page);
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
export async function chooserAfter(page: Page, trigger: () => Promise<void>): Promise<FileChooser> {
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
export const downloads: Files = {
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
