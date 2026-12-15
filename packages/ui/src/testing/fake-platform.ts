import { PlatformFsError, type Platform, type PlatformFs } from '@bp/platform';

/**
 * A `Platform` for ui tests, so they depend on the interface rather than on an adapter
 * (`@bp/platform/tauri` and `/web` may only be imported by the apps; ADR 0013 §4). Every fs
 * method rejects `unsupported` unless overridden, and saves are in place, not downloads.
 */
export function createFakePlatform(fs: Partial<PlatformFs> = {}): Platform {
  const unsupported = () => Promise.reject(new PlatformFsError('unsupported', 'fake platform'));
  return {
    kind: 'web',
    fs: { openFile: unsupported, saveFile: unsupported, readFile: unsupported, savesByDownload: () => false, ...fs },
  };
}
