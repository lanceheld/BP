// Recovery copies in IndexedDB, one per tab, owned through Web Locks (ADR 0021 §3).
import { MAX_FILE_BYTES, PlatformFsError, checkSize } from '../fs';
import type { ClaimedRecovery, PlatformRecovery, RecoveryCopy } from '../recovery';
import { cleanRecoveredName } from '../recovery-name';
import { toFsError } from './errors';

/** What the adapter uses of the browser; injectable for tests. A missing member makes every call `unsupported`. */
export interface WebRecoveryEnv {
  readonly indexedDB?: IDBFactory;
  readonly locks?: LockManager;
  readonly randomUUID?: () => string;
}

const DATABASE = 'bp-recovery';
const META = 'meta';
const BYTES = 'bytes';
const RECORD_VERSION = 1;
const MAX_NAME_UNITS = 255;

const lockName = (id: string): string => `${DATABASE}/${id}`;

function browserEnv(): WebRecoveryEnv {
  // Reading `indexedDB` throws in some sandboxed pages.
  let indexedDB: IDBFactory | undefined;
  try {
    indexedDB = globalThis.indexedDB;
  } catch {
    indexedDB = undefined;
  }
  return {
    indexedDB,
    locks: globalThis.navigator?.locks,
    // Only in secure contexts.
    randomUUID: globalThis.crypto?.randomUUID?.bind(globalThis.crypto),
  };
}

interface Stored {
  readonly meta: unknown;
  readonly bytes: unknown;
}

/** What a `meta` record says about a copy, or null if anything about it is wrong. */
function toMeta(record: unknown): { name: string | null; savedAt: number; byteLength: number } | null {
  if (typeof record !== 'object' || record === null) {
    return null;
  }
  const { v, name, savedAt, byteLength } = record as Record<string, unknown>;
  const nameIsValid = name === null || (typeof name === 'string' && name.length <= MAX_NAME_UNITS);
  // A finite number can still be outside what `Date` holds.
  const timeIsValid = typeof savedAt === 'number' && Number.isFinite(new Date(savedAt).getTime());
  const lengthIsValid =
    Number.isInteger(byteLength) && (byteLength as number) >= 0 && (byteLength as number) <= MAX_FILE_BYTES;
  if (v !== RECORD_VERSION || !nameIsValid || !timeIsValid || !lengthIsValid) {
    return null;
  }
  return { name, savedAt, byteLength: byteLength as number };
}

/** `savedAt` for ordering only; a record without one goes first, so it is tried and deleted. */
function age(meta: unknown): number {
  const savedAt = (meta as { savedAt?: unknown } | null)?.savedAt;
  return typeof savedAt === 'number' && Number.isFinite(savedAt) ? savedAt : Number.MAX_VALUE;
}

function open(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(META, { keyPath: 'id' });
      request.result.createObjectStore(BYTES);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Runs `body` in one transaction over both stores, and resolves with its result once that has committed. */
async function transact<T>(
  factory: IDBFactory,
  mode: IDBTransactionMode,
  body: (meta: IDBObjectStore, bytes: IDBObjectStore) => () => T,
): Promise<T> {
  const database = await open(factory);
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction([META, BYTES], mode);
      let result: () => T;
      transaction.oncomplete = () => resolve(result());
      transaction.onabort = () => reject(transaction.error);
      try {
        result = body(transaction.objectStore(META), transaction.objectStore(BYTES));
      } catch (error) {
        transaction.abort();
        reject(error);
      }
    });
  } finally {
    database.close();
  }
}

/** Takes the lock and keeps it until the returned function is called. Null if `ifAvailable` and someone has it. */
function hold(locks: LockManager, name: string, options: LockOptions = {}): Promise<(() => void) | null> {
  return new Promise((resolve, reject) => {
    locks
      .request(name, options, (lock) => {
        if (lock === null) {
          resolve(null);
          return undefined;
        }
        return new Promise<void>((release) => resolve(() => release()));
      })
      .catch(reject);
  });
}

export function createWebRecovery(env: WebRecoveryEnv = browserEnv()): PlatformRecovery {
  const { indexedDB: factory, locks, randomUUID } = env;
  if (factory === undefined || locks === undefined || randomUUID === undefined) {
    const unsupported = () =>
      Promise.reject(new PlatformFsError('unsupported', 'This browser cannot keep recovery copies'));
    return { claim: unsupported, write: unsupported, clear: unsupported };
  }

  /** This page's copy. Its lock is taken on first use and held until the page goes. */
  let ownId: string | undefined;
  let ownLock: Promise<(() => void) | null> | undefined;

  async function own(): Promise<string> {
    const id = (ownId ??= (randomUUID as () => string)());
    ownLock ??= hold(locks as LockManager, lockName(id));
    await ownLock;
    return id;
  }

  const remove = (key: IDBValidKey): Promise<void> =>
    transact(factory, 'readwrite', (meta, bytes) => {
      meta.delete(key);
      bytes.delete(key);
      return () => undefined;
    });

  const get = (store: typeof META | typeof BYTES, key: IDBValidKey): Promise<unknown> =>
    transact(factory, 'readonly', (meta, bytes) => {
      const request = (store === META ? meta : bytes).get(key);
      return () => request.result as unknown;
    });

  /**
   * The record as a copy; null if it is damaged, `undefined` if it is gone. The bytes are loaded only once the rest of
   * the record, their length included, has passed.
   */
  async function read(id: string): Promise<RecoveryCopy | null | undefined> {
    const record = await get(META, id);
    if (record === undefined) {
      return undefined;
    }
    const meta = toMeta(record);
    if (meta === null) {
      return null;
    }
    const bytes = await get(BYTES, id);
    if (!(bytes instanceof Uint8Array) || bytes.length !== meta.byteLength) {
      return null;
    }
    return Object.freeze({ bytes, name: cleanRecoveredName(meta.name), savedAt: meta.savedAt });
  }

  function claimed(id: string, copy: RecoveryCopy, release: () => void): ClaimedRecovery {
    return Object.freeze({
      copy,
      adopt() {
        const previous = ownLock;
        ownId = id;
        ownLock = Promise.resolve(release);
        void previous?.then((releasePrevious) => releasePrevious?.());
      },
      async remove() {
        try {
          await remove(id);
        } catch (error) {
          throw toFsError(error, 'Could not delete the recovery copy');
        } finally {
          release();
        }
      },
      release,
    });
  }

  async function claimNewest(): Promise<ClaimedRecovery | null> {
    await own();
    const records = await transact(factory as IDBFactory, 'readonly', (meta) => {
      const all = meta.getAll();
      return () => all.result as unknown[];
    });
    const { held = [] } = await (locks as LockManager).query();
    const taken = new Set(held.map((lock) => lock.name));
    for (const record of [...records].sort((a, b) => age(b) - age(a))) {
      const id = (record as { id: IDBValidKey }).id;
      if (typeof id !== 'string') {
        await remove(id);
        continue;
      }
      if (taken.has(lockName(id))) {
        continue;
      }
      const release = await hold(locks as LockManager, lockName(id), { ifAvailable: true });
      if (release === null) {
        continue; // another tab got it first
      }
      try {
        const copy = await read(id);
        if (copy) {
          return claimed(id, copy, release);
        }
        if (copy === null) {
          await remove(id);
        }
      } catch (error) {
        release();
        throw error;
      }
      release();
    }
    return null;
  }

  return {
    async claim() {
      try {
        return await claimNewest();
      } catch (error) {
        throw toFsError(error, 'Could not read the recovery copies');
      }
    },

    async write({ bytes, name, savedAt }) {
      checkSize(bytes.byteLength);
      try {
        const id = await own();
        // A view of a larger buffer would store the whole buffer.
        const value = bytes.byteLength === bytes.buffer.byteLength ? bytes : bytes.slice();
        await transact(factory, 'readwrite', (meta, store) => {
          meta.put({ id, name: cleanRecoveredName(name), savedAt, byteLength: value.byteLength, v: RECORD_VERSION });
          store.put(value, id);
          return () => undefined;
        });
      } catch (error) {
        throw toFsError(error, 'Could not write the recovery copy');
      }
    },

    async clear() {
      if (ownId === undefined) {
        return;
      }
      try {
        await remove(ownId);
      } catch (error) {
        throw toFsError(error, 'Could not delete the recovery copy');
      }
    },
  };
}
