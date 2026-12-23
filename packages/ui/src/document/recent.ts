// The recent files list as `ui` sees it (ADR 0022 §5): a cache of what the platform stored, for File > Open Recent and,
// later, the Home screen (#13). No React; the only global it touches is `document`'s `visibilitychange`, from `start()`.
import { PlatformFsError, type FileHandle, type PlatformRecent, type RecentFile } from '@bp/platform';

export interface RecentFiles {
  /** False where nothing can ever be listed: the empty row gets its hint (docs/ui/open-recent.md section 7). */
  readonly supported: boolean;
  /** Frozen; the same array until the list changes (for `useSyncExternalStore` and `sameState`). */
  getEntries(): readonly RecentFile[];
  /** True once the first read has answered, or failed: before that an empty list doesn't mean there are no files. */
  isLoaded(): boolean;
  /** The current document's own entry, if it has one: choosing it does nothing (open-recent.md section 5, step 1). */
  currentId(): string | null;
  subscribe(listener: () => void): () => void;
  /** The first `list()`, and a re-read whenever the tab becomes visible again. Idempotent. */
  start(): void;
  /** The session opened or saved `handle`, which is now its file: it goes to the top. Never rejects. */
  record(handle: FileHandle): Promise<void>;
  /** The session's file is now `handle` (null: none). Clears `currentId` when that is another file. */
  follow(handle: FileHandle | null): void;
  /** Drops the entry from the cache at once, then from storage. Never rejects. */
  remove(id: string): Promise<void>;
  /** Empties the cache at once, then storage. Never rejects. */
  clear(): Promise<void>;
}

const EMPTY: readonly RecentFile[] = Object.freeze([]);

const sameEntries = (a: readonly RecentFile[], b: readonly RecentFile[]): boolean =>
  a.length === b.length &&
  a.every((entry, index) => {
    const other = b[index] as RecentFile;
    return (
      entry.id === other.id &&
      entry.name === other.name &&
      entry.openedAt === other.openedAt &&
      entry.location === other.location
    );
  });

export function createRecentFiles(recent: PlatformRecent): RecentFiles {
  let entries = EMPTY;
  let currentHandle: FileHandle | null = null;
  let current: string | null = null;
  let started = false;
  let loaded = false;
  const listeners = new Set<() => void>();
  const warned = new Set<string>();

  const emit = (): void => {
    for (const listener of [...listeners]) {
      listener();
    }
  };

  function set(next: readonly RecentFile[]): void {
    if (sameEntries(entries, next)) {
      return;
    }
    entries = Object.freeze([...next]);
    if (current !== null && !entries.some((entry) => entry.id === current)) {
      current = null;
    }
    emit();
  }

  /** Once per code; never the error itself, nor a name or path beyond what `detail` already has (#81). */
  function warn(error: unknown): void {
    const known = error instanceof PlatformFsError;
    const code = known ? error.code : 'unexpected';
    if (warned.has(code)) {
      return;
    }
    warned.add(code);
    console.warn('Blank Page: recent files failed.', {
      code,
      detail: known ? error.detail : error instanceof Error ? error.name : undefined,
    });
  }

  // One platform call at a time, so a slow answer never replaces a newer one.
  let last: Promise<unknown> = Promise.resolve();
  function queued<T>(job: () => Promise<T>): Promise<T | undefined> {
    const result = last.then(job).catch((error: unknown) => {
      warn(error);
      return undefined;
    });
    last = result;
    return result;
  }

  function follow(handle: FileHandle | null): void {
    if (handle !== currentHandle) {
      currentHandle = handle;
      current = null;
    }
  }

  const reread = (): Promise<void> =>
    queued(() => recent.list()).then((list) => {
      const first = !loaded;
      const before = entries;
      loaded = true;
      if (list !== undefined) {
        set(list);
      }
      if (first && entries === before) {
        emit(); // the first answer is news even when the list stays empty
      }
    });

  return {
    supported: recent.supported,
    getEntries: () => entries,
    isLoaded: () => loaded,
    currentId: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      if (started) {
        return;
      }
      started = true;
      void reread();
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible') {
            void reread();
          }
        });
      }
    },
    async record(handle) {
      follow(handle);
      const list = await queued(() => recent.add(handle));
      if (list === undefined) {
        return;
      }
      if (handle === currentHandle) {
        current = list[0]?.id ?? null;
      }
      set(list);
    },
    follow,
    async remove(id) {
      set(entries.filter((entry) => entry.id !== id));
      const list = await queued(() => recent.remove(id));
      if (list !== undefined) {
        set(list);
      }
    },
    async clear() {
      set(EMPTY);
      await queued(() => recent.clear());
    },
  };
}
