import type { Keys } from '@bp/platform';
import type { OsId } from '../shell/platform';
import { bindings, type KeyContext } from './keymap';
import type { KeyDispatch } from './shortcut-listener';

export type { KeyDispatch, KeyOutcome } from './shortcut-listener';

/** One binding as the hook reports it. */
export interface TestBinding {
  id: string;
  keys: Keys;
  primary: boolean;
  repeat: boolean;
  context: KeyContext;
}

/** `window.__bpTest.keymap` (ADR 0020 §7). Only built into the `e2e` mode. */
export interface BpTestKeymapHooks {
  /** Every binding of the page's OS (after `?os=`), primary and extra keys, in file order. */
  bindings(): TestBinding[];
  /** What the listener resolved since the last clear, oldest first. */
  log(): KeyDispatch[];
  clear(): void;
}

let current: { token: object; hooks: BpTestKeymapHooks } | null = null;

/**
 * Makes the hooks report this OS's bindings and start a fresh log. Returns `record`, for the listener's `onDispatch`,
 * and `unregister`, which undoes it.
 */
export function registerKeymap(os: OsId): { record(dispatch: KeyDispatch): void; unregister(): void } {
  const token = {};
  let entries: KeyDispatch[] = [];
  current = {
    token,
    hooks: {
      bindings: () =>
        bindings(os).map(({ id, keys, primary, repeat, context }) => ({ id, keys, primary, repeat, context })),
      log: () => entries.map((entry) => ({ ...entry })),
      clear() {
        entries = [];
      },
    },
  };
  return {
    record(dispatch) {
      entries.push({ ...dispatch });
    },
    unregister() {
      if (current?.token === token) {
        current = null;
      }
    },
  };
}

/** Throws until `App` has registered the keymap. */
export function keymapHooks(): BpTestKeymapHooks {
  if (current === null) {
    throw new Error('the keymap is not ready');
  }
  return current.hooks;
}
