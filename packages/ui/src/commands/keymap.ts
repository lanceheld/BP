// The keymap as data, one matcher (ADR 0020 §1, §4). No React, no DOM beyond the event type.
import type { Key, Keys } from '@bp/platform';
import type { OsId } from '../shell/platform';
import { APP_COMMANDS, type AppCommandId } from './app-commands';
import macKeymap from './keymap.mac.json';
import winKeymap from './keymap.win.json';

/** macOS has its own file; Windows and Linux share `win`. */
export type KeymapGroup = 'mac' | 'win';
/**
 * Where a key applies. Only `app` in 12a. The slice that adds text editing (#23) decides whether a key bound in `app`
 * may be bound again in another context (ADR 0020 §1).
 */
export type KeyContext = 'app';
export type KeymapEntry =
  Keys | { readonly keys: readonly [Keys, ...Keys[]]; readonly repeat?: true; readonly context?: KeyContext };

export interface Binding {
  readonly id: AppCommandId;
  readonly keys: Keys;
  /** The first key of its entry: the one `shortcutFor` returns and menus show. */
  readonly primary: boolean;
  /** A held key runs the command on every repeat. */
  readonly repeat: boolean;
  readonly context: KeyContext;
}

export type ShortcutEvent = Pick<
  KeyboardEvent,
  'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'getModifierState'
>;

/** Commands that one OS has and the other doesn't: the only difference in the set of bound commands. */
export const OS_ONLY: { readonly mac: readonly AppCommandId[]; readonly win: readonly AppCommandId[] } = {
  mac: ['window.recordPreview'],
  win: ['help.docs'],
};

/** Every `Key`, so that adding one to `@bp/platform` doesn't compile until it is listed here. */
export const KEY_NAMES: Readonly<Record<Key, true>> = {
  A: true,
  B: true,
  C: true,
  D: true,
  E: true,
  F: true,
  G: true,
  H: true,
  I: true,
  J: true,
  K: true,
  L: true,
  M: true,
  N: true,
  O: true,
  P: true,
  Q: true,
  R: true,
  S: true,
  T: true,
  U: true,
  V: true,
  W: true,
  X: true,
  Y: true,
  Z: true,
  0: true,
  1: true,
  2: true,
  3: true,
  4: true,
  5: true,
  6: true,
  7: true,
  8: true,
  9: true,
  F1: true,
  F2: true,
  F3: true,
  F4: true,
  F5: true,
  F6: true,
  F7: true,
  F8: true,
  F9: true,
  F10: true,
  F11: true,
  F12: true,
  Comma: true,
  Period: true,
  Equal: true,
  Minus: true,
  Quote: true,
  Semicolon: true,
  BracketLeft: true,
  BracketRight: true,
  ArrowUp: true,
  ArrowDown: true,
  ArrowLeft: true,
  ArrowRight: true,
  Backspace: true,
  Delete: true,
  Enter: true,
  Escape: true,
  Space: true,
  Tab: true,
};

const KEYS_PATTERN = new RegExp(`^(Ctrl\\+)?(Mod\\+)?(Alt\\+)?(Shift\\+)?(${Object.keys(KEY_NAMES).join('|')})$`);
const CONTEXTS: ReadonlySet<string> = new Set<KeyContext>(['app']);
const ENTRY_FIELDS: ReadonlySet<string> = new Set(['keys', 'repeat', 'context']);

/** Every problem `parseKeymap` found, one per line. */
export class KeymapError extends Error {
  readonly problems: readonly string[];

  constructor(group: KeymapGroup, problems: readonly string[]) {
    super(`keymap.${group}.json is invalid:\n${problems.map((p) => `- ${p}`).join('\n')}`);
    this.name = 'KeymapError';
    this.problems = problems;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Validates one keymap file and returns its bindings in file order, each entry's primary key first. Throws one
 * `KeymapError` that lists every problem: an unknown command, `app.exit`, a value of another shape, a key that isn't a
 * canonical `Keys`, `Ctrl+` in `win`, and the same keys twice in a context.
 */
export function parseKeymap(raw: unknown, group: KeymapGroup): readonly Binding[] {
  if (!isRecord(raw)) {
    throw new KeymapError(group, ['the file is not one object keyed by command id']);
  }
  const problems: string[] = [];
  const list: Binding[] = [];
  const seen = new Map<string, AppCommandId>();
  for (const [property, value] of Object.entries(raw)) {
    if (!Object.hasOwn(APP_COMMANDS, property)) {
      problems.push(`"${property}" is not a command`);
      continue;
    }
    const id = property as AppCommandId;
    if (id === 'app.exit') {
      problems.push('"app.exit" is never bound: on the web it would clear the document');
      continue;
    }
    let keys: unknown[];
    let repeat = false;
    let context: KeyContext = 'app';
    if (typeof value === 'string') {
      keys = [value];
    } else if (isRecord(value)) {
      const extra = Object.keys(value).filter((field) => !ENTRY_FIELDS.has(field));
      if (extra.length > 0) {
        problems.push(`"${id}" has unknown fields: ${extra.join(', ')}`);
        continue;
      }
      if (!Array.isArray(value.keys) || value.keys.length === 0) {
        problems.push(`"${id}" needs a non-empty "keys" list`);
        continue;
      }
      if (value.repeat !== undefined && value.repeat !== true) {
        problems.push(`"${id}" has "repeat" other than true`);
        continue;
      }
      if (value.context !== undefined && !(typeof value.context === 'string' && CONTEXTS.has(value.context))) {
        problems.push(`"${id}" has an unknown context`);
        continue;
      }
      keys = value.keys;
      repeat = value.repeat === true;
      context = (value.context as KeyContext | undefined) ?? 'app';
    } else {
      problems.push(`"${id}" is neither a key string nor an object with "keys"`);
      continue;
    }
    keys.forEach((key, index) => {
      if (typeof key !== 'string' || !KEYS_PATTERN.test(key)) {
        problems.push(`"${id}": ${JSON.stringify(key)} is not a key in the canonical form (Ctrl+Mod+Alt+Shift+Key)`);
        return;
      }
      if (group === 'win' && key.startsWith('Ctrl+')) {
        problems.push(`"${id}": ${key} uses Ctrl, which is Mod off macOS`);
        return;
      }
      const slot = `${context} ${key}`;
      const owner = seen.get(slot);
      if (owner !== undefined) {
        problems.push(`"${id}": ${key} is already bound${owner === id ? ' to it' : ` to "${owner}"`}`);
        return;
      }
      seen.set(slot, id);
      list.push({ id, keys: key as Keys, primary: index === 0, repeat, context });
    });
  }
  if (problems.length > 0) {
    throw new KeymapError(group, problems);
  }
  return list;
}

/** mac → `mac`; Windows and Linux → `win`. */
export function keymapGroup(os: OsId): KeymapGroup {
  return os === 'mac' ? 'mac' : 'win';
}

// Parsed at module load: the unit tests make a throw here impossible on `main`.
const BINDINGS: Readonly<Record<KeymapGroup, readonly Binding[]>> = {
  mac: parseKeymap(macKeymap, 'mac'),
  win: parseKeymap(winKeymap, 'win'),
};

/** Every binding of this OS, in file order. */
export function bindings(os: OsId): readonly Binding[] {
  return BINDINGS[keymapGroup(os)];
}

/**
 * A lookup from keys to binding: the context's own binding first, then `app`'s, which applies in every context. Whether
 * the two may share a key is decided with #23 (ADR 0020 §1).
 */
export function createMatcher(list: readonly Binding[]): (keys: Keys, context: KeyContext) => Binding | null {
  const index = new Map<string, Binding>();
  for (const binding of list) {
    index.set(`${binding.context} ${binding.keys}`, binding);
  }
  return (keys, context) => index.get(`${context} ${keys}`) ?? index.get(`app ${keys}`) ?? null;
}

const MATCHERS: Readonly<Record<KeymapGroup, ReturnType<typeof createMatcher>>> = {
  mac: createMatcher(BINDINGS.mac),
  win: createMatcher(BINDINGS.win),
};

const MODIFIER_KEYS: ReadonlySet<string> = new Set(['Shift', 'Control', 'Alt', 'Meta', 'AltGraph', 'CapsLock']);
/** ASCII characters that layouts without Latin letters type on a shortcut's key: Hebrew W, Lao Shift+S. */
const NON_LATIN_ASCII: ReadonlySet<string> = new Set(["'KeyW", ';KeyS']);
const PUNCTUATION_CODES: ReadonlySet<string> = new Set([
  'Comma',
  'Period',
  'Semicolon',
  'Quote',
  'BracketLeft',
  'BracketRight',
  'Minus',
  'Equal',
]);
/** The typed character of each punctuation key, where it is the one on the key (German `+` is Equal). */
const PUNCTUATION_CHARACTERS: ReadonlyMap<string, Key> = new Map<string, Key>([
  [',', 'Comma'],
  ['.', 'Period'],
  [';', 'Semicolon'],
  ["'", 'Quote'],
  ['[', 'BracketLeft'],
  [']', 'BracketRight'],
  ['-', 'Minus'],
  ['=', 'Equal'],
  ['+', 'Equal'],
]);
const NAMED_KEYS: ReadonlySet<string> = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'F12',
  'Enter',
  'Escape',
  'Tab',
  'Delete',
  'Backspace',
]);

const isPrintableAscii = (key: string): boolean => /^[ -~]$/.test(key);
/** A keypad digit while NumLock is on: with it off, `key` names a navigation key (`End`), which stays one. */
function numpadDigit(key: string, code: string): string | undefined {
  const digit = /^Numpad([0-9])$/.exec(code)?.[1];
  return digit === key ? digit : undefined;
}

const letterInCode = (code: string): Key | undefined => /^Key([A-Z])$/.exec(code)?.[1] as Key | undefined;

/**
 * The letter of the event (ADR 0015 §3): the typed one, ignoring case; on a layout without Latin letters the one in
 * `code`. Another ASCII character is no letter (Dvorak's comma on W isn't W). With Alt, always `code`: Option changes
 * `key` on macOS.
 */
function letterOf({ key, code }: ShortcutEvent, alt: boolean): Key | undefined {
  if (alt) {
    return letterInCode(code);
  }
  if (/^[a-z]$/i.test(key)) {
    return key.toUpperCase() as Key;
  }
  if (isPrintableAscii(key) && !NON_LATIN_ASCII.has(key + code)) {
    return undefined;
  }
  return letterInCode(code);
}

/** Keys a menu or dialog never uses, though they have no modifier: macOS would hand them to its own items. */
const NEVER_MENU_KEYS: ReadonlySet<string> = new Set([
  'Delete',
  'Backspace',
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'F12',
]);

/**
 * Whether an open menu or dialog may need these keys for itself (ADR 0020 "Slice 12c"): a bare or Shift-only key other
 * than Delete, Backspace and F1 to F12. The listener leaves a bound menu key to the browser while one is open.
 */
export function isMenuKey(keys: Keys): boolean {
  const parts = keys.split('+');
  const key = parts.pop() as string;
  return parts.every((part) => part === 'Shift') && !NEVER_MENU_KEYS.has(key);
}

/** The `Key` of the event, by rules 3 to 6 of ADR 0020 §4, or undefined. */
function keyOf(event: ShortcutEvent, alt: boolean, shift: boolean): Key | undefined {
  const letter = letterOf(event, alt);
  if (letter !== undefined) {
    return letter;
  }
  const { key, code } = event;
  // Alt and a keypad digit types a character by its code on Windows, so it is never a shortcut.
  const digit = /^Digit([0-9])$/.exec(code)?.[1] ?? (alt ? undefined : numpadDigit(key, code));
  if (digit !== undefined) {
    return digit as Key;
  }
  // Without Shift or Alt, by the typed character, wherever it is (German `+`, AZERTY `,`); otherwise, or where the
  // character isn't ASCII (German `ü`), by the key.
  const typed = shift || alt ? undefined : PUNCTUATION_CHARACTERS.get(key);
  if (typed !== undefined) {
    return typed;
  }
  if (PUNCTUATION_CODES.has(code) && (shift || alt || !isPrintableAscii(key))) {
    return code as Key;
  }
  if (NAMED_KEYS.has(key)) {
    return key as Key;
  }
  return code === 'Space' ? 'Space' : undefined;
}

/** The canonical `Keys` of a keydown, or null: a modifier alone, Meta off macOS, AltGr, or no key we name. */
export function eventToKeys(event: ShortcutEvent, os: OsId): Keys | null {
  if (MODIFIER_KEYS.has(event.key)) {
    return null;
  }
  const mac = os === 'mac';
  // Off macOS the Windows or Super key is the system's, and AltGr types a character.
  if (!mac && (event.metaKey || event.getModifierState('AltGraph'))) {
    return null;
  }
  const mod = mac ? event.metaKey : event.ctrlKey;
  const ctrl = mac && event.ctrlKey;
  const { altKey: alt, shiftKey: shift } = event;
  const key = keyOf(event, alt, shift);
  if (key === undefined) {
    return null;
  }
  return `${ctrl ? 'Ctrl+' : ''}${mod ? 'Mod+' : ''}${alt ? 'Alt+' : ''}${shift ? 'Shift+' : ''}${key}` as Keys;
}

/** The binding the event's keys name on this OS, or null. */
export function matchShortcut(event: ShortcutEvent, os: OsId, context: KeyContext = 'app'): Binding | null {
  const keys = eventToKeys(event, os);
  return keys === null ? null : MATCHERS[keymapGroup(os)](keys, context);
}
