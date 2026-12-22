/**
 * Recovery copies of unsaved work (ADR 0021). Adapters: `@bp/platform/web` (IndexedDB) and `@bp/platform/tauri` (files
 * kept by Rust). Failures reject with `PlatformFsError`.
 */

/** One recovery copy: a whole `.bp` file plus what the prompt shows. Untrusted when read back. */
export interface RecoveryCopy {
  /** `.bp` container bytes (`writeBp`). */
  readonly bytes: Uint8Array;
  /** The document's file name when written ('Landing.bp'); null = never saved. */
  readonly name: string | null;
  /** `Date.now()` when written. */
  readonly savedAt: number;
}

/** A copy left by a window that is gone, reserved for this window until it decides. */
export interface ClaimedRecovery {
  readonly copy: RecoveryCopy;
  /** Restore: the claimed copy becomes this window's own copy, so the next write replaces it and clear() deletes it. */
  adopt(): void;
  /** Discard, or a damaged copy: delete it. */
  remove(): Promise<void>;
  /** Leave it for a later launch (made by a newer version). */
  release(): void;
}

export interface PlatformRecovery {
  /** The newest copy no running window owns, reserved for this window; null if none. Once per window, before write(). */
  claim(): Promise<ClaimedRecovery | null>;
  /** Writes this window's own copy, replacing the previous one. */
  write(copy: RecoveryCopy): Promise<void>;
  /** Deletes this window's own copy, if any. */
  clear(): Promise<void>;
}
