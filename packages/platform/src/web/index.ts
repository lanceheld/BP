import { PlatformFsError, type PlatformFs } from '../fs';
import type { Platform } from '../platform';

/** Placeholder until 8c adds the File System Access API and the download fallback. */
function unsupported(): Promise<never> {
  return Promise.reject(new PlatformFsError('unsupported', 'File access is not available in the web build yet'));
}

export function createWebFs(): PlatformFs {
  return { openFile: unsupported, saveFile: unsupported, readFile: unsupported };
}

export function createWebPlatform(): Platform {
  return { kind: 'web', fs: createWebFs() };
}
