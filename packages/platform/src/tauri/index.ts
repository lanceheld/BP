import type { Platform } from '../platform';
import { createTauriFs, type Invoke } from './fs';
import { createTauriWindow } from './window';

export { createTauriFs, GRANT_HEADER, type Invoke } from './fs';
export { createTauriWindow, type CreateChannel } from './window';

/** The desktop platform. `invoke` is injectable for tests. */
export function createTauriPlatform(invoke?: Invoke): Platform {
  return { kind: 'tauri', fs: createTauriFs(invoke), window: createTauriWindow(invoke), menuBar: null };
}
