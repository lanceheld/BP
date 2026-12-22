import { PlatformFsError, type FileType, type SaveData, checkSize } from '../fs';
import { isAbortError, toFsError } from './errors';

// The parts of the File System Access API that TypeScript 5.9's lib.dom lacks.
interface PermissionDescriptor {
  mode: 'read' | 'readwrite';
}
export interface FsaFileHandle extends Pick<FileSystemFileHandle, 'name' | 'getFile' | 'createWritable'> {
  readonly kind?: 'file';
  /** Same file on disk (ADR 0022 §2): recent files are deduplicated by it. */
  isSameEntry(other: FsaFileHandle): Promise<boolean>;
  queryPermission(descriptor: PermissionDescriptor): Promise<PermissionState>;
  requestPermission(descriptor: PermissionDescriptor): Promise<PermissionState>;
}
interface PickerOptions {
  id: string;
  types: { description: string; accept: Record<string, string[]> }[];
}
export interface FsaPickers {
  showOpenFilePicker(options: PickerOptions & { multiple: false }): Promise<FsaFileHandle[]>;
  showSaveFilePicker(options: PickerOptions & { suggestedName: string }): Promise<FsaFileHandle>;
}

/** Also the type of downloads, so no browser treats a `.bp` file as a zip. */
export const FILE_MIME = 'application/octet-stream';

/** Both pickers or nothing: they are missing in Firefox, Safari and on insecure origins. */
export function hasPickers(env: Partial<FsaPickers>): env is FsaPickers {
  return typeof env.showOpenFilePicker === 'function' && typeof env.showSaveFilePicker === 'function';
}

function pickerOptions(accept: readonly FileType[]): PickerOptions {
  return {
    id: 'bp-document',
    types: accept.map((type) => ({
      description: type.description,
      accept: { [FILE_MIME]: type.extensions.map((ext) => `.${ext}`) },
    })),
  };
}

/** `null` when the user cancels: the only place where an `AbortError` isn't a failure. */
async function pick<T>(show: () => Promise<T>, message: string): Promise<T | null> {
  try {
    return await show();
  } catch (error) {
    if (isAbortError(error)) {
      return null;
    }
    throw toFsError(error, message);
  }
}

// The picker calls below run synchronously: they need the caller's user activation.

export async function pickOpen(env: FsaPickers, accept: readonly FileType[]): Promise<FsaFileHandle | null> {
  const options = { ...pickerOptions(accept), multiple: false as const };
  const handles = await pick(() => env.showOpenFilePicker(options), 'Could not show the Open dialog');
  return handles?.[0] ?? null;
}

export function pickSave(
  env: FsaPickers,
  suggestedName: string,
  accept: readonly FileType[],
): Promise<FsaFileHandle | null> {
  const options = { ...pickerOptions(accept), suggestedName };
  return pick(() => env.showSaveFilePicker(options), 'Could not show the Save dialog');
}

/** Asks for write access if needed. A refusal is an error: the user asked to save and nothing was saved. */
export async function ensureWritable(handle: FsaFileHandle): Promise<void> {
  const mode = { mode: 'readwrite' } as const;
  let permission: PermissionState;
  try {
    permission = await handle.queryPermission(mode);
    if (permission !== 'granted') {
      permission = await handle.requestPermission(mode);
    }
  } catch (error) {
    throw toFsError(error, 'Could not ask for write access');
  }
  if (permission !== 'granted') {
    throw new PlatformFsError('permission_denied', 'Write access was not granted', permission);
  }
}

/**
 * Asks for read access if needed (reopening a recent file after a reload, ADR 0022 §2). False when the user declined or
 * dismissed the prompt; a throw (no user activation: `SecurityError`) is mapped as in ADR 0014 §5.
 */
export async function ensureReadable(handle: FsaFileHandle): Promise<boolean> {
  const mode = { mode: 'read' } as const;
  try {
    let permission = await handle.queryPermission(mode);
    if (permission !== 'granted') {
      permission = await handle.requestPermission(mode);
    }
    return permission === 'granted';
  } catch (error) {
    throw toFsError(error, 'Could not ask for read access');
  }
}

/** Produces the bytes; a rejection of the caller's function passes through as is. */
export async function resolveData(data: SaveData): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = typeof data === 'function' ? await data() : data;
  checkSize(bytes.byteLength);
  // lib.dom's sinks refuse views of a SharedArrayBuffer; nothing in BP creates one.
  return bytes as Uint8Array<ArrayBuffer>;
}

/** The browser writes to a temporary copy that replaces the file on `close()`. */
export async function writeHandle(handle: FsaFileHandle, bytes: Uint8Array<ArrayBuffer>): Promise<void> {
  let stream: FileSystemWritableFileStream | undefined;
  try {
    stream = await handle.createWritable();
    await stream.write(bytes);
    await stream.close();
  } catch (error) {
    try {
      await stream?.abort();
    } catch {
      // The first error is the one that matters.
    }
    throw toFsError(error, 'Could not write the file');
  }
}
