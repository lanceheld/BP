import type { Platform } from '../platform';
import { createWebFs, type WebFsEnv } from './fs';
import { createWebWindow } from './window';

export { createWebFs, type WebFsEnv } from './fs';
export { createWebWindow } from './window';

/** The browser platform. `env` is injectable for tests. */
export function createWebPlatform(env?: WebFsEnv): Platform {
  return { kind: 'web', fs: createWebFs(env), window: createWebWindow(), menuBar: null };
}
