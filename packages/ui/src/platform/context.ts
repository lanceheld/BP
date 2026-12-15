import type { Platform } from '@bp/platform';
import { createContext, useContext } from 'react';

/** The platform the app was started with (ADR 0013 §4). `<App platform>` provides it. */
export const PlatformContext = createContext<Platform | null>(null);

/** The injected platform. Throws outside `<App>` (or a `PlatformContext` provider). */
export function usePlatform(): Platform {
  const platform = useContext(PlatformContext);
  if (!platform) {
    throw new Error('usePlatform() needs a platform: render inside <App platform={...}>');
  }
  return platform;
}
