/**
 * File access contract (ADR 0013 §1). Adapters: `@bp/platform/tauri` and `@bp/platform/web`.
 */

/**
 * Largest file an adapter reads or writes (1 GiB); over it is `too_large`. Equal to `io`'s
 * `DEFAULT_LIMITS.maxFileBytes`, which `platform` can't import (a `ui` test compares them).
 */
export const MAX_FILE_BYTES = 1024 * 1024 * 1024;

/** A dialog filter. `extensions` have no dot: `['bp']`. */
export interface FileType {
  description: string;
  extensions: readonly string[];
}

export interface OpenFileOptions {
  accept: readonly FileType[];
}

export interface SaveFileOptions {
  suggestedName: string;
  accept: readonly FileType[];
}

/** Opaque and frozen. Only the adapter that created a handle can use it. */
export interface FileHandle {
  /** Base name for the title bar, e.g. "Landing.bp". */
  readonly name: string;
  /** Absolute path, for display only (Tauri); absent on web. Never trusted by Rust. */
  readonly path?: string;
}

/**
 * The bytes to save, or a function that produces them. Adapters call the function only after
 * the target is chosen (and, on web, write permission is granted), so serializing a large
 * document never delays the dialog or uses up the user activation the browser requires, and
 * a cancelled Save As does no work. If it rejects, `saveFile` rejects with that same error
 * and nothing is written.
 */
export type SaveData = Uint8Array | (() => Promise<Uint8Array>);

export interface PlatformFs {
  /** Shows the Open dialog. `null` means the user cancelled. Call `readFile` next. */
  openFile(opts: OpenFileOptions): Promise<FileHandle | null>;
  /**
   * Writes `data` atomically. With a handle, writes to it and returns the same handle. With
   * `null` (Save As), shows the Save dialog: `null` on cancel (nothing written, `data` never
   * called), otherwise a new handle. The old handle stays valid.
   */
  saveFile(handle: FileHandle | null, data: SaveData, opts: SaveFileOptions): Promise<FileHandle | null>;
  readFile(handle: FileHandle): Promise<Uint8Array>;
  /**
   * True when saving to `handle` (`null`: Save As) downloads a copy instead of writing the file. For wording only
   * (ADR 0015 §5); never throws, so an unknown handle is `false`.
   */
  savesByDownload(handle: FileHandle | null): boolean;
}

export type PlatformFsErrorCode =
  /** Handle unknown to this adapter or to Rust. */
  | 'not_granted'
  | 'not_found'
  | 'permission_denied'
  | 'no_space'
  | 'in_use'
  /** Over `MAX_FILE_BYTES`. */
  | 'too_large'
  /** This build can't do it. */
  | 'unsupported'
  /** Anything else; `detail` has the OS message. */
  | 'io';

const CODES: ReadonlySet<string> = new Set<PlatformFsErrorCode>([
  'not_granted',
  'not_found',
  'permission_denied',
  'no_space',
  'in_use',
  'too_large',
  'unsupported',
  'io',
]);

export function isPlatformFsErrorCode(value: unknown): value is PlatformFsErrorCode {
  return typeof value === 'string' && CODES.has(value);
}

/**
 * Every `PlatformFs` failure. `code` is the stable contract; `message` is short English for
 * logs (8c maps codes to UI text). Cancel is never an error: it resolves `null`.
 */
export class PlatformFsError extends Error {
  override readonly name = 'PlatformFsError';
  readonly code: PlatformFsErrorCode;
  declare readonly detail?: string;

  constructor(code: PlatformFsErrorCode, message: string = code, detail?: string, options?: ErrorOptions) {
    super(message, options);
    this.code = code;
    if (detail !== undefined) {
      this.detail = detail;
    }
  }
}

/** Throws `too_large` over `MAX_FILE_BYTES`. */
export function checkSize(byteLength: number): void {
  if (byteLength > MAX_FILE_BYTES) {
    throw new PlatformFsError('too_large', 'File is over the size limit', `${byteLength} > ${MAX_FILE_BYTES} bytes`);
  }
}
