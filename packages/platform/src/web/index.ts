import type { Platform } from '../platform';
import { createWebFs, type WebFsEnv } from './fs';

export { createWebFs, type WebFsEnv } from './fs';

/** The browser platform. `env` is injectable for tests. */
export function createWebPlatform(env?: WebFsEnv): Platform {
  return { kind: 'web', fs: createWebFs(env) };
}
