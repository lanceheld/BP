import type { Platform } from '../platform';
import { createWebFs, type WebFsEnv } from './fs';
import { createWebRecovery, type WebRecoveryEnv } from './recovery';
import { createWebWindow } from './window';

export { createWebFs, type WebFsEnv } from './fs';
export { createWebRecovery, type WebRecoveryEnv } from './recovery';
export { createWebWindow } from './window';

/** The browser platform. `env` and `recoveryEnv` are injectable for tests. */
export function createWebPlatform(env?: WebFsEnv, recoveryEnv?: WebRecoveryEnv): Platform {
  return {
    kind: 'web',
    fs: createWebFs(env),
    window: createWebWindow(),
    recovery: createWebRecovery(recoveryEnv),
    menuBar: null,
  };
}
