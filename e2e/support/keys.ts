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

/** A key of the numeric keypad with at most one modifier, NumLock on. `Control` is the physical key on every OS. */
export type NumpadKeys = `${'' | 'Mod+' | 'Control+' | 'Alt+'}Numpad${number | 'Add' | 'Subtract'}`;

/**
 * Presses a keypad key. `+` and `-` use the real keyboard. Playwright types a keypad digit as with NumLock off (`End`
 * for Numpad1) unless Shift is held, so a digit is a keydown dispatched on the focused element instead: the app's
 * listener sees it, but the browser does nothing of its own for it.
 */
export async function pressNumpad(page: Page, keys: NumpadKeys, os: KeysOs): Promise<void> {
  const parts = keys.split('+');
  const code = parts.pop() as string;
  const [modifier] = parts.map((part) => (part === 'Mod' ? (os === 'mac' ? 'Meta' : 'Control') : part));
  const digit = /^Numpad([0-9])$/.exec(code)?.[1];
  if (digit === undefined) {
    await page.keyboard.press(modifier === undefined ? code : `${modifier}+${code}`);
    return;
  }
  await page.evaluate(
    (init) => {
      (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', init));
    },
    {
      key: digit,
      code,
      location: 3, // DOM_KEY_LOCATION_NUMPAD
      ctrlKey: modifier === 'Control',
      metaKey: modifier === 'Meta',
      altKey: modifier === 'Alt',
      bubbles: true,
      cancelable: true,
      composed: true,
    },
  );
}
