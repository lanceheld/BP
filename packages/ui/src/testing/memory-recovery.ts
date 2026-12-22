import type { ClaimedRecovery, PlatformRecovery, RecoveryCopy } from '@bp/platform';

/**
 * An in-memory `PlatformRecovery` with the web adapter's ownership rules: one copy per window, and a window only claims
 * a copy whose window is closed. `window()` is another tab of the same origin.
 */
export function createRecoveryStore() {
  const copies = new Map<number, RecoveryCopy>();
  /** Ids a running window owns or has claimed. */
  const locked = new Set<number>();
  let ids = 0;

  function window() {
    let own = ++ids;
    locked.add(own);
    const held = new Set<number>([own]);
    const unlock = (id: number): void => {
      held.delete(id);
      locked.delete(id);
    };
    const recovery = {
      async claim(): Promise<ClaimedRecovery | null> {
        const [found] = [...copies].filter(([id]) => !locked.has(id)).sort(([, a], [, b]) => b.savedAt - a.savedAt);
        if (found === undefined) {
          return null;
        }
        const [id, copy] = found;
        locked.add(id);
        held.add(id);
        return {
          copy,
          adopt() {
            unlock(own);
            own = id;
          },
          async remove() {
            copies.delete(id);
            unlock(id);
          },
          release: () => unlock(id),
        };
      },
      async write(copy: RecoveryCopy): Promise<void> {
        copies.set(own, copy);
      },
      async clear(): Promise<void> {
        copies.delete(own);
      },
    } satisfies PlatformRecovery;
    return { recovery, close: () => [...held].forEach(unlock) };
  }

  return {
    window,
    /** Every stored copy, oldest window first. */
    copies: (): RecoveryCopy[] => [...copies.values()],
    /** A copy left by a window that is gone. */
    leave(copy: RecoveryCopy): void {
      copies.set(++ids, copy);
    },
  };
}
