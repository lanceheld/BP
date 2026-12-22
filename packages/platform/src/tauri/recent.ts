// Recent files on the desktop, kept by Rust in the app's local data folder through the `recent_*` commands (ADR 0022
// §8). The page sends grant ids and entry ids, never a path. What Rust returns is checked like any other untrusted
// record: a bad entry is dropped.
import { invoke as coreInvoke, type InvokeArgs } from '@tauri-apps/api/core';
import { PlatformFsError } from '../fs';
import { RECENT_ID_PATTERN, type PlatformRecent, type RecentFile } from '../recent';
import { cleanRecoveredName } from '../recovery-name';
import { grantIdOf, toError, toHandle, type GrantDto, type Invoke } from './fs';

const MAX_NAME_UNITS = 255;
/** Rust records no longer path; a longer location can't be one of its. */
const MAX_LOCATION_UNITS = 4096;
const UNTITLED = 'Untitled.bp';

/** One entry from Rust, validated as `RecentFile`; null if anything is wrong. */
function toRecent(value: unknown): RecentFile | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const { id, name, location, openedAt } = value as Record<string, unknown>;
  const valid =
    typeof id === 'string' &&
    RECENT_ID_PATTERN.test(id) &&
    typeof openedAt === 'number' &&
    Number.isFinite(new Date(openedAt).getTime()) &&
    typeof name === 'string' &&
    name.length <= MAX_NAME_UNITS &&
    typeof location === 'string' &&
    location.length <= MAX_LOCATION_UNITS;
  return valid ? Object.freeze({ id, name: cleanRecoveredName(name) ?? UNTITLED, location, openedAt }) : null;
}

/** The entries of a list from Rust; bad ones are dropped, and so are later duplicates of an id. */
function toList(cmd: string, value: unknown): readonly RecentFile[] {
  if (!Array.isArray(value)) {
    throw new PlatformFsError('io', `${cmd} returned no list`, typeof value);
  }
  const seen = new Set<string>();
  const entries: RecentFile[] = [];
  for (const item of value) {
    const entry = toRecent(item);
    if (entry !== null && !seen.has(entry.id)) {
      seen.add(entry.id);
      entries.push(entry);
    }
  }
  return Object.freeze(entries);
}

function isGrantDto(value: unknown): value is GrantDto {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const { id, name, path } = value as Record<string, unknown>;
  return Number.isSafeInteger(id) && typeof name === 'string' && typeof path === 'string';
}

const noSuchFile = () => new PlatformFsError('not_found', 'No such recent file');

/** The desktop adapter. `invoke` is injectable for tests. */
export function createTauriRecent(invoke: Invoke = coreInvoke): PlatformRecent {
  async function call<T>(cmd: string, args?: InvokeArgs): Promise<T> {
    try {
      return await invoke<T>(cmd, args);
    } catch (error) {
      throw toError(cmd, error);
    }
  }

  const list = async () => toList('recent_list', await call<unknown>('recent_list'));

  return {
    supported: true,

    list,

    async add(handle) {
      const grantId = grantIdOf(handle);
      if (grantId === undefined) {
        return list(); // not a handle of this adapter: nothing Rust could reopen
      }
      return toList('recent_add', await call<unknown>('recent_add', { grantId }));
    },

    async open(id) {
      if (!RECENT_ID_PATTERN.test(id)) {
        throw noSuchFile();
      }
      const dto = await call<unknown>('recent_open', { id });
      if (!isGrantDto(dto)) {
        throw new PlatformFsError('io', 'recent_open returned no file', typeof dto);
      }
      return toHandle(dto);
    },

    async remove(id) {
      return toList('recent_remove', await call<unknown>('recent_remove', { id }));
    },

    async clear() {
      await call<null>('recent_clear');
    },
  };
}
