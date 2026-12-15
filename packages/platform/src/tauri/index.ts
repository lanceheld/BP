import type { Platform } from '../platform';
import { createTauriFs, type Invoke } from './fs';

export { createTauriFs, GRANT_HEADER, type Invoke } from './fs';

/** The desktop platform. `invoke` is injectable for tests. */
export function createTauriPlatform(invoke?: Invoke): Platform {
  return { kind: 'tauri', fs: createTauriFs(invoke) };
}
