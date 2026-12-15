// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_FILE_BYTES, PlatformFsError, type FileHandle, type SaveFileOptions } from '../fs';
import { REVOKE_DELAY_MS } from './fallback';
import { createWebFs, type WebFsEnv } from './fs';
import { createWebPlatform } from './index';

const BP = [{ description: 'Blank Page document', extensions: ['bp'] }];
const SAVE: SaveFileOptions = { suggestedName: 'Untitled.bp', accept: BP };

/** The links clicked, as they were at the click. */
let downloads: { name: string; href: string; attached: boolean }[];
let blobs: Blob[];
const showPicker = vi.fn<(this: HTMLInputElement) => void>();
const revokeObjectURL = vi.fn<(url: string) => void>();
const prototype = HTMLInputElement.prototype as { showPicker?: unknown };
const originalShowPicker = prototype.showPicker;

beforeEach(() => {
  vi.useFakeTimers();
  downloads = [];
  blobs = [];
  showPicker.mockReset();
  revokeObjectURL.mockReset();
  prototype.showPicker = showPicker; // jsdom has none
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloads.push({ name: this.download, href: this.href, attached: this.isConnected });
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  prototype.showPicker = originalShowPicker;
  // Checked after every test: no input or link is ever left behind.
  if (document.body.childElementCount > 0) {
    throw new Error(`left in the page: ${document.body.innerHTML}`);
  }
});

function env(extra: Partial<WebFsEnv> = {}): WebFsEnv {
  return {
    document,
    URL: {
      createObjectURL: (blob: Blob) => `blob:test/${blobs.push(blob)}`,
      revokeObjectURL,
    },
    setTimeout: (handler, timeout) => setTimeout(handler, timeout),
    ...extra,
  };
}

const input = () => document.querySelector('input') as HTMLInputElement;

/** What the user does in the chooser: picks `file`, or nothing. */
function choose(file: File | null): void {
  Object.defineProperty(input(), 'files', { value: file ? [file] : [] });
  input().dispatchEvent(new Event('change'));
}

async function openedFile(fs = createWebFs(env()), file = new File([new Uint8Array([1, 2, 3])], 'Landing.bp')) {
  const opening = fs.openFile({ accept: BP });
  choose(file);
  return { fs, handle: (await opening) as FileHandle };
}

async function code(promise: Promise<unknown>): Promise<string> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PlatformFsError);
  return (error as PlatformFsError).code;
}

describe('savesByDownload', () => {
  it('is true without both pickers, and for the handles made there', async () => {
    const { fs, handle } = await openedFile();

    expect(fs.savesByDownload(null)).toBe(true);
    expect(createWebFs(env({ showOpenFilePicker: async () => [] })).savesByDownload(null)).toBe(true);
    expect(fs.savesByDownload(handle)).toBe(true);
    const copy = await fs.saveFile(null, new Uint8Array([1]), SAVE);
    expect(fs.savesByDownload(copy)).toBe(true);
    await fs.saveFile(handle, new Uint8Array([1]), SAVE);
    expect(fs.savesByDownload(handle)).toBe(true);
  });

  it('is false for a handle of another adapter, without throwing', () => {
    expect(createWebFs(env()).savesByDownload({ name: 'Landing.bp' })).toBe(false);
  });
});

describe('detection', () => {
  const pickers = () => ({
    showOpenFilePicker: vi.fn<NonNullable<WebFsEnv['showOpenFilePicker']>>().mockResolvedValue([]),
    showSaveFilePicker: vi
      .fn<NonNullable<WebFsEnv['showSaveFilePicker']>>()
      .mockRejectedValue(new DOMException('', 'AbortError')),
  });

  it('uses the pickers when both exist', async () => {
    const both = pickers();
    const fs = createWebFs(env(both));

    await fs.openFile({ accept: BP });
    await fs.saveFile(null, new Uint8Array(), SAVE);

    expect(both.showOpenFilePicker).toHaveBeenCalledOnce();
    expect(both.showSaveFilePicker).toHaveBeenCalledOnce();
    expect(showPicker).not.toHaveBeenCalled();
    expect(downloads).toEqual([]);
  });

  it.each(['showOpenFilePicker', 'showSaveFilePicker', 'none'] as const)(
    'falls back when only one picker exists (%s)',
    async (only) => {
      const both = pickers();
      const fs = createWebFs(env(only === 'none' ? {} : { [only]: both[only] }));

      await openedFile(fs);
      await fs.saveFile(null, new Uint8Array(), SAVE);

      expect(showPicker).toHaveBeenCalledOnce();
      expect(downloads).toHaveLength(1);
      expect(both.showOpenFilePicker).not.toHaveBeenCalled();
      expect(both.showSaveFilePicker).not.toHaveBeenCalled();
    },
  );

  it('detects per call', async () => {
    const changing = env();
    const fs = createWebFs(changing);
    await openedFile(fs);
    const both = pickers();
    Object.assign(changing, both);

    await fs.openFile({ accept: BP });

    expect(both.showOpenFilePicker).toHaveBeenCalledOnce();
  });

  it('createWebPlatform is the web kind and uses window by default', async () => {
    const platform = createWebPlatform();

    expect(platform.kind).toBe('web');
    const { handle } = await openedFile(platform.fs);
    expect(handle.name).toBe('Landing.bp');
  });
});

describe('fallback: open', () => {
  it('shows a file chooser for .bp files and returns the file', async () => {
    const fs = createWebFs(env());

    const opening = fs.openFile({ accept: BP });

    expect(showPicker).toHaveBeenCalledOnce(); // synchronously: it needs the user activation
    expect(showPicker.mock.contexts[0]).toBe(input());
    expect(input()).toMatchObject({ type: 'file', accept: '.bp', hidden: true, multiple: false });
    choose(new File([new Uint8Array([1, 2, 3])], 'Landing.bp'));
    const handle = (await opening) as FileHandle;
    expect(handle).toEqual({ name: 'Landing.bp' });
    expect(Object.isFrozen(handle)).toBe(true);
    expect([...(await fs.readFile(handle))]).toEqual([1, 2, 3]);
  });

  it('cancel gives null and removes the input; the next open uses a new one', async () => {
    const fs = createWebFs(env());
    const opening = fs.openFile({ accept: BP });
    const first = input();
    first.dispatchEvent(new Event('cancel'));

    await expect(opening).resolves.toBeNull();
    expect(first.isConnected).toBe(false);

    const again = fs.openFile({ accept: BP });
    expect(input()).not.toBe(first);
    choose(null);
    await expect(again).resolves.toBeNull();
  });

  it('rejects instead of hanging when the chooser cannot be shown', async () => {
    showPicker.mockImplementation(() => {
      throw new DOMException('no activation', 'NotAllowedError');
    });

    expect(await code(createWebFs(env()).openFile({ accept: BP }))).toBe('permission_denied');
  });

  it('refuses a file over the limit without reading it, and maps a file that changed on disk', async () => {
    const large = new File([], 'Large.bp');
    Object.defineProperty(large, 'size', { value: MAX_FILE_BYTES + 1 });
    const read = vi.fn<() => Promise<ArrayBuffer>>();
    large.arrayBuffer = read;
    const first = await openedFile(undefined, large);
    expect(await code(first.fs.readFile(first.handle))).toBe('too_large');
    expect(read).not.toHaveBeenCalled();

    const changed = new File([], 'Changed.bp');
    changed.arrayBuffer = () => Promise.reject(new DOMException('changed', 'NotReadableError'));
    const second = await openedFile(undefined, changed);
    expect(await code(second.fs.readFile(second.handle))).toBe('io');
  });
});

describe('fallback: save', () => {
  it('downloads the bytes under the sanitized name and returns a handle to them', async () => {
    const fs = createWebFs(env());

    const handle = (await fs.saveFile(null, async () => new Uint8Array([7, 8]), {
      suggestedName: 'a/b',
      accept: BP,
    })) as FileHandle;

    expect(handle).toEqual({ name: 'ab.bp' });
    expect(downloads).toEqual([{ name: 'ab.bp', href: 'blob:test/1', attached: true }]);
    expect(blobs[0]?.type).toBe('application/octet-stream');
    expect([...new Uint8Array(await (blobs[0] as Blob).arrayBuffer())]).toEqual([7, 8]);
    expect([...(await fs.readFile(handle))]).toEqual([7, 8]);
  });

  it('revokes the object URL a minute later', async () => {
    await createWebFs(env()).saveFile(null, new Uint8Array([1]), SAVE);

    vi.advanceTimersByTime(REVOKE_DELAY_MS - 1);
    expect(revokeObjectURL).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith('blob:test/1');
  });

  it('saving an opened file downloads a copy with its name, keeps the handle and reads back the new bytes', async () => {
    const { fs, handle } = await openedFile();

    await expect(fs.saveFile(handle, new Uint8Array([7]), SAVE)).resolves.toBe(handle);
    expect([...(await fs.readFile(handle))]).toEqual([7]);
    await expect(fs.saveFile(handle, new Uint8Array([8]), SAVE)).resolves.toBe(handle);
    expect([...(await fs.readFile(handle))]).toEqual([8]);
    expect(downloads.map((d) => d.name)).toEqual(['Landing.bp', 'Landing.bp']);
  });

  it('cleans the name of an opened file for the download, and keeps it on the handle', async () => {
    const name = `a${String.fromCodePoint(0x202e)}b.bp`;
    const { fs, handle } = await openedFile(undefined, new File([], name));

    await fs.saveFile(handle, new Uint8Array([1]), SAVE);

    expect(downloads.map((d) => d.name)).toEqual(['ab.bp']);
    expect(handle.name).toBe(name);
  });

  it('a rejection of data passes through, and nothing is downloaded', async () => {
    const { fs, handle } = await openedFile();
    const failure = new Error('serialize failed');
    const data = () => Promise.reject(failure);

    await expect(fs.saveFile(null, data, SAVE)).rejects.toBe(failure);
    await expect(fs.saveFile(handle, data, SAVE)).rejects.toBe(failure);
    expect(downloads).toEqual([]);
    expect([...(await fs.readFile(handle))]).toEqual([1, 2, 3]);
  });

  it('refuses data over the limit before downloading', async () => {
    const data = async () => ({ byteLength: MAX_FILE_BYTES + 1 }) as Uint8Array;

    expect(await code(createWebFs(env()).saveFile(null, data, SAVE))).toBe('too_large');
    expect(downloads).toEqual([]);
  });

  it('maps a download that cannot start', async () => {
    const broken = env({
      URL: {
        createObjectURL: () => {
          throw new TypeError('no');
        },
        revokeObjectURL,
      },
    });

    expect(await code(createWebFs(broken).saveFile(null, new Uint8Array(), SAVE))).toBe('io');
  });
});
