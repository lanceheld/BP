// Recent files in IndexedDB: the browser's file handles, which survive a reload (ADR 0022 §2).
import { PlatformFsError, type FileHandle } from '../fs';
import { RECENT_ID_PATTERN, RECENT_LIMIT, type PlatformRecent, type RecentFile } from '../recent';
import { cleanRecoveredName } from '../recovery-name';
import { toFsError } from './errors';
import { fsaHandleOf, toFsaFileHandle } from './fs';
import { ensureReadable, hasPickers, type FsaFileHandle } from './fsa';

/** What the adapter uses of the browser; injectable for tests. */
export interface WebRecentEnv {
  readonly indexedDB?: IDBFactory;
  readonly randomUUID?: () => string;
  readonly now?: () => number;
  /** The File System Access pickers are there: without them no handle can ever be reopened, so nothing is listed. */
  readonly pickers?: boolean;
}

const DATABASE = 'bp-recent';
const STORE = 'files';
const RECORD_VERSION = 1;
const MAX_NAME_UNITS = 255;
const UNTITLED = 'Untitled.bp';

export function browserRecentEnv(): WebRecentEnv {
  // Reading `indexedDB` throws in some sandboxed pages.
  let indexedDB: IDBFactory | undefined;
  try {
    indexedDB = globalThis.indexedDB;
  } catch {
    indexedDB = undefined;
  }
  return {
    indexedDB,
    // Only in secure contexts, which the pickers need anyway.
    randomUUID: globalThis.crypto?.randomUUID?.bind(globalThis.crypto),
    now: Date.now,
    pickers: typeof window !== 'undefined' && hasPickers(window as never),
  };
}

/** A stored record that passed validation. */
interface Entry {
  readonly id: string;
  readonly name: string;
  readonly openedAt: number;
  readonly handle: FsaFileHandle;
}

const isFunction = (value: unknown): boolean => typeof value === 'function';

function isFileHandle(value: unknown): value is FsaFileHandle {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const handle = value as Record<string, unknown>;
  return (
    handle.kind === 'file' &&
    isFunction(handle.getFile) &&
    isFunction(handle.queryPermission) &&
    isFunction(handle.requestPermission) &&
    isFunction(handle.isSameEntry)
  );
}

const cleanName = (name: string): string => cleanRecoveredName(name) ?? UNTITLED;

/** Records are untrusted (another page of the origin or an extension may write them): null if anything is wrong. */
function toEntry(record: unknown): Entry | null {
  if (typeof record !== 'object' || record === null) {
    return null;
  }
  const { v, id, name, openedAt, handle } = record as Record<string, unknown>;
  const valid =
    v === RECORD_VERSION &&
    typeof id === 'string' &&
    RECENT_ID_PATTERN.test(id) &&
    typeof openedAt === 'number' &&
    Number.isFinite(openedAt) &&
    typeof name === 'string' &&
    name.length <= MAX_NAME_UNITS &&
    isFileHandle(handle);
  return valid ? { id, name: cleanName(name), openedAt, handle } : null;
}

const toRecent = ({ id, name, openedAt }: Entry): RecentFile => Object.freeze({ id, name, openedAt });

function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: 'id' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** Runs `body` in one transaction, and resolves with its result once that has committed. */
async function transact<T>(
  factory: IDBFactory,
  mode: IDBTransactionMode,
  body: (store: IDBObjectStore) => () => T,
): Promise<T> {
  const database = await openDatabase(factory);
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE, mode);
      let result: () => T;
      transaction.oncomplete = () => resolve(result());
      transaction.onabort = () => reject(transaction.error);
      try {
        result = body(transaction.objectStore(STORE));
      } catch (error) {
        transaction.abort();
        reject(error);
      }
    });
  } finally {
    database.close();
  }
}

/** `isSameEntry` can fail (the file is gone): then it isn't the same. */
async function same(a: FsaFileHandle, b: FsaFileHandle): Promise<boolean> {
  try {
    return await a.isSameEntry(b);
  } catch {
    return false;
  }
}

/** The browser adapter. Only Chromium-based browsers have the pickers, so only they ever record anything. */
export function createWebRecent(env: WebRecentEnv = browserRecentEnv()): PlatformRecent {
  const { indexedDB: factory, randomUUID, now = Date.now, pickers = false } = env;
  const supported = pickers && factory !== undefined;

  /** The last list read or written, by id, so `open` needs no storage read before its permission request. */
  let cache = new Map<string, Entry>();

  function store(): IDBFactory {
    if (factory === undefined || randomUUID === undefined) {
      throw new PlatformFsError('unsupported', 'This browser cannot keep recent files');
    }
    return factory;
  }

  function remember(entries: readonly Entry[]): readonly RecentFile[] {
    cache = new Map(entries.map((entry) => [entry.id, entry]));
    return Object.freeze(entries.map(toRecent));
  }

  /** Every valid record, newest first, at most `RECENT_LIMIT`; the others are deleted. */
  async function readAll(): Promise<Entry[]> {
    const db = store();
    const records = await transact(db, 'readonly', (files) => {
      const all = files.getAll();
      return () => all.result as unknown[];
    });
    const entries: Entry[] = [];
    const bad: IDBValidKey[] = [];
    for (const record of records) {
      const entry = toEntry(record);
      if (entry !== null) {
        entries.push(entry);
      } else {
        const key = (record as { id?: unknown } | null)?.id;
        if (key !== undefined) {
          bad.push(key as IDBValidKey);
        }
      }
    }
    entries.sort((a, b) => b.openedAt - a.openedAt);
    bad.push(...entries.splice(RECENT_LIMIT).map((entry) => entry.id));
    if (bad.length > 0) {
      await transact(db, 'readwrite', (files) => {
        bad.forEach((key) => files.delete(key));
        return () => undefined;
      });
    }
    return entries;
  }

  async function guarded<T>(message: string, body: () => Promise<T>): Promise<T> {
    try {
      return await body();
    } catch (error) {
      throw toFsError(error, message);
    }
  }

  async function lookUp(id: string): Promise<Entry | undefined> {
    const cached = cache.get(id);
    if (cached !== undefined) {
      return cached;
    }
    if (!RECENT_ID_PATTERN.test(id)) {
      return undefined;
    }
    return guarded('Could not read the recent files', async () => {
      const record = await transact(store(), 'readonly', (files) => {
        const request = files.get(id);
        return () => request.result as unknown;
      });
      return toEntry(record) ?? undefined;
    });
  }

  return {
    supported,

    async list() {
      if (factory === undefined) {
        return Object.freeze([]);
      }
      try {
        return remember(await readAll());
      } catch (error) {
        throw toFsError(error, 'Could not read the recent files');
      }
    },

    async add(handle: FileHandle) {
      const fsa = fsaHandleOf(handle);
      return guarded('Could not record the recent file', async () => {
        const db = store();
        const entries = await readAll();
        if (fsa === null) {
          return remember(entries); // a download-only handle can't be reopened
        }
        let match: Entry | undefined;
        // Outside any transaction, which can't wait on it.
        for (const entry of entries) {
          if (await same(entry.handle, fsa)) {
            match = entry;
            break;
          }
        }
        const entry: Entry = {
          id: match?.id ?? (randomUUID as () => string)(),
          name: cleanName(fsa.name),
          openedAt: now(),
          handle: fsa,
        };
        const others = entries.filter((other) => other.id !== entry.id);
        const kept = [entry, ...others.slice(0, RECENT_LIMIT - 1)];
        const dropped = others.slice(RECENT_LIMIT - 1);
        await transact(db, 'readwrite', (files) => {
          files.put({ id: entry.id, v: RECORD_VERSION, name: entry.name, openedAt: entry.openedAt, handle: fsa });
          dropped.forEach((old) => files.delete(old.id));
          return () => undefined;
        });
        return remember(kept);
      });
    },

    async open(id) {
      const entry = await lookUp(id);
      if (entry === undefined) {
        throw new PlatformFsError('not_found', 'No such recent file');
      }
      return (await ensureReadable(entry.handle)) ? toFsaFileHandle(entry.handle) : null;
    },

    async remove(id) {
      return guarded('Could not remove the recent file', async () => {
        const db = store();
        await transact(db, 'readwrite', (files) => {
          files.delete(id);
          return () => undefined;
        });
        return remember(await readAll());
      });
    },

    async clear() {
      await guarded('Could not clear the recent files', async () => {
        await transact(store(), 'readwrite', (files) => {
          files.clear();
          return () => undefined;
        });
        cache = new Map();
      });
    },
  };
}
