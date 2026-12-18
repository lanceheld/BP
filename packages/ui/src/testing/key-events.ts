import type { Key, Keys } from '@bp/platform';
import type { OsId } from '../shell/platform';

const SHIFTED_DIGITS = ')!@#$%^&*(';
/** [unshifted, shifted] on a US keyboard. */
const PUNCTUATION: Readonly<Partial<Record<Key, readonly [string, string]>>> = {
  Comma: [',', '<'],
  Period: ['.', '>'],
  Semicolon: [';', ':'],
  Quote: ["'", '"'],
  BracketLeft: ['[', '{'],
  BracketRight: [']', '}'],
  Minus: ['-', '_'],
  Equal: ['=', '+'],
};

/**
 * The keydown a US keyboard sends for `keys` on this OS, ignoring what Option does to `key` on macOS. Mod is Meta on
 * macOS and Control elsewhere.
 */
export function usKeyInit(keys: Keys, os: OsId): KeyboardEventInit {
  const parts = keys.split('+');
  const name = parts.pop() as Key;
  const shift = parts.includes('Shift');
  let key: string;
  let code: string;
  if (/^[A-Z]$/.test(name)) {
    key = shift ? name : name.toLowerCase();
    code = `Key${name}`;
  } else if (/^[0-9]$/.test(name)) {
    key = shift ? (SHIFTED_DIGITS[Number(name)] as string) : name;
    code = `Digit${name}`;
  } else if (PUNCTUATION[name] !== undefined) {
    key = PUNCTUATION[name][shift ? 1 : 0];
    code = name;
  } else if (name === 'Space') {
    key = ' ';
    code = 'Space';
  } else {
    key = name;
    code = name;
  }
  const mac = os === 'mac';
  return {
    key,
    code,
    metaKey: mac && parts.includes('Mod'),
    ctrlKey: mac ? parts.includes('Ctrl') : parts.includes('Mod'),
    altKey: parts.includes('Alt'),
    shiftKey: shift,
  };
}

/** A cancelable, bubbling keydown, as a browser dispatches it. */
export function keydown(init: KeyboardEventInit): KeyboardEvent {
  return new KeyboardEvent('keydown', { bubbles: true, cancelable: true, composed: true, ...init });
}
