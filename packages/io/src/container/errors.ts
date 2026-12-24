import type { LoadError, ResourceId } from '@bp/model';
import type { BpLimits } from './limits';

/** Stable error codes of `readBp` / `writeBp` (ADR 0012 §7). Messages may change; codes don't. */
export type BpFormatErrorCode =
  | 'not_a_bp_file'
  | 'corrupt'
  | 'newer_version'
  | 'too_large'
  | 'unexpected_entry'
  | 'duplicate_entry'
  | 'unsupported_compression'
  | 'missing_resource'
  | 'unsupported_resource'
  | 'resource_mismatch'
  | 'invalid_document'
  /** From the worker reader in `@bp/ui`, never from `readBp`: not a property of the file (#81). */
  | 'read_aborted';

export interface BpFormatErrorDetail {
  /** Entry name, bounded with `boundEntryName`. */
  entry?: string;
  limit?: keyof BpLimits;
  actual?: number;
  max?: number;
  versionOf?: 'format' | 'schema';
  found?: number;
  supported?: number;
  resourceId?: ResourceId;
  /** `invalid_document` only. */
  loadError?: LoadError;
  /** `read_aborted` only. A timeout also sets `actual` and `max`, in ms. */
  aborted?: 'timeout' | 'worker_error';
}

const DAMAGED = "This file is damaged and can't be opened.";

/** Draft user-facing messages (the Tech Writer reviews them in 8c). */
export const BP_ERROR_MESSAGES: Readonly<Record<BpFormatErrorCode, string>> = Object.freeze({
  not_a_bp_file: "This isn't a Blank Page file.",
  corrupt: DAMAGED,
  newer_version: 'This file was made with a newer version of Blank Page. Update Blank Page to open it.',
  too_large: 'This file is too large to open.',
  unexpected_entry: DAMAGED,
  duplicate_entry: DAMAGED,
  unsupported_compression: DAMAGED,
  missing_resource: DAMAGED,
  unsupported_resource: DAMAGED,
  resource_mismatch: DAMAGED,
  invalid_document: DAMAGED,
  read_aborted: "Blank Page couldn't finish opening this file. It may be too large or too complex.",
});

/** The only error `readBp` and `writeBp` reject with. */
export class BpFormatError extends Error {
  override readonly name = 'BpFormatError';

  constructor(
    readonly code: BpFormatErrorCode,
    message: string = BP_ERROR_MESSAGES[code],
    readonly detail: BpFormatErrorDetail = {},
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/** Shorthand: an error with the default message for `code`. */
export function bpError(code: BpFormatErrorCode, detail: BpFormatErrorDetail = {}, cause?: unknown): BpFormatError {
  return new BpFormatError(code, BP_ERROR_MESSAGES[code], detail, cause === undefined ? undefined : { cause });
}

const MAX_ENTRY_CHARS = 80; // longer than any valid name (`resources/` + 64 hex = 74)
// oxlint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g;

/**
 * An entry name safe to show or log (ADR 0002 "Bounded errors"): at most 80 characters plus '…', with control
 * characters (C0, DEL, C1, U+2028/2029) written as `\uXXXX`.
 */
export function boundEntryName(name: string): string {
  const chars = Array.from(name);
  const cut = chars.length > MAX_ENTRY_CHARS ? chars.slice(0, MAX_ENTRY_CHARS).join('') + '…' : name;
  return cut.replace(CONTROL_CHARS, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}
