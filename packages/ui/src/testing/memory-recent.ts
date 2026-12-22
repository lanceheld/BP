import { PlatformFsError, RECENT_LIMIT, type FileHandle, type PlatformRecent, type RecentFile } from '@bp/platform';

type Call = 'list' | 'add' | 'open' | 'remove' | 'clear';

/**
 * An in-memory `PlatformRecent` with the adapters' rules: newest first, at most `RECENT_LIMIT`, one entry per file (here:
 * per name and location). `fail` makes a call reject, `opens` answers `open` for an id (default: the stored handle), and `calls`
 * records every call in order.
 */
export function createMemoryRecent({ supported = true }: { supported?: boolean } = {}) {
  const stored: { id: string; name: string; location?: string; openedAt: number; handle: FileHandle }[] = [];
  let ids = 0;
  let time = 0;
  const calls: { call: Call; arg?: string }[] = [];
  const fail: Partial<Record<Call, unknown>> = {};
  const opens = new Map<string, () => Promise<FileHandle | null>>();

  const snapshot = (): readonly RecentFile[] =>
    Object.freeze(
      stored.map(({ id, name, location, openedAt }) =>
        Object.freeze(location === undefined ? { id, name, openedAt } : { id, name, location, openedAt }),
      ),
    );

  function track(call: Call, arg?: string): void {
    calls.push(arg === undefined ? { call } : { call, arg });
    if (call in fail) {
      throw fail[call];
    }
  }

  function add(handle: FileHandle, location?: string): readonly RecentFile[] {
    const index = stored.findIndex((entry) => entry.name === handle.name && entry.location === location);
    const id = index >= 0 ? (stored[index] as { id: string }).id : `r${++ids}`;
    if (index >= 0) {
      stored.splice(index, 1);
    }
    stored.unshift({ id, name: handle.name, ...(location !== undefined && { location }), openedAt: ++time, handle });
    stored.splice(RECENT_LIMIT);
    return snapshot();
  }

  const recent: PlatformRecent = {
    supported,
    async list() {
      track('list');
      return snapshot();
    },
    async add(handle) {
      track('add', handle.name);
      return add(handle);
    },
    open(id) {
      try {
        track('open', id);
      } catch (error) {
        return Promise.reject(error);
      }
      const answer = opens.get(id);
      if (answer !== undefined) {
        return answer();
      }
      const entry = stored.find((candidate) => candidate.id === id);
      return entry === undefined
        ? Promise.reject(new PlatformFsError('not_found', 'no such entry'))
        : Promise.resolve(entry.handle);
    },
    async remove(id) {
      track('remove', id);
      const index = stored.findIndex((entry) => entry.id === id);
      if (index >= 0) {
        stored.splice(index, 1);
      }
      return snapshot();
    },
    async clear() {
      track('clear');
      stored.length = 0;
    },
  };

  return {
    recent,
    calls,
    fail,
    opens,
    /**
     * Stores a file as an earlier session did, without a call being recorded; `location` as the desktop adapter gives
     * it. Returns its id.
     */
    seed(handle: FileHandle, location?: string): string {
      return (add(handle, location)[0] as RecentFile).id;
    },
    names: (): string[] => stored.map((entry) => entry.name),
  };
}
