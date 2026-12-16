import type { PlatformWindow } from '../window';

/** A page can't hold its tab open or close it; `beforeunload` is the protection there (ADR 0015 §6). */
export function createWebWindow(): PlatformWindow {
  return {
    onCloseRequested: () => () => {},
    close: async () => {},
  };
}
