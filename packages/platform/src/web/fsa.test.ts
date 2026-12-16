import { describe, expect, it, vi } from 'vitest';
import { MAX_FILE_BYTES, PlatformFsError, type FileHandle, type PlatformFs, type SaveFileOptions } from '../fs';
import { createWebFs, type WebFsEnv } from './fs';
import type { FsaFileHandle, FsaPickers } from './fsa';

const BP = [{ description: 'Blank Page document', extensions: ['bp'] }];
const SAVE: SaveFileOptions = { suggestedName: 'Untitled.bp', accept: BP };
const TYPES = [{ description: 'Blank Page document', accept: { 'application/octet-stream': ['.bp'] } }];
const ORIGINAL = [1, 2, 3];
const TOO_LARGE = { byteLength: MAX_FILE_BYTES + 1 } as Uint8Array;

const dom = (name: string) => new DOMException('details', name);

type Step = 'getFile' | 'queryPermission' | 'requestPermission' | 'createWritable' | 'write' | 'close' | 'abort';

/** A file on a fake disk. Like the browser, it changes only when a stream closes. */
function fakeFile(name = 'Landing.bp') {
  const initial = Uint8Array.from(ORIGINAL);
  const file = {
    contents: initial,
    events: [] as string[],
    failures: {} as Partial<Record<Step, unknown>>,
    /** Answers of queryPermission and requestPermission. */
    permission: 'granted' as PermissionState,
    answer: 'granted' as PermissionState,
    size: undefined as number | undefined,
    arrayBuffer: vi.fn<() => Promise<ArrayBuffer>>(),
    handle: undefined as unknown as FsaFileHandle,
  };
  file.arrayBuffer.mockImplementation(async () => file.contents.slice().buffer);
  const step = (event: Step) => {
    file.events.push(event);
    if (event in file.failures) {
      throw file.failures[event];
    }
  };
  const handle = {
    name,
    async getFile() {
      step('getFile');
      return { size: file.size ?? file.contents.length, arrayBuffer: file.arrayBuffer };
    },
    async queryPermission(descriptor: { mode: string }) {
      expect(descriptor).toEqual({ mode: 'readwrite' });
      step('queryPermission');
      return file.permission;
    },
    async requestPermission(descriptor: { mode: string }) {
      expect(descriptor).toEqual({ mode: 'readwrite' });
      step('requestPermission');
      return file.answer;
    },
    async createWritable() {
      step('createWritable');
      let pending = new Uint8Array();
      return {
        async write(bytes: Uint8Array) {
          step('write');
          pending = Uint8Array.from(bytes);
        },
        async close() {
          step('close');
          file.contents = pending;
        },
        async abort() {
          step('abort');
        },
      };
    },
  };
  file.handle = handle as unknown as FsaFileHandle;
  return file;
}

function setup(file = fakeFile()) {
  const showOpenFilePicker = vi.fn<FsaPickers['showOpenFilePicker']>(async () => {
    file.events.push('openPicker');
    return [file.handle];
  });
  const showSaveFilePicker = vi.fn<FsaPickers['showSaveFilePicker']>(async () => {
    file.events.push('savePicker');
    return file.handle;
  });
  const fs = createWebFs({ showOpenFilePicker, showSaveFilePicker } as unknown as WebFsEnv);
  const data = vi.fn<() => Promise<Uint8Array>>(async () => {
    file.events.push('data');
    return new Uint8Array([7, 8]);
  });
  return { fs, file, data, showOpenFilePicker, showSaveFilePicker };
}

async function opened(fs: PlatformFs): Promise<FileHandle> {
  const handle = await fs.openFile({ accept: BP });
  expect(handle).not.toBeNull();
  return handle as FileHandle;
}

async function rejection(promise: Promise<unknown>): Promise<PlatformFsError> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PlatformFsError);
  return error as PlatformFsError;
}

describe('File System Access: open and read', () => {
  it('opens one file and reads it', async () => {
    const { fs, showOpenFilePicker } = setup();

    const handle = await opened(fs);

    expect(handle).toEqual({ name: 'Landing.bp' });
    expect(Object.isFrozen(handle)).toBe(true);
    expect(showOpenFilePicker).toHaveBeenCalledExactlyOnceWith({ id: 'bp-document', types: TYPES, multiple: false });
    const bytes = await fs.readFile(handle);
    expect(bytes).toBeInstanceOf(Uint8Array);
    expect([...bytes]).toEqual(ORIGINAL);
  });

  it('saves in place, also to the handles it made', async () => {
    const { fs } = setup();

    expect(fs.savesByDownload(null)).toBe(false);
    expect(fs.savesByDownload(await fs.openFile({ accept: BP }))).toBe(false);
  });

  it('a cancelled picker gives null', async () => {
    const { fs, showOpenFilePicker } = setup();
    showOpenFilePicker.mockRejectedValue(dom('AbortError'));

    await expect(fs.openFile({ accept: BP })).resolves.toBeNull();
  });

  it('a picker that refuses is an error, not a reason to fall back', async () => {
    const { fs, showOpenFilePicker } = setup();
    showOpenFilePicker.mockRejectedValue(dom('SecurityError'));

    expect(await rejection(fs.openFile({ accept: BP }))).toMatchObject({
      code: 'permission_denied',
      detail: 'SecurityError: details',
    });
  });

  it('maps read failures, including AbortError, which is no cancel here', async () => {
    const { fs, file } = setup();
    const handle = await opened(fs);

    file.failures.getFile = dom('NotFoundError');
    expect((await rejection(fs.readFile(handle))).code).toBe('not_found');
    file.failures = {};
    file.arrayBuffer.mockRejectedValueOnce(dom('AbortError'));
    expect((await rejection(fs.readFile(handle))).code).toBe('io');
  });

  it('refuses a file over the limit from its size alone', async () => {
    const { fs, file } = setup();
    const handle = await opened(fs);

    file.size = MAX_FILE_BYTES + 1;
    expect((await rejection(fs.readFile(handle))).code).toBe('too_large');
    expect(file.arrayBuffer).not.toHaveBeenCalled();
    file.size = MAX_FILE_BYTES;
    await expect(fs.readFile(handle)).resolves.toBeInstanceOf(Uint8Array);
  });
});

describe('File System Access: save', () => {
  it('Save As: picker, then data, then the write', async () => {
    const { fs, file, data, showSaveFilePicker } = setup();

    const handle = await fs.saveFile(null, data, { suggestedName: 'a/b', accept: BP });

    expect(handle).toEqual({ name: 'Landing.bp' }); // the name picked, not the one suggested
    expect(showSaveFilePicker).toHaveBeenCalledExactlyOnceWith({
      id: 'bp-document',
      types: TYPES,
      suggestedName: 'ab.bp',
    });
    expect(file.events).toEqual(['savePicker', 'data', 'createWritable', 'write', 'close']);
    expect([...file.contents]).toEqual([7, 8]);
    expect([...(await fs.readFile(handle as FileHandle))]).toEqual([7, 8]);
  });

  it('shows the picker synchronously, while the user activation is valid', () => {
    const { fs, data, showSaveFilePicker, showOpenFilePicker } = setup();

    void fs.saveFile(null, data, SAVE);
    expect(showSaveFilePicker).toHaveBeenCalledOnce();
    void fs.openFile({ accept: BP });
    expect(showOpenFilePicker).toHaveBeenCalledOnce();
  });

  it('a cancelled Save As gives null and never calls data', async () => {
    const { fs, data, showSaveFilePicker } = setup();
    showSaveFilePicker.mockRejectedValue(dom('AbortError'));

    await expect(fs.saveFile(null, data, SAVE)).resolves.toBeNull();
    expect(data).not.toHaveBeenCalled();
  });

  it('Save with permission writes to the same handle without asking', async () => {
    const { fs, file, data, showSaveFilePicker } = setup();
    const handle = await opened(fs);
    file.events.length = 0;

    await expect(fs.saveFile(handle, data, SAVE)).resolves.toBe(handle);

    expect(file.events).toEqual(['queryPermission', 'data', 'createWritable', 'write', 'close']);
    expect([...file.contents]).toEqual([7, 8]);
    expect(showSaveFilePicker).not.toHaveBeenCalled();
  });

  it('Save asks for permission before producing the data', async () => {
    const { fs, file, data } = setup();
    const handle = await opened(fs);
    file.events.length = 0;
    file.permission = 'prompt';

    await fs.saveFile(handle, data, SAVE);

    expect(file.events).toEqual(['queryPermission', 'requestPermission', 'data', 'createWritable', 'write', 'close']);
  });

  it.each(['denied', 'prompt'] as const)('permission %s is permission_denied, not cancel', async (answer) => {
    const { fs, file, data } = setup();
    const handle = await opened(fs);
    file.permission = 'prompt';
    file.answer = answer;

    expect((await rejection(fs.saveFile(handle, data, SAVE))).code).toBe('permission_denied');
    expect(data).not.toHaveBeenCalled();
    expect([...file.contents]).toEqual(ORIGINAL);
  });

  it('a permission prompt without activation is permission_denied', async () => {
    const { fs, file, data } = setup();
    const handle = await opened(fs);
    file.permission = 'prompt';
    file.failures.requestPermission = dom('SecurityError');

    expect((await rejection(fs.saveFile(handle, data, SAVE))).code).toBe('permission_denied');
    expect(data).not.toHaveBeenCalled();
  });

  it.each([
    ['createWritable', 'NoModificationAllowedError', 'in_use', false],
    ['write', 'QuotaExceededError', 'no_space', true],
    ['close', 'AbortError', 'io', true],
  ] as const)('%s failing with %s is %s and keeps the original', async (step, name, code, aborted) => {
    const { fs, file, data } = setup();
    const handle = await opened(fs);
    file.failures[step] = dom(name);

    const error = await rejection(fs.saveFile(handle, data, SAVE));

    expect(error).toMatchObject({ code, detail: `${name}: details` });
    expect(file.events.includes('abort')).toBe(aborted);
    expect([...file.contents]).toEqual(ORIGINAL);
  });

  it('a failing abort() does not hide the first error', async () => {
    const { fs, file, data } = setup();
    const handle = await opened(fs);
    file.failures.write = dom('QuotaExceededError');
    file.failures.abort = new TypeError('already errored');

    expect((await rejection(fs.saveFile(handle, data, SAVE))).code).toBe('no_space');
    expect(file.events).toContain('abort');
  });

  it('a rejection of data passes through and opens no stream', async () => {
    const { fs, file } = setup();
    const handle = await opened(fs);
    const failure = new DOMException('from the caller', 'AbortError');
    const data = () => Promise.reject(failure);

    await expect(fs.saveFile(handle, data, SAVE)).rejects.toBe(failure);
    await expect(fs.saveFile(null, data, SAVE)).rejects.toBe(failure);
    expect(file.events).not.toContain('createWritable');
  });

  it('refuses data over the limit before opening a stream', async () => {
    const { fs, file } = setup();
    const handle = await opened(fs);

    expect((await rejection(fs.saveFile(handle, async () => TOO_LARGE, SAVE))).code).toBe('too_large');
    expect((await rejection(fs.saveFile(null, TOO_LARGE, SAVE))).code).toBe('too_large');
    expect(file.events).not.toContain('createWritable');
  });
});

describe('handles', () => {
  it('a foreign handle is not_granted, and data is not called', async () => {
    const { fs, data } = setup();
    const foreign: FileHandle = Object.freeze({ name: 'Landing.bp' });

    expect((await rejection(fs.readFile(foreign))).code).toBe('not_granted');
    expect((await rejection(fs.saveFile(foreign, data, SAVE))).code).toBe('not_granted');
    expect(data).not.toHaveBeenCalled();
  });

  it('survive a recreated adapter', async () => {
    const handle = await opened(setup().fs);

    expect([...(await setup().fs.readFile(handle))]).toEqual(ORIGINAL);
  });
});
