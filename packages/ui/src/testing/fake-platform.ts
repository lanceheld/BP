import {
  PlatformFsError,
  type Platform,
  type PlatformFs,
  type PlatformMenuBar,
  type PlatformRecent,
  type PlatformRecovery,
  type PlatformWindow,
} from '@bp/platform';
import { createMemoryRecent } from './memory-recent';
import { createRecoveryStore } from './memory-recovery';

/**
 * A `Platform` for ui tests, so they depend on the interface rather than on an adapter
 * (`@bp/platform/tauri` and `/web` may only be imported by the apps; ADR 0013 §4). Every fs
 * method rejects `unsupported` unless overridden, and saves are in place, not downloads. The window behaves as on web.
 */
export function createFakePlatform(
  fs: Partial<PlatformFs> = {},
  window: Partial<PlatformWindow> = {},
  menuBar: PlatformMenuBar | null = null,
  recovery: PlatformRecovery = createRecoveryStore().window().recovery,
  recent: PlatformRecent = createMemoryRecent().recent,
): Platform {
  const unsupported = () => Promise.reject(new PlatformFsError('unsupported', 'fake platform'));
  return {
    kind: 'web',
    fs: { openFile: unsupported, saveFile: unsupported, readFile: unsupported, savesByDownload: () => false, ...fs },
    window: { onCloseRequested: () => () => {}, close: async () => {}, ...window },
    recovery,
    recent,
    menuBar,
  };
}
