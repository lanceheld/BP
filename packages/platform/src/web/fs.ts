import { PlatformFsError, type FileHandle, type PlatformFs, checkSize } from '../fs';
import { toFsError } from './errors';
import { download, pickFile, type FallbackEnv } from './fallback';
import {
  ensureWritable,
  hasPickers,
  pickOpen,
  pickSave,
  resolveData,
  writeHandle,
  type FsaFileHandle,
  type FsaPickers,
} from './fsa';
import { sanitizeName } from '../name';

/** What the adapter uses of `window`; injectable for tests. */
export type WebFsEnv = FallbackEnv & Partial<FsaPickers>;

type Internal =
  | { readonly kind: 'fsa'; readonly handle: FsaFileHandle }
  /** Not tied to a file on disk: the opened File, then the last downloaded Blob. */
  | { readonly kind: 'detached'; readonly blob: Blob };

/** What is behind the handles this adapter created. Anything else is `not_granted`. */
const internals = new WeakMap<FileHandle, Internal>();

function toHandle(name: string, internal: Internal): FileHandle {
  const handle: FileHandle = Object.freeze({ name });
  internals.set(handle, internal);
  return handle;
}

function internalOf(handle: FileHandle): Internal {
  const internal = internals.get(handle);
  if (internal === undefined) {
    throw new PlatformFsError('not_granted', 'File handle was not created by this adapter');
  }
  return internal;
}

/** The browser's handle behind one of ours (ADR 0022 §2); null for a detached or foreign handle. Only for `web/`. */
export function fsaHandleOf(handle: FileHandle): FsaFileHandle | null {
  const internal = internals.get(handle);
  return internal?.kind === 'fsa' ? internal.handle : null;
}

/** One of our handles for a browser handle read back from storage (ADR 0022 §2). Only for `web/`. */
export function toFsaFileHandle(fsa: FsaFileHandle): FileHandle {
  return toHandle(fsa.name, { kind: 'fsa', handle: fsa });
}

/** File System Access where the browser has it, otherwise a file input and downloads (ADR 0014 §5). */
export function createWebFs(env: WebFsEnv = window): PlatformFs {
  return {
    async openFile({ accept }) {
      if (hasPickers(env)) {
        const handle = await pickOpen(env, accept);
        return handle && toHandle(handle.name, { kind: 'fsa', handle });
      }
      const file = await pickFile(env, accept);
      return file && toHandle(file.name, { kind: 'detached', blob: file });
    },

    async saveFile(handle, data, { suggestedName, accept }) {
      if (handle) {
        const internal = internalOf(handle);
        if (internal.kind === 'fsa') {
          await ensureWritable(internal.handle);
          await writeHandle(internal.handle, await resolveData(data));
        } else {
          const blob = download(env, await resolveData(data), sanitizeName(handle.name, accept));
          internals.set(handle, { kind: 'detached', blob });
        }
        return handle;
      }
      const name = sanitizeName(suggestedName, accept);
      if (hasPickers(env)) {
        const picked = await pickSave(env, name, accept);
        if (!picked) {
          return null;
        }
        await writeHandle(picked, await resolveData(data));
        return toHandle(picked.name, { kind: 'fsa', handle: picked });
      }
      return toHandle(name, { kind: 'detached', blob: download(env, await resolveData(data), name) });
    },

    async readFile(handle) {
      const internal = internalOf(handle);
      try {
        const blob = internal.kind === 'fsa' ? await internal.handle.getFile() : internal.blob;
        checkSize(blob.size);
        return new Uint8Array(await blob.arrayBuffer());
      } catch (error) {
        throw toFsError(error, 'Could not read the file');
      }
    },

    savesByDownload: (handle) => (handle === null ? !hasPickers(env) : internals.get(handle)?.kind === 'detached'),
  };
}
