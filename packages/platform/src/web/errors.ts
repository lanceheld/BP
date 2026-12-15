import { MAX_FILE_BYTES, PlatformFsError, type PlatformFsErrorCode } from '../fs';

/** `DOMException` names with a code of their own; every other failure is `io` (ADR 0014 §5). */
const CODES: ReadonlyMap<string, PlatformFsErrorCode> = new Map([
  ['NotFoundError', 'not_found'],
  ['NotAllowedError', 'permission_denied'],
  ['SecurityError', 'permission_denied'],
  ['QuotaExceededError', 'no_space'],
  ['NoModificationAllowedError', 'in_use'],
]);

/** By `name`, not `instanceof`: the exception may come from another realm. */
function nameOf(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'name' in error && typeof error.name === 'string'
    ? error.name
    : undefined;
}

/** Means "cancelled" only when it comes from a picker; a write that aborts has failed. */
export function isAbortError(error: unknown): boolean {
  return nameOf(error) === 'AbortError';
}

/** A browser failure as a `PlatformFsError`. `message` says what was being done. */
export function toFsError(error: unknown, message: string): PlatformFsError {
  if (error instanceof PlatformFsError) {
    return error;
  }
  const name = nameOf(error);
  const detail =
    name === undefined ? String(error) : `${name}: ${String((error as { message?: unknown }).message ?? '')}`;
  return new PlatformFsError(CODES.get(name ?? '') ?? 'io', message, detail, { cause: error });
}

/** Throws `too_large` over `MAX_FILE_BYTES`. */
export function checkSize(byteLength: number): void {
  if (byteLength > MAX_FILE_BYTES) {
    throw new PlatformFsError('too_large', 'File is over the size limit', `${byteLength} > ${MAX_FILE_BYTES} bytes`);
  }
}
