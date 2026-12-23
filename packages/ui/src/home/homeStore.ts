// Whether the Home screen is showing (docs/ui/home-screen.md section 2). Per window, not saved. No React: commands,
// menus and the canvas's listeners read it as the Home screen itself does.

export interface HomeStore {
  /** True while Home is open. */
  getState(): boolean;
  /** Listeners run synchronously on every change. */
  subscribe(listener: () => void): () => void;
  show(): void;
  /** Back to the document behind, which is unchanged. */
  close(): void;
}

export function createHomeStore(initial = false): HomeStore {
  let open = initial;
  const listeners = new Set<() => void>();
  const set = (next: boolean): void => {
    if (next === open) {
      return;
    }
    open = next;
    for (const listener of [...listeners]) {
      listener();
    }
  };
  return {
    getState: () => open,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    show: () => set(true),
    close: () => set(false),
  };
}
