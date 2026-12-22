import type { Platform } from '../platform';
import { createTauriFs, type Invoke } from './fs';
import { createTauriMenuBar } from './menu';
import { createTauriRecent } from './recent';
import { createTauriRecovery } from './recovery';
import { createTauriWindow } from './window';

export { createTauriFs, GRANT_HEADER, type Invoke } from './fs';
export { createTauriMenuBar, type CreateMenuChannel } from './menu';
export { createTauriRecent } from './recent';
export { createTauriRecovery } from './recovery';
export { createTauriWindow, type CreateChannel } from './window';

/** The desktop platform. `invoke` is injectable for tests. */
export function createTauriPlatform(invoke?: Invoke): Platform {
  return {
    kind: 'tauri',
    fs: createTauriFs(invoke),
    window: createTauriWindow(invoke),
    recovery: createTauriRecovery(invoke),
    recent: createTauriRecent(invoke),
    menuBar: createTauriMenuBar(invoke),
  };
}
