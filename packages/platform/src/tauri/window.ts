// Rust holds a close until the page answers (ADR 0016 §1).
import { Channel, invoke as coreInvoke } from '@tauri-apps/api/core';
import type { PlatformWindow } from '../window';
import type { Invoke } from './fs';

/** Makes the channel on which Rust sends the ids of close requests; injectable for tests. */
export type CreateChannel = (onMessage: (id: number) => void) => unknown;

function logFailure(what: string, error: unknown): void {
  console.error(`Blank Page: ${what} failed.`, error instanceof Error ? error.message : String(error));
}

export function createTauriWindow(
  invoke: Invoke = coreInvoke,
  createChannel: CreateChannel = (onMessage) => new Channel<number>(onMessage),
): PlatformWindow {
  let listener: (() => Promise<void>) | null = null;
  let registered = false;

  async function answer(id: number): Promise<void> {
    if (listener === null) {
      return; // no answer: Rust offers to close without saving
    }
    try {
      await listener();
      await invoke('window_close_handled', { id });
    } catch (error) {
      logFailure('answering the close request', error);
    }
  }

  async function register(): Promise<void> {
    try {
      await invoke('window_guard_close', { onRequest: createChannel((id) => void answer(id)) });
    } catch (error) {
      logFailure('holding the window open', error); // closing the window won't ask
    }
  }

  return {
    onCloseRequested(next) {
      listener = next;
      // Once, for the life of the page: StrictMode's second effect only replaces the listener.
      if (!registered) {
        registered = true;
        void register();
      }
      return () => {
        if (listener === next) {
          listener = null;
        }
      };
    },

    async close() {
      await invoke('window_close');
    },
  };
}
