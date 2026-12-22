/**
 * Recent files (ADR 0022 §1). Adapters: `@bp/platform/web` (handles kept in IndexedDB) and `@bp/platform/tauri` (paths
 * kept by Rust, ADR 0022 §8). Failures reject with `PlatformFsError`.
 */
import type { FileHandle } from './fs';

/** At most this many entries; the oldest drops off. */
export const RECENT_LIMIT = 10;

/** What an entry's id looks like. Made by the adapter; anything else is refused. */
export const RECENT_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

/** One entry, newest first in every list. Names are cleaned by the adapter; nothing here is trusted by Rust. */
export interface RecentFile {
  /** Opaque, made by the adapter (web: `randomUUID`; desktop: Rust). Matches `RECENT_ID_PATTERN`. */
  readonly id: string;
  /** Base name, 'Landing.bp'. */
  readonly name: string;
  /** Desktop only: the parent folder's path, for display only (like `FileHandle.path`); absent on web. */
  readonly location?: string;
  /** `Date.now()` when last recorded. */
  readonly openedAt: number;
}

export interface PlatformRecent {
  /** False where nothing can ever be listed (a browser without File System Access): the empty row gets its hint. */
  readonly supported: boolean;
  /** The stored list. Resolves [] where the build can't keep one (no IndexedDB, no app data folder). */
  list(): Promise<readonly RecentFile[]>;
  /**
   * Records a handle this platform's `fs` gave out, moving it to the top. A handle that can't be reopened later (a web
   * download-only handle) is ignored. Resolves the new list; a recorded handle's entry is first in it (`ui` takes it as
   * the current document's entry). A file the store can't keep (desktop: a path Rust won't store) rejects
   * `unsupported`, so no other entry is taken for it.
   */
  add(handle: FileHandle): Promise<readonly RecentFile[]>;
  /**
   * A handle `fs.readFile` accepts. Needs the caller's user activation on the web (read permission prompt), so call it
   * with no `await` before it. null = the user declined; `not_found` = unknown id or the file is gone.
   */
  open(id: string): Promise<FileHandle | null>;
  remove(id: string): Promise<readonly RecentFile[]>;
  clear(): Promise<void>;
}
