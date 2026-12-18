import type { Page } from '@playwright/test';
import type { TestBinding } from './hooks';

/** A shortcut as the keymap writes it (`Ctrl+Mod+Alt+Shift+Key`, ADR 0020 §1). */
export type Keys = TestBinding['keys'];

/** The OS whose modifier `Mod` stands for: Cmd (`Meta`) on macOS, Ctrl elsewhere. */
export type KeysOs = 'mac' | 'windows' | 'linux';

/**
 * The key combination `page.keyboard.press` takes for `keys` on `os`, on a US layout. `Keys` names keys after
 * `KeyboardEvent.code`, as Playwright does, except letters and digits: `S` is `KeyS` and `1` is `Digit1`, so the event
 * carries the code the matcher reads with Alt and for digits (ADR 0020 §4).
 */
export function playwrightKeys(keys: Keys, os: KeysOs): string {
  const parts = keys.split('+');
  const key = parts.pop() as string;
  const modifiers = parts.map((part) => {
    if (part === 'Mod') {
      return os === 'mac' ? 'Meta' : 'Control';
    }
    return part === 'Ctrl' ? 'Control' : part; // Alt and Shift have the same names
  });
  const code = /^[A-Z]$/.test(key) ? `Key${key}` : /^[0-9]$/.test(key) ? `Digit${key}` : key;
  return [...modifiers, code].join('+');
}

/** Presses `keys` with the real keyboard, modifiers held around the key (#62 `pressShortcut`, ADR 0020 "Tests"). */
export const pressKeys = (page: Page, keys: Keys, os: KeysOs): Promise<void> =>
  page.keyboard.press(playwrightKeys(keys, os));
