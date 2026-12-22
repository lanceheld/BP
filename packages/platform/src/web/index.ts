import type { Platform } from '../platform';
import { createWebFs, type WebFsEnv } from './fs';
import { hasPickers, type FsaPickers } from './fsa';
import { browserRecentEnv, createWebRecent, type WebRecentEnv } from './recent';
import { createWebRecovery, type WebRecoveryEnv } from './recovery';
import { createWebWindow } from './window';

export { createWebFs, type WebFsEnv } from './fs';
export { createWebRecent, type WebRecentEnv } from './recent';
export { createWebRecovery, type WebRecoveryEnv } from './recovery';
export { createWebWindow } from './window';

/** The browser platform. `env`, `recoveryEnv` and `recentEnv` are injectable for tests. */
export function createWebPlatform(env?: WebFsEnv, recoveryEnv?: WebRecoveryEnv, recentEnv?: WebRecentEnv): Platform {
  return {
    kind: 'web',
    fs: createWebFs(env),
    window: createWebWindow(),
    recovery: createWebRecovery(recoveryEnv),
    // Recent files can be reopened only through handles the pickers gave out.
    recent: createWebRecent(
      recentEnv ?? { ...browserRecentEnv(), pickers: hasPickers((env ?? window) as Partial<FsaPickers>) },
    ),
    menuBar: null,
  };
}
