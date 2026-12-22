import type { PlatformRecovery } from '../recovery';

/** The desktop app keeps no recovery copies until 9b (ADR 0021): nothing is ever found, written or deleted. */
export function createTauriRecovery(): PlatformRecovery {
  return {
    claim: async () => null,
    write: async () => {},
    clear: async () => {},
  };
}
