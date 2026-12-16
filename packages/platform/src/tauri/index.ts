import type { Platform } from '../platform';
import { createTauriFs, type Invoke } from './fs';
import { createTauriMenuBar } from './menu';
import { createTauriWindow } from './window';

export { createTauriFs, GRANT_HEADER, type Invoke } from './fs';
export { createTauriMenuBar, type CreateMenuChannel } from './menu';
export { createTauriWindow, type CreateChannel } from './window';

/** The desktop platform. `invoke` is injectable for tests. */
export function createTauriPlatform(invoke?: Invoke): Platform {
  return {
    kind: 'tauri',
    fs: createTauriFs(invoke),
    window: createTauriWindow(invoke),
    menuBar: createTauriMenuBar(invoke),
  };
}
