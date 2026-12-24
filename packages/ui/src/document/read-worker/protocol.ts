// The messages between `worker-reader.ts` and the read worker (#81). Structured clone drops an error's class, so a
// failure crosses as its code and detail only. Never its message, stack or `cause`, which can hold attacker-chosen data.
import {
  BP_ERROR_MESSAGES,
  BpFormatError,
  type BpFormatErrorCode,
  type BpFormatErrorDetail,
  type ReadBpOptions,
  type ReadBpResult,
} from '@bp/io';

export interface ReadRequest {
  readonly bytes: Uint8Array;
  /** `readBp`'s options (tests only). */
  readonly options?: ReadBpOptions;
}

export interface WireError {
  readonly code: BpFormatErrorCode;
  readonly detail: BpFormatErrorDetail;
}

export type ReadReply =
  { readonly ok: true; readonly result: ReadBpResult } | { readonly ok: false; readonly error: WireError };

export function toWire(error: unknown): WireError {
  // `readBp` rejects only with `BpFormatError`; anything else is reported without what it carried.
  return error instanceof BpFormatError ? { code: error.code, detail: error.detail } : { code: 'corrupt', detail: {} };
}

export function fromWire({ code, detail }: WireError): BpFormatError {
  return new BpFormatError(code, BP_ERROR_MESSAGES[code], detail);
}
