import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileHandle } from '../fs';
import { RECENT_LIMIT } from '../recent';
import { createWebFs, toFsaFileHandle, type WebFsEnv } from './fs';
import type { FsaFileHandle } from './fsa';
import { createWebPlatform } from './index';
import { createWebRecent, type WebRecentEnv } from './recent';

const FILE = Symbol('file');

/** A file on a fake disk, and what its handles answer. */
interface FakeFile {
  name: string;
  contents: Uint8Array;
  gone: boolean;
  /** Answers of queryPermission and requestPermission (`throw`: requestPermission throws `SecurityError`). */
  permission: PermissionState;
  answer: PermissionState | 'throw';
  events: string[];
}

function fakeFile(name: string): FakeFile {
  return {
    name,
    contents: new Uint8Array([1, 2, 3]),
    gone: false,
    permission: 'granted',
    answer: 'granted',
    events: [],
  };
}

/** A handle to `file`. Each copy is another object, as a handle read back from IndexedDB is. */
function handleTo(file: FakeFile): FsaFileHandle {
  return {
    [FILE]: file,
    kind: 'file',
    get name() {
      return file.name;
    },
    async getFile() {
      file.events.push('getFile');
      if (file.gone) {
        throw new DOMException('gone', 'NotFoundError');
      }
      return new Blob([file.contents as Uint8Array<ArrayBuffer>]) as File;
    },
    async queryPermission(descriptor: { mode: string }) {
      file.events.push(`query:${descriptor.mode}`);
      return file.permission;
    },
    async requestPermission(descriptor: { mode: string }) {
      file.events.push(`request:${descriptor.mode}`);
      if (file.answer === 'throw') {
        throw new DOMException('no activation', 'SecurityError');
      }
      return file.answer;
    },
    async isSameEntry(other: FsaFileHandle) {
      return (other as unknown as Record<symbol, unknown>)[FILE] === file;
    },
    async createWritable() {
      throw new Error('not in these tests');
    },
  } as unknown as FsaFileHandle;
}

const realClone = globalThis.structuredClone;
/** The browser serializes file handles; this stands in for that: a fake handle comes back as a new handle to its file. */
function cloneKeepingHandles<T>(value: T, options?: StructuredSerializeOptions): T {
  if (typeof value === 'object' && value !== null && 'handle' in value) {
    const { handle, ...rest } = value as { handle: unknown };
    const file = (handle as Record<symbol, FakeFile> | null)?.[FILE];
    if (file !== undefined) {
      return { ...realClone(rest, options), handle: handleTo(file) } as T;
    }
  }
  return realClone(value, options);
}

beforeEach(() => {
  vi.stubGlobal('structuredClone', cloneKeepingHandles);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function setup(overrides: Partial<WebRecentEnv> = {}) {
  const indexedDB = new IDBFactory();
  let ids = 0;
  let time = 1000;
  const env: WebRecentEnv = {
    indexedDB,
    randomUUID: () => `id-${++ids}`,
    now: () => ++time,
    pickers: true,
    ...overrides,
  };
  return { indexedDB, env, recent: createWebRecent(env), another: () => createWebRecent(env) };
}

const opened = (file: FakeFile): FileHandle => toFsaFileHandle(handleTo(file));
const names = (list: readonly { name: string }[]) => list.map((entry) => entry.name);

/** Writes a record as another page or an extension could. */
function put(factory: IDBFactory, record: Record<string, unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.open('bp-recent', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('files', { keyPath: 'id' });
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction('files', 'readwrite');
      transaction.objectStore('files').put(record);
      transaction.oncomplete = () => {
        db.close();
        resolve();
      };
      transaction.onerror = () => reject(transaction.error);
    };
  });
}

function keys(factory: IDBFactory): Promise<IDBValidKey[]> {
  return new Promise((resolve) => {
    const request = factory.open('bp-recent', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('files', { keyPath: 'id' });
    request.onsuccess = () => {
      const db = request.result;
      const all = db.transaction('files').objectStore('files').getAllKeys();
      all.onsuccess = () => {
        db.close();
        resolve(all.result);
      };
    };
  });
}

describe('web recent files', () => {
  it('lists an opened file with its name, newest first, and keeps it across a reload', async () => {
    const { recent, another } = setup();
    await recent.add(opened(fakeFile('Alpha.bp')));
    const list = await recent.add(opened(fakeFile('Beta.bp')));

    expect(names(list)).toEqual(['Beta.bp', 'Alpha.bp']);
    expect(list[0]).toEqual({ id: 'id-2', name: 'Beta.bp', openedAt: 1002 });
    expect(Object.isFrozen(list) && Object.isFrozen(list[0])).toBe(true);
    expect(names(await another().list())).toEqual(['Beta.bp', 'Alpha.bp']);
  });

  it('ignores a handle it cannot reopen: a foreign one, or one from a download', async () => {
    const { recent, indexedDB } = setup();
    await recent.add(opened(fakeFile('Alpha.bp')));
    const env = {
      document: {
        createElement: () => ({ click() {}, remove() {} }),
        body: { append() {} },
      },
      URL: { createObjectURL: () => 'blob:x', revokeObjectURL() {} },
      setTimeout: () => 0,
    } as unknown as WebFsEnv;
    const downloaded = await createWebFs(env).saveFile(null, new Uint8Array([1]), {
      suggestedName: 'Copy.bp',
      accept: [{ description: 'Blank Page document', extensions: ['bp'] }],
    });

    expect(names(await recent.add(downloaded as FileHandle))).toEqual(['Alpha.bp']);
    expect(names(await recent.add(Object.freeze({ name: 'Foreign.bp' })))).toEqual(['Alpha.bp']);
    await expect(keys(indexedDB)).resolves.toEqual(['id-1']);
  });

  it('moves the same file to the top, keeping its id and taking its new name', async () => {
    const { recent } = setup();
    const alpha = fakeFile('Alpha.bp');
    await recent.add(opened(alpha));
    await recent.add(opened(fakeFile('Beta.bp')));
    alpha.name = 'Renamed.bp';

    const list = await recent.add(opened(alpha)); // another handle object to the same file

    expect(list.map(({ id, name }) => [id, name])).toEqual([
      ['id-1', 'Renamed.bp'],
      ['id-2', 'Beta.bp'],
    ]);
  });

  it('drops the oldest past the limit', async () => {
    const { recent, indexedDB } = setup();
    let list: readonly { name: string }[] = [];
    for (let n = 1; n <= RECENT_LIMIT + 1; n++) {
      list = await recent.add(opened(fakeFile(`F${n}.bp`)));
    }

    expect(list).toHaveLength(RECENT_LIMIT);
    expect(list[0]?.name).toBe(`F${RECENT_LIMIT + 1}.bp`);
    expect(names(list)).not.toContain('F1.bp');
    await expect(keys(indexedDB)).resolves.not.toContain('id-1');
    expect(await keys(indexedDB)).toHaveLength(RECENT_LIMIT);
  });

  const good = { v: 1, id: 'bad-1', name: 'Bad.bp', openedAt: 5 };
  it.each<[string, Record<string, unknown>]>([
    ['another record version', { ...good, v: 2 }],
    ['a bad id', { ...good, id: 'no spaces allowed' }],
    ['a time that is not finite', { ...good, openedAt: Number.POSITIVE_INFINITY }],
    ['a time that is not a number', { ...good, openedAt: '5' }],
    ['a name that is too long', { ...good, name: 'a'.repeat(256) }],
    ['a name that is not text', { ...good, name: 7 }],
    ['a directory handle', { ...good, handle: { kind: 'directory', name: 'x' } }],
    ['a handle without methods', { ...good, handle: { kind: 'file', name: 'x' } }],
    ['no handle', good],
  ])('deletes a record with %s', async (_what, record) => {
    const { recent, indexedDB } = setup();
    await recent.add(opened(fakeFile('Alpha.bp')));
    await put(indexedDB, record);

    expect(names(await recent.list())).toEqual(['Alpha.bp']);
    await expect(keys(indexedDB)).resolves.toEqual(['id-1']);
  });

  it('cleans a stored name with a bidi override, and lists an empty one as Untitled', async () => {
    const { recent, indexedDB } = setup();
    const override = String.fromCodePoint(0x202e);
    await put(indexedDB, { v: 1, id: 'a', name: `ab${override}c.bp`, openedAt: 2, handle: handleTo(fakeFile('x')) });
    await put(indexedDB, { v: 1, id: 'b', name: '', openedAt: 1, handle: handleTo(fakeFile('y')) });

    expect(names(await recent.list())).toEqual(['abc.bp', 'Untitled.bp']);
  });

  describe('open', () => {
    it('gives a handle that readFile reads, with no prompt when access is granted', async () => {
      const { recent, env } = setup();
      const alpha = fakeFile('Alpha.bp');
      const [entry] = await recent.add(opened(alpha));

      const handle = await recent.open(entry!.id);

      expect(handle?.name).toBe('Alpha.bp');
      await expect(createWebFs(env as WebFsEnv).readFile(handle!)).resolves.toEqual(new Uint8Array([1, 2, 3]));
      expect(alpha.events).toEqual(['query:read', 'getFile']);
    });

    it('asks once for read access when the browser has none, and opens when granted', async () => {
      const { recent } = setup();
      const alpha = fakeFile('Alpha.bp');
      const [entry] = await recent.add(opened(alpha));
      alpha.permission = 'prompt';

      await expect(recent.open(entry!.id)).resolves.toMatchObject({ name: 'Alpha.bp' });
      expect(alpha.events).toEqual(['query:read', 'request:read']);
    });

    it.each<PermissionState>(['denied', 'prompt'])('gives null when the prompt is answered %s', async (answer) => {
      const { recent } = setup();
      const alpha = fakeFile('Alpha.bp');
      const [entry] = await recent.add(opened(alpha));
      alpha.permission = 'prompt';
      alpha.answer = answer;

      await expect(recent.open(entry!.id)).resolves.toBeNull();
    });

    it('maps a request that throws (no user activation) to permission_denied', async () => {
      const { recent } = setup();
      const alpha = fakeFile('Alpha.bp');
      const [entry] = await recent.add(opened(alpha));
      alpha.permission = 'prompt';
      alpha.answer = 'throw';

      await expect(recent.open(entry!.id)).rejects.toMatchObject({ code: 'permission_denied' });
    });

    it('is not_found for an unknown id, and readFile is not_found for a file that is gone', async () => {
      const { recent, env } = setup();
      const alpha = fakeFile('Alpha.bp');
      const [entry] = await recent.add(opened(alpha));
      alpha.gone = true;

      await expect(recent.open('unknown')).rejects.toMatchObject({ code: 'not_found' });
      await expect(recent.open('not an id!')).rejects.toMatchObject({ code: 'not_found' });
      const handle = await recent.open(entry!.id);
      await expect(createWebFs(env as WebFsEnv).readFile(handle!)).rejects.toMatchObject({ code: 'not_found' });
    });

    it('reads storage first when the list was never read in this page', async () => {
      const { recent, another } = setup();
      const [entry] = await recent.add(opened(fakeFile('Alpha.bp')));
      const fresh = another();
      const get = vi.spyOn(IDBObjectStore.prototype, 'get');

      await expect(fresh.open(entry!.id)).resolves.toMatchObject({ name: 'Alpha.bp' });
      expect(get).toHaveBeenCalledTimes(1);
    });

    it('needs no storage read once the list is in memory', async () => {
      const { recent } = setup();
      const [entry] = await recent.add(opened(fakeFile('Alpha.bp')));
      const get = vi.spyOn(IDBObjectStore.prototype, 'get');
      const getAll = vi.spyOn(IDBObjectStore.prototype, 'getAll');

      await recent.open(entry!.id);

      expect(get).not.toHaveBeenCalled();
      expect(getAll).not.toHaveBeenCalled();
    });
  });

  it('remove deletes one entry; clear deletes them all', async () => {
    const { recent, indexedDB } = setup();
    await recent.add(opened(fakeFile('Alpha.bp')));
    await recent.add(opened(fakeFile('Beta.bp')));

    expect(names(await recent.remove('id-1'))).toEqual(['Beta.bp']);
    await recent.clear();

    expect(await recent.list()).toEqual([]);
    await expect(keys(indexedDB)).resolves.toEqual([]);
    await expect(recent.open('id-2')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('reports a full disk as no_space', async () => {
    const { recent } = setup();
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });

    await expect(recent.add(opened(fakeFile('Alpha.bp')))).rejects.toMatchObject({ code: 'no_space' });
  });

  it('reports a database that cannot be opened as io', async () => {
    const { recent, indexedDB } = setup();
    vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new DOMException('broken', 'UnknownError');
    });

    await expect(recent.list()).rejects.toMatchObject({ code: 'io' });
    await expect(recent.add(opened(fakeFile('Alpha.bp')))).rejects.toMatchObject({ code: 'io' });
  });

  it('without IndexedDB lists nothing, is unsupported, and refuses changes', async () => {
    const { recent } = setup({ indexedDB: undefined });

    expect(recent.supported).toBe(false);
    await expect(recent.list()).resolves.toEqual([]);
    await expect(recent.add(opened(fakeFile('Alpha.bp')))).rejects.toMatchObject({ code: 'unsupported' });
    await expect(recent.remove('id-1')).rejects.toMatchObject({ code: 'unsupported' });
    await expect(recent.clear()).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('is supported only with the pickers and IndexedDB', () => {
    expect(setup().recent.supported).toBe(true);
    expect(setup({ pickers: false }).recent.supported).toBe(false);
  });

  it('touches nothing when the platform is made, and follows the fs pickers', () => {
    const indexedDB = new IDBFactory();
    const open = vi.spyOn(indexedDB, 'open');
    const platform = createWebPlatform({} as never, undefined, { indexedDB, pickers: false });
    expect(open).not.toHaveBeenCalled();
    expect(platform.recent.supported).toBe(false);
    const withPickers = createWebPlatform({ showOpenFilePicker() {}, showSaveFilePicker() {} } as never);
    expect(withPickers.recent.supported).toBe(globalThis.indexedDB !== undefined);
  });
});
