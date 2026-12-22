// Only this folder imports `@tauri-apps/api` (enforced by .oxlintrc.json). ADR 0013 §3.
import { invoke as coreInvoke, type InvokeArgs, type InvokeOptions } from '@tauri-apps/api/core';
import {
  isPlatformFsErrorCode,
  PlatformFsError,
  type FileHandle,
  type FileType,
  type PlatformFs,
  type SaveData,
} from '../fs';

/** `invoke` from `@tauri-apps/api/core`; injectable for tests. */
export type Invoke = typeof coreInvoke;

/** What `fs_open_dialog`, `fs_save_dialog` and `recent_open` return for a granted file. */
export interface GrantDto {
  id: number;
  name: string;
  path: string;
}

/** Header carrying the grant id for `fs_write`, whose body is the raw file bytes. */
export const GRANT_HEADER = 'bp-grant-id';

/** Grant ids for handles this adapter created. Anything else is `not_granted`. */
const grants = new WeakMap<FileHandle, number>();

/** A handle for a grant Rust made. Exported for `tauri/recent.ts` only (not from `tauri/index.ts`). */
export function toHandle(dto: GrantDto): FileHandle {
  const handle: FileHandle = Object.freeze({ name: dto.name, path: dto.path });
  grants.set(handle, dto.id);
  return handle;
}

/** The grant id of a handle this adapter created, else undefined. For `tauri/recent.ts` only. */
export const grantIdOf = (handle: FileHandle): number | undefined => grants.get(handle);

function grantOf(handle: FileHandle): number {
  const id = grantIdOf(handle);
  if (id === undefined) {
    throw new PlatformFsError('not_granted', 'File handle was not created by this adapter');
  }
  return id;
}

function toAccept(accept: readonly FileType[]): FileType[] {
  return accept.map((t) => ({ description: t.description, extensions: [...t.extensions] }));
}

/** Rebuilds `PlatformFsError` from Rust's `{ code, message, detail? }`; anything else is `io`. */
export function toError(cmd: string, error: unknown): PlatformFsError {
  if (typeof error === 'object' && error !== null && 'code' in error && isPlatformFsErrorCode(error.code)) {
    const message = 'message' in error && typeof error.message === 'string' ? error.message : error.code;
    const detail = 'detail' in error && typeof error.detail === 'string' ? error.detail : undefined;
    return new PlatformFsError(error.code, message, detail, { cause: error });
  }
  const detail = error instanceof Error ? error.message : String(error);
  return new PlatformFsError('io', `${cmd} failed`, detail, { cause: error });
}

/** A command that returns a raw `Response` (`cmd`) gives an `ArrayBuffer`. */
export function toBytes(value: unknown, cmd = 'fs_read'): Uint8Array {
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  }
  if (Array.isArray(value) && value.every((b) => typeof b === 'number')) {
    return Uint8Array.from(value);
  }
  throw new PlatformFsError('io', `${cmd} returned no bytes`, typeof value);
}

export function createTauriFs(invoke: Invoke = coreInvoke): PlatformFs {
  async function call<T>(cmd: string, args: InvokeArgs, options?: InvokeOptions): Promise<T> {
    try {
      return await invoke<T>(cmd, args, options);
    } catch (error) {
      throw toError(cmd, error);
    }
  }

  /** Produces the bytes only now that the target is known; a thunk's rejection passes through. */
  const write = async (id: number, data: SaveData) => {
    const bytes = typeof data === 'function' ? await data() : data;
    await call<null>('fs_write', bytes, { headers: { [GRANT_HEADER]: String(id) } });
  };

  return {
    async openFile(opts) {
      const dto = await call<GrantDto | null>('fs_open_dialog', { accept: toAccept(opts.accept) });
      return dto ? toHandle(dto) : null;
    },

    async saveFile(handle, data, opts) {
      if (handle) {
        await write(grantOf(handle), data);
        return handle;
      }
      const dto = await call<GrantDto | null>('fs_save_dialog', {
        suggestedName: opts.suggestedName,
        accept: toAccept(opts.accept),
      });
      if (!dto) {
        return null;
      }
      await write(dto.id, data);
      return toHandle(dto);
    },

    async readFile(handle) {
      const id = grantOf(handle);
      return toBytes(await call<unknown>('fs_read', { id }));
    },

    savesByDownload: () => false,
  };
}
