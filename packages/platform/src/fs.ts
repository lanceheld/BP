/**
 * File access contract (ADR 0013 §1). Adapters: `@bp/platform/tauri` and `@bp/platform/web`.
 */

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

export interface PlatformFs {
  /** Shows the Open dialog. `null` means the user cancelled. Call `readFile` next. */
  openFile(opts: OpenFileOptions): Promise<FileHandle | null>;
  /**
   * Writes `data` atomically. With a handle, writes to it and returns the same handle. With
   * `null` (Save As), shows the Save dialog: `null` on cancel (nothing written), otherwise a
   * new handle. The old handle stays valid.
   */
  saveFile(handle: FileHandle | null, data: Uint8Array, opts: SaveFileOptions): Promise<FileHandle | null>;
  readFile(handle: FileHandle): Promise<Uint8Array>;
}

export type PlatformFsErrorCode =
  /** Handle unknown to this adapter or to Rust. */
  | 'not_granted'
  | 'not_found'
  | 'permission_denied'
  | 'no_space'
  | 'in_use'
  /** Over the file size limit (1 GiB). */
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
