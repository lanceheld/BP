import { IDBFactory, IDBObjectStore } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_FILE_BYTES } from '../fs';
import type { RecoveryCopy } from '../recovery';
import { createWebPlatform } from './index';
import { createWebRecovery, type WebRecoveryEnv } from './recovery';

/** Web Locks for one origin: exclusive locks, `ifAvailable` and `query`, which is all the adapter uses. */
function fakeLocks() {
  const held = new Map<string, () => void>();
  const locks = {
    async request(name: string, options: LockOptions, callback: (lock: Lock | null) => unknown) {
      if (held.has(name)) {
        if (!options.ifAvailable) {
          throw new Error(`this fake doesn't queue: ${name}`);
        }
        return callback(null);
      }
      held.set(name, () => {});
      try {
        return await callback({ name, mode: 'exclusive' });
      } finally {
        held.delete(name);
      }
    },
    query: async () => ({ held: [...held.keys()].map((name) => ({ name })), pending: [] }),
  } as unknown as LockManager;
  return { locks, held };
}

/** One origin. `page()` is a tab; `close()` is what the browser does when it goes: its lock is released. */
function origin() {
  const indexedDB = new IDBFactory();
  const shared = fakeLocks();
  let ids = 0;
  const page = () => {
    const releases: (() => void)[] = [];
    const locks = {
      request(name: string, options: LockOptions, callback: (lock: Lock | null) => unknown) {
        return shared.locks.request(name, options, (lock) => {
          const holding = callback(lock) as Promise<void> | undefined;
          if (holding === undefined) {
            return holding;
          }
          return new Promise<void>((resolve) => {
            releases.push(resolve);
            void holding.then(resolve);
          });
        });
      },
      query: () => shared.locks.query(),
    } as LockManager;
    const env: WebRecoveryEnv = { indexedDB, locks, randomUUID: () => `id-${++ids}` };
    return {
      recovery: createWebRecovery(env),
      async close() {
        releases.forEach((release) => release());
        await settle();
      },
    };
  };
  return { indexedDB, held: shared.held, page };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const copy = (savedAt: number, name: string | null = 'Landing.bp'): RecoveryCopy => ({
  bytes: new Uint8Array([80, 75, savedAt % 256]),
  name,
  savedAt,
});

/** The stored keys of both stores, or writes a record as another page or an extension could. */
function database(factory: IDBFactory) {
  const open = () =>
    new Promise<IDBDatabase>((resolve) => {
      const request = factory.open('bp-recovery', 1);
      request.onsuccess = () => resolve(request.result);
    });
  const run = async <T>(body: (transaction: IDBTransaction) => () => T): Promise<T> => {
    const db = await open();
    return new Promise<T>((resolve) => {
      const transaction = db.transaction(['meta', 'bytes'], 'readwrite');
      const result = body(transaction);
      transaction.oncomplete = () => {
        db.close();
        resolve(result());
      };
    });
  };
  return {
    keys: () =>
      run((t) => {
        const meta = t.objectStore('meta').getAllKeys();
        const bytes = t.objectStore('bytes').getAllKeys();
        return () => ({ meta: meta.result, bytes: bytes.result });
      }),
    put: (meta: Record<string, unknown>, bytes: unknown) =>
      run((t) => {
        t.objectStore('meta').put(meta);
        if (bytes !== undefined) {
          t.objectStore('bytes').put(bytes, meta.id as IDBValidKey);
        }
        return () => undefined;
      }),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('web recovery', () => {
  it('gives another page the copy of a page that is gone, byte for byte', async () => {
    const { page } = origin();
    const first = page();
    await expect(first.recovery.claim()).resolves.toBeNull();
    await first.recovery.write(copy(1));
    await first.recovery.write(copy(2, null)); // replaces
    await first.close();

    const claimed = await page().recovery.claim();

    expect(claimed?.copy).toEqual(copy(2, null));
  });

  it('stores a view of a larger buffer as its own bytes', async () => {
    const { page } = origin();
    const first = page();
    await first.recovery.write({ ...copy(1), bytes: new Uint8Array([9, 1, 2, 9]).subarray(1, 3) });
    await first.close();

    const claimed = await page().recovery.claim();

    expect(claimed?.copy.bytes).toEqual(new Uint8Array([1, 2]));
    expect(claimed?.copy.bytes.buffer.byteLength).toBe(2);
  });

  it('never claims its own copy, or the copy of a page that is still there', async () => {
    const { page } = origin();
    const first = page();
    await first.recovery.write(copy(1));

    await expect(first.recovery.claim()).resolves.toBeNull();
    await expect(page().recovery.claim()).resolves.toBeNull();
  });

  it('gives the newest copy first, and one copy to only one of two claimers', async () => {
    const { page } = origin();
    const tabs = [page(), page()];
    await tabs[0]!.recovery.write(copy(1));
    await tabs[1]!.recovery.write(copy(2));
    await tabs[0]!.close();
    await tabs[1]!.close();

    const [a, b] = await Promise.all([page().recovery.claim(), page().recovery.claim()]);

    expect([a?.copy.savedAt, b?.copy.savedAt].sort()).toEqual([1, 2]);
    await expect(page().recovery.claim()).resolves.toBeNull();
  });

  it('leaves a copy that another tab locks between the query and the request', async () => {
    const { indexedDB, page } = origin();
    const first = page();
    await first.recovery.write(copy(1));
    await first.close();
    const { locks, held } = fakeLocks();
    held.set('bp-recovery/id-1', () => {});
    const blind = { request: locks.request.bind(locks), query: async () => ({ held: [], pending: [] }) } as LockManager;

    await expect(createWebRecovery({ indexedDB, locks: blind, randomUUID: () => 'x' }).claim()).resolves.toBeNull();
    await expect(database(indexedDB).keys()).resolves.toEqual({ meta: ['id-1'], bytes: ['id-1'] });
  });

  it('adopt makes the copy its own: the next write replaces it and clear deletes it', async () => {
    const { indexedDB, held, page } = origin();
    const first = page();
    await first.recovery.write(copy(1));
    await first.close();
    const second = page();

    const claimed = await second.recovery.claim();
    claimed?.adopt();
    await settle();
    expect([...held.keys()]).toEqual(['bp-recovery/id-1']);
    await second.recovery.write(copy(3));
    await expect(database(indexedDB).keys()).resolves.toEqual({ meta: ['id-1'], bytes: ['id-1'] });
    await expect(page().recovery.claim()).resolves.toBeNull();

    await second.recovery.clear();
    await expect(database(indexedDB).keys()).resolves.toEqual({ meta: [], bytes: [] });
  });

  it('remove deletes the claimed copy; release keeps it for later', async () => {
    const { indexedDB, page } = origin();
    const first = page();
    await first.recovery.write(copy(1));
    await first.close();

    const second = page();
    (await second.recovery.claim())?.release();
    await settle();
    const claimed = await page().recovery.claim();
    expect(claimed?.copy.savedAt).toBe(1);
    await claimed?.remove();

    await expect(database(indexedDB).keys()).resolves.toEqual({ meta: [], bytes: [] });
  });

  it('clear before anything was written does nothing', async () => {
    const { page } = origin();
    await expect(page().recovery.clear()).resolves.toBeUndefined();
  });

  const good = { id: 'bad', name: 'A.bp', savedAt: 9, byteLength: 1, v: 1 };
  it.each<[string, Record<string, unknown>, unknown]>([
    ['another record version', { ...good, v: 2 }, new Uint8Array(1)],
    ['a length that differs', { ...good, byteLength: 2 }, new Uint8Array(1)],
    ['bytes that are not bytes', good, 'x'],
    ['no bytes', good, undefined],
    ['a name that is not text', { ...good, name: 5 }, new Uint8Array(1)],
    ['a name that is too long', { ...good, name: 'a'.repeat(256) }, new Uint8Array(1)],
    ['a time that is not a number', { ...good, savedAt: 'now' }, new Uint8Array(1)],
    ['a time no date holds', { ...good, savedAt: 1e20 }, new Uint8Array(1)],
    ['a key that is not text', { ...good, id: 7 }, new Uint8Array(1)],
  ])('deletes a record with %s and offers the next one', async (_what, meta, bytes) => {
    const { indexedDB, page } = origin();
    const first = page();
    await first.recovery.write(copy(1));
    await first.close();
    await database(indexedDB).put(meta, bytes);

    const claimed = await page().recovery.claim();

    expect(claimed?.copy.savedAt).toBe(1);
    await expect(database(indexedDB).keys()).resolves.toEqual({ meta: ['id-1'], bytes: ['id-1'] });
  });

  it.each([MAX_FILE_BYTES + 1, -1, 0.5])('does not load the bytes of a record whose length is %d', async (length) => {
    const { indexedDB, page } = origin();
    const first = page();
    await first.recovery.write(copy(1));
    await first.close();
    await database(indexedDB).put({ id: 'id-1', name: null, savedAt: 1, byteLength: length, v: 1 }, undefined);
    const get = vi.spyOn(IDBObjectStore.prototype, 'get');

    await expect(page().recovery.claim()).resolves.toBeNull();

    expect(get.mock.contexts.map((store) => (store as IDBObjectStore).name)).toEqual(['meta']);
    await expect(database(indexedDB).keys()).resolves.toEqual({ meta: [], bytes: [] });
  });

  it('cleans the name it stores, and the name it reads back', async () => {
    const { indexedDB, page } = origin();
    const override = String.fromCodePoint(0x202e);
    const first = page();
    await first.recovery.write(copy(1, `Land${override}ing`));
    await first.close();
    const second = page();
    const claimed = await second.recovery.claim();
    expect(claimed?.copy.name).toBe('Landing.bp');
    claimed?.release();
    await settle();

    // As another page or an extension could store it.
    const bytes = new Uint8Array([1]);
    await database(indexedDB).put({ id: 'id-1', name: `a${override}b.bp`, savedAt: 1, byteLength: 1, v: 1 }, bytes);

    expect((await page().recovery.claim())?.copy.name).toBe('ab.bp');
  });

  it('refuses bytes over the file limit', async () => {
    const { page } = origin();
    const huge = { byteLength: MAX_FILE_BYTES + 1 } as Uint8Array;
    await expect(page().recovery.write({ ...copy(1), bytes: huge })).rejects.toMatchObject({ code: 'too_large' });
  });

  it('reports a full disk as no_space, keeping the previous copy', async () => {
    const { indexedDB, page } = origin();
    const tab = page();
    await tab.recovery.write(copy(1));
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });

    await expect(tab.recovery.write(copy(2))).rejects.toMatchObject({ code: 'no_space' });

    await expect(database(indexedDB).keys()).resolves.toEqual({ meta: ['id-1'], bytes: ['id-1'] });
  });

  it('reports a database that cannot be opened as io, from every call', async () => {
    const { page, indexedDB } = origin();
    const tab = page();
    await tab.recovery.write(copy(1));
    vi.spyOn(indexedDB, 'open').mockImplementation(() => {
      throw new DOMException('broken', 'UnknownError');
    });

    await expect(tab.recovery.claim()).rejects.toMatchObject({ code: 'io' });
    await expect(tab.recovery.write(copy(2))).rejects.toMatchObject({ code: 'io' });
    await expect(tab.recovery.clear()).rejects.toMatchObject({ code: 'io' });
  });

  it.each<keyof WebRecoveryEnv>(['indexedDB', 'locks', 'randomUUID'])('is unsupported without %s', async (missing) => {
    const env = { indexedDB: new IDBFactory(), locks: fakeLocks().locks, randomUUID: () => 'x', [missing]: undefined };
    const recovery = createWebRecovery(env);

    for (const call of [recovery.claim(), recovery.write(copy(1)), recovery.clear()]) {
      await expect(call).rejects.toMatchObject({ code: 'unsupported' });
    }
  });

  it('touches nothing when the platform is made', () => {
    const indexedDB = new IDBFactory();
    const open = vi.spyOn(indexedDB, 'open');
    createWebPlatform({} as never, { indexedDB, locks: fakeLocks().locks, randomUUID: () => 'x' });
    expect(open).not.toHaveBeenCalled();
  });
});
