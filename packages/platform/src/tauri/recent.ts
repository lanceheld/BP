// Recent files on the desktop. Until slice 9c-2 adds Rust's store (ADR 0022 §8), the list is always empty and nothing
// is sent to Rust.
import { PlatformFsError } from '../fs';
import type { PlatformRecent, RecentFile } from '../recent';

const EMPTY: readonly RecentFile[] = Object.freeze([]);

/** The desktop adapter: lists nothing, ignores `add`, `remove` and `clear`, and has no entry to `open`. */
export function createTauriRecent(): PlatformRecent {
  return {
    supported: true,
    list: async () => EMPTY,
    add: async () => EMPTY,
    open: () => Promise.reject(new PlatformFsError('not_found', 'No such recent file')),
    remove: async () => EMPTY,
    clear: async () => {},
  };
}
