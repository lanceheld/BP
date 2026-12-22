// @vitest-environment jsdom
import type { Keys } from '@bp/platform';
import { describe, expect, it } from 'vitest';
import type { OsId } from '../shell/platform';
import { keydown, usKeyInit } from '../testing/key-events';
import { APP_COMMANDS, KEYMAP_ONLY, type AppCommandId } from './app-commands';
import {
  bindings,
  createMatcher,
  eventToKeys,
  isMenuKey,
  KeymapError,
  keymapGroup,
  matchShortcut,
  OS_ONLY,
  parseKeymap,
  type Binding,
  type KeymapGroup,
} from './keymap';
import macRaw from './keymap.mac.json?raw';
import winRaw from './keymap.win.json?raw';

type Init = KeyboardEventInit;
const OSES: readonly OsId[] = ['mac', 'windows', 'linux'];
const GROUPS: readonly [KeymapGroup, OsId][] = [
  ['mac', 'mac'],
  ['win', 'windows'],
];
/** Keys that macOS gives to its own items: Quit, Hide, Hide Others, Minimize, Full Screen (ADR 0020 §5). */
const MAC_SYSTEM_KEYS: readonly Keys[] = ['Mod+Q', 'Mod+H', 'Mod+Alt+H', 'Mod+M', 'Ctrl+Mod+F'];

const idsOf = (os: OsId): Set<AppCommandId> => new Set(bindings(os).map((b) => b.id));
const keysOf = (os: OsId, id: AppCommandId): Keys[] => bindings(os).flatMap((b) => (b.id === id ? [b.keys] : []));
const problems = (raw: unknown, group: KeymapGroup = 'mac'): readonly string[] => {
  try {
    parseKeymap(raw, group);
  } catch (error) {
    if (error instanceof KeymapError) {
      return error.problems;
    }
    throw error;
  }
  return [];
};

describe('the keymap files', () => {
  it.each(GROUPS)('%s parses, with every entry in it', (group, os) => {
    const raw = JSON.parse(group === 'mac' ? macRaw : winRaw) as Record<string, unknown>;
    expect(() => parseKeymap(raw, group)).not.toThrow();
    expect(idsOf(os)).toEqual(new Set(Object.keys(raw)));
    expect(bindings(os).length).toBeGreaterThan(70);
  });

  it('Windows and Linux share one file', () => {
    expect(keymapGroup('mac')).toBe('mac');
    expect(keymapGroup('windows')).toBe('win');
    expect(keymapGroup('linux')).toBe('win');
    expect(bindings('linux')).toBe(bindings('windows'));
  });

  it('bind the same commands on macOS and Windows, except the few that one OS has', () => {
    const mac = idsOf('mac');
    const win = idsOf('windows');
    // Pinned here, so widening the allowlist shows up as a change to this test.
    expect(OS_ONLY).toEqual({ mac: ['window.recordPreview'], win: ['help.docs'] });
    expect([...mac].filter((id) => !win.has(id))).toEqual([...OS_ONLY.mac]);
    expect([...win].filter((id) => !mac.has(id))).toEqual([...OS_ONLY.win]);
  });

  it.each(OSES)('%s: no two bindings share keys within a context', (os) => {
    const slots = bindings(os).map((b) => `${b.context} ${b.keys}`);
    expect(slots.filter((slot, i) => slots.indexOf(slot) !== i)).toEqual([]);
  });

  it('no macOS key is a system item’s', () => {
    expect(bindings('mac').filter((b) => MAC_SYSTEM_KEYS.includes(b.keys))).toEqual([]);
  });

  it.each(OSES)('%s: every bound command exists, and Exit is never bound', (os) => {
    expect(bindings(os).filter((b) => !Object.hasOwn(APP_COMMANDS, b.id))).toEqual([]);
    expect(idsOf(os).has('app.exit')).toBe(false);
  });

  it.each(OSES)('%s: every keymap-only command is bound', (os) => {
    expect([...KEYMAP_ONLY].filter((id) => !idsOf(os).has(id))).toEqual([]);
  });

  it('each entry has one primary key, first, and only `app` bindings without repeat so far', () => {
    for (const os of OSES) {
      const list = bindings(os);
      expect(list.filter((b) => b.primary).length).toBe(idsOf(os).size);
      expect(list.filter((b) => b.context !== 'app' || b.repeat)).toEqual([]);
    }
  });

  it('has the second keys of ADR 0020 §3, and no Ctrl+Y for Redo', () => {
    expect(keysOf('mac', 'edit.delete')).toEqual(['Backspace', 'Delete']);
    expect(keysOf('windows', 'edit.delete')).toEqual(['Delete', 'Backspace']);
    for (const os of OSES) {
      expect(keysOf(os, 'view.zoomIn')).toEqual(['Mod+Equal', 'Mod+Shift+Equal']);
      expect(keysOf(os, 'edit.redo')).toEqual(['Mod+Shift+Z']);
      expect(keysOf(os, 'view.panel.layers')).toEqual(['Mod+Y']);
    }
  });

  it('has the keys of the keymap-only commands (ADR 0020 §2)', () => {
    const tools: [AppCommandId, Keys][] = [
      ['tool.select', 'V'],
      ['tool.rectangle', 'R'],
      ['tool.ellipse', 'E'],
      ['tool.polygon', 'Y'],
      ['tool.line', 'L'],
      ['tool.pen', 'P'],
      ['tool.text', 'T'],
      ['tool.artboard', 'A'],
      ['tool.zoom', 'Z'],
    ];
    for (const os of OSES) {
      expect(tools.map(([id]) => [id, keysOf(os, id)])).toEqual(tools.map(([id, keys]) => [id, [keys]]));
    }
    expect(keysOf('mac', 'view.mode.toggle')).toEqual(['Ctrl+Tab']);
    expect(keysOf('windows', 'view.mode.toggle')).toEqual(['Mod+Tab']);
  });

  // `JSON.parse` keeps the last of two equal names, so only the text shows a duplicate.
  it.each([
    ['mac', macRaw],
    ['win', winRaw],
  ])('%s names each command once at the top level', (_group, text) => {
    const names = [...text.matchAll(/^ {2}"([^"]+)":/gm)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(70);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
  });
});

describe('parseKeymap', () => {
  it('reads a string as one key, and an object as a primary key and extra ones', () => {
    const list = parseKeymap(
      { 'file.save': 'Mod+S', 'edit.delete': { keys: ['Delete', 'Backspace'], repeat: true, context: 'app' } },
      'win',
    );
    expect(list).toEqual<Binding[]>([
      { id: 'file.save', keys: 'Mod+S', primary: true, repeat: false, context: 'app' },
      { id: 'edit.delete', keys: 'Delete', primary: true, repeat: true, context: 'app' },
      { id: 'edit.delete', keys: 'Backspace', primary: false, repeat: true, context: 'app' },
    ]);
  });

  it('allows Ctrl on macOS', () => {
    expect(parseKeymap({ 'window.recordPreview': 'Ctrl+Mod+R' }, 'mac')).toHaveLength(1);
  });

  it.each<[string, unknown]>([
    ['an array', []],
    ['null', null],
    ['a string', 'Mod+S'],
  ])('refuses a file that is %s', (_label, raw) => {
    expect(problems(raw)).toEqual(['the file is not one object keyed by command id']);
  });

  it.each<[string, Record<string, unknown>, KeymapGroup, RegExp]>([
    ['a property that is no command', { 'file.print': 'Mod+P' }, 'mac', /"file.print" is not a command/],
    ['an inherited name', { toString: 'Mod+P' }, 'mac', /"toString" is not a command/],
    ['app.exit', { 'app.exit': 'Mod+Q' }, 'win', /"app.exit" is never bound/],
    ['a number', { 'file.save': 5 }, 'mac', /neither a key string nor an object/],
    ['an array value', { 'file.save': ['Mod+S'] }, 'mac', /neither a key string nor an object/],
    ['null', { 'file.save': null }, 'mac', /neither a key string nor an object/],
    ['an extra field', { 'file.save': { keys: ['Mod+S'], label: 'Save' } }, 'mac', /unknown fields: label/],
    ['an empty keys list', { 'file.save': { keys: [] } }, 'mac', /non-empty "keys"/],
    ['no keys list', { 'file.save': { repeat: true } }, 'mac', /non-empty "keys"/],
    ['keys that are a string', { 'file.save': { keys: 'Mod+S' } }, 'mac', /non-empty "keys"/],
    ['repeat false', { 'file.save': { keys: ['Mod+S'], repeat: false } }, 'mac', /"repeat" other than true/],
    ['an unknown context', { 'file.save': { keys: ['Mod+S'], context: 'text' } }, 'mac', /unknown context/],
    ['modifiers out of order', { 'file.save': 'Shift+Mod+S' }, 'mac', /"Shift\+Mod\+S" is not a key/],
    ['a lower-case letter', { 'file.save': 'Mod+s' }, 'mac', /"Mod\+s" is not a key/],
    ['Cmd', { 'file.save': 'Cmd+S' }, 'mac', /"Cmd\+S" is not a key/],
    ['a key that is no Key', { 'file.save': 'Mod+Plus' }, 'mac', /"Mod\+Plus" is not a key/],
    ['a key that is no string', { 'file.save': { keys: [83] } }, 'mac', /83 is not a key/],
    ['Ctrl off macOS', { 'object.align.left': 'Ctrl+Mod+ArrowLeft' }, 'win', /uses Ctrl, which is Mod off macOS/],
    [
      'the same keys on two commands',
      { 'file.save': 'Mod+S', 'file.open': 'Mod+S' },
      'mac',
      /already bound to "file.save"/,
    ],
    ['the same keys twice in one entry', { 'file.save': { keys: ['Mod+S', 'Mod+S'] } }, 'mac', /already bound to it/],
  ])('refuses %s', (_label, raw, group, message) => {
    const found = problems(raw, group);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatch(message);
  });

  it('lists every problem in one error', () => {
    const run = () => parseKeymap({ 'file.print': 'Mod+P', 'file.save': 'Mod+s', 'app.exit': 'Alt+F4' }, 'win');
    expect(run).toThrow(KeymapError);
    expect(run).toThrow(/keymap\.win\.json is invalid:\n- "file\.print".*\n- "file\.save".*\n- "app\.exit"/);
  });
});

describe('createMatcher', () => {
  it('finds a binding by keys, and nothing for other keys', () => {
    const list = parseKeymap({ 'file.save': 'Mod+S' }, 'mac');
    const find = createMatcher(list);
    expect(find('Mod+S', 'app')).toBe(list[0]);
    expect(find('Mod+O', 'app')).toBeNull();
  });
});

describe('eventToKeys', () => {
  const keys = (init: Init, os: OsId = 'windows') => eventToKeys(keydown(init), os);
  const ctrl = (key: string, code: string, extra: Init = {}): Init => ({ key, code, ctrlKey: true, ...extra });

  it.each<[string, Init, OsId, Keys | null]>([
    // Letters (ADR 0015 §3)
    ['a letter', ctrl('s', 'KeyS'), 'windows', 'Mod+S'],
    ['Caps Lock', ctrl('S', 'KeyS'), 'windows', 'Mod+S'],
    ['Shift', ctrl('S', 'KeyS', { shiftKey: true }), 'windows', 'Mod+Shift+S'],
    ['Cmd on macOS', { key: 's', code: 'KeyS', metaKey: true }, 'mac', 'Mod+S'],
    ['Control on macOS is Ctrl', ctrl('s', 'KeyS'), 'mac', 'Ctrl+S'],
    ['a single letter', { key: 'v', code: 'KeyV' }, 'mac', 'V'],
    ['Cyrillic: the letter on the key', ctrl('ы', 'KeyS'), 'windows', 'Mod+S'],
    ['Dvorak: the typed letter', ctrl('s', 'Semicolon'), 'windows', 'Mod+S'],
    ["Hebrew: ' on the W key is W", ctrl("'", 'KeyW'), 'windows', 'Mod+W'],
    [
      'Option changes the character: the letter comes from code',
      { key: 'ß', code: 'KeyS', metaKey: true, altKey: true },
      'mac',
      'Mod+Alt+S',
    ],
    ['Ctrl+Alt off macOS is Mod+Alt', ctrl('s', 'KeyS', { altKey: true }), 'windows', 'Mod+Alt+S'],
    ['Alt with a dead key', { key: 'Dead', code: 'KeyU', metaKey: true, altKey: true }, 'mac', 'Mod+Alt+U'],
    // Digits, by code
    ['a digit', ctrl('1', 'Digit1'), 'windows', 'Mod+1'],
    ['AZERTY: & on the 1 key', ctrl('&', 'Digit1'), 'windows', 'Mod+1'],
    ['Option+1 types ¡', { key: '¡', code: 'Digit1', altKey: true }, 'mac', 'Alt+1'],
    ['Shift+8 types *', ctrl('*', 'Digit8', { shiftKey: true }), 'windows', 'Mod+Shift+8'],
    // The keypad (slice 12c): a digit with NumLock on is the digit, without Alt
    ['a numpad digit is the digit (changed in 12c)', ctrl('1', 'Numpad1'), 'windows', 'Mod+1'],
    ['Ctrl+Numpad0', ctrl('0', 'Numpad0'), 'windows', 'Mod+0'],
    ['Ctrl+Numpad2', ctrl('2', 'Numpad2'), 'windows', 'Mod+2'],
    ['Ctrl+Numpad3', ctrl('3', 'Numpad3'), 'windows', 'Mod+3'],
    ['Cmd+Numpad0', { key: '0', code: 'Numpad0', metaKey: true }, 'mac', 'Mod+0'],
    ['Cmd+Numpad1', { key: '1', code: 'Numpad1', metaKey: true }, 'mac', 'Mod+1'],
    ['Cmd+Numpad2', { key: '2', code: 'Numpad2', metaKey: true }, 'mac', 'Mod+2'],
    ['Cmd+Numpad3', { key: '3', code: 'Numpad3', metaKey: true }, 'mac', 'Mod+3'],
    ['Alt+Numpad1 types a character', { key: '1', code: 'Numpad1', altKey: true }, 'windows', null],
    ['Ctrl+Alt+Numpad1', ctrl('1', 'Numpad1', { altKey: true }), 'windows', null],
    ['NumLock off: Numpad0 is Insert', ctrl('Insert', 'Numpad0'), 'windows', null],
    ['NumLock off: Numpad1 is End', ctrl('End', 'Numpad1'), 'windows', null],
    ['NumLock off: NumpadDecimal is Delete', { key: 'Delete', code: 'NumpadDecimal' }, 'windows', 'Delete'],
    ['Ctrl+NumpadAdd', ctrl('+', 'NumpadAdd'), 'windows', 'Mod+Equal'],
    ['Ctrl+NumpadSubtract', ctrl('-', 'NumpadSubtract'), 'windows', 'Mod+Minus'],
    ['Cmd+NumpadEqual', { key: '=', code: 'NumpadEqual', metaKey: true }, 'mac', 'Mod+Equal'],
    ['Ctrl+NumpadMultiply', ctrl('*', 'NumpadMultiply'), 'windows', null],
    ['right-handed Dvorak: 8 on the S key is no letter', ctrl('8', 'KeyS'), 'windows', null],
    // Punctuation
    ['US ;', ctrl(';', 'Semicolon'), 'windows', 'Mod+Semicolon'],
    ['US =', ctrl('=', 'Equal'), 'windows', 'Mod+Equal'],
    ['German + on BracketRight is Equal', ctrl('+', 'BracketRight'), 'windows', 'Mod+Equal'],
    ['German ü on BracketLeft, by code', ctrl('ü', 'BracketLeft'), 'windows', 'Mod+BracketLeft'],
    ['Russian х on BracketLeft, by code', ctrl('х', 'BracketLeft'), 'windows', 'Mod+BracketLeft'],
    ['AZERTY , on the M key is Comma', ctrl(',', 'KeyM'), 'windows', 'Mod+Comma'],
    ['US Shift+{ is by code', ctrl('{', 'BracketLeft', { shiftKey: true }), 'windows', 'Mod+Shift+BracketLeft'],
    ['Shift+= types +, by code', ctrl('+', 'Equal', { shiftKey: true }), 'windows', 'Mod+Shift+Equal'],
    [
      'Alt with punctuation is by code',
      { key: '…', code: 'Semicolon', metaKey: true, altKey: true },
      'mac',
      'Mod+Alt+Semicolon',
    ],
    ['a punctuation key typing another ASCII character', ctrl('!', 'Slash'), 'windows', null],
    ['ASCII that no key names', ctrl('/', 'Slash'), 'windows', null],
    // Named keys
    ['an arrow', { key: 'ArrowLeft', code: 'ArrowLeft', metaKey: true, ctrlKey: true }, 'mac', 'Ctrl+Mod+ArrowLeft'],
    ['F1', { key: 'F1', code: 'F1' }, 'windows', 'F1'],
    ['F12', { key: 'F12', code: 'F12' }, 'linux', 'F12'],
    ['Enter', ctrl('Enter', 'Enter'), 'windows', 'Mod+Enter'],
    ['numpad Enter', ctrl('Enter', 'NumpadEnter'), 'windows', 'Mod+Enter'],
    ['Escape', { key: 'Escape', code: 'Escape' }, 'windows', 'Escape'],
    ['Tab', ctrl('Tab', 'Tab'), 'mac', 'Ctrl+Tab'],
    ['Delete', { key: 'Delete', code: 'Delete' }, 'mac', 'Delete'],
    ['Backspace', { key: 'Backspace', code: 'Backspace' }, 'windows', 'Backspace'],
    ['Space, by code', { key: ' ', code: 'Space' }, 'windows', 'Space'],
    ['Option+Space types a no-break space', { key: '\u00a0', code: 'Space', altKey: true }, 'mac', 'Alt+Space'],
    ['a key no keymap names', { key: 'Home', code: 'Home' }, 'windows', null],
    // No key
    ['AltGr types a character', ctrl('ś', 'KeyS', { altKey: true, modifierAltGraph: true }), 'windows', null],
    ['the Windows key', { key: 's', code: 'KeyS', metaKey: true }, 'windows', null],
    ['the Super key', ctrl('s', 'KeyS', { metaKey: true }), 'linux', null],
    ['Shift alone', { key: 'Shift', code: 'ShiftLeft', shiftKey: true }, 'windows', null],
    ['Control alone', { key: 'Control', code: 'ControlLeft', ctrlKey: true }, 'windows', null],
    ['Meta alone', { key: 'Meta', code: 'MetaLeft', metaKey: true }, 'mac', null],
    ['Alt alone', { key: 'Alt', code: 'AltLeft', altKey: true }, 'mac', null],
    ['AltGraph alone', { key: 'AltGraph', code: 'AltRight' }, 'windows', null],
    ['Caps Lock alone', { key: 'CapsLock', code: 'CapsLock' }, 'windows', null],
  ])('%s', (_label, init, os, expected) => {
    expect(keys(init, os)).toBe(expected);
  });
});

describe('isMenuKey', () => {
  it.each<[Keys, boolean]>([
    ['V', true],
    ['Shift+C', true],
    ['Enter', true],
    ['Escape', true],
    ['ArrowDown', true],
    ['Mod+R', false],
    ['Ctrl+Tab', false],
    ['Alt+1', false],
    ['Delete', false],
    ['Backspace', false],
    ['F1', false],
  ])('%s: %s', (keys, expected) => {
    expect(isMenuKey(keys)).toBe(expected);
  });
});

describe('round trip', () => {
  it.each(OSES)('%s: a US keyboard event built from each binding’s keys matches that binding', (os) => {
    const list = bindings(os);
    const wrong = list.filter((binding) => matchShortcut(keydown(usKeyInit(binding.keys, os)), os) !== binding);
    expect(wrong).toEqual([]);
    expect(list.length).toBeGreaterThan(70);
  });
});

// Ported row for row from the tests of `matchFileShortcut` and `matchEditShortcut`, which the keymap replaces. Rows
// whose result changed on purpose say so (ADR 0020 §4).
describe('matchShortcut: the file keys', () => {
  const match = (init: Init, os: OsId = 'windows') => matchShortcut(keydown(init), os)?.id ?? null;
  const letter = (key: string, extra: Init = {}): Init => ({
    key,
    code: `Key${key.toUpperCase()}`,
    ctrlKey: true,
    ...extra,
  });

  it.each<[string, Init, AppCommandId]>([
    ['New', letter('n'), 'file.new'],
    ['Open', letter('o'), 'file.open'],
    ['Save', letter('s'), 'file.save'],
    ['Save As', letter('S', { shiftKey: true }), 'file.saveAs'],
    ['Close', letter('w'), 'file.close'],
  ])('%s', (_label, init, id) => {
    expect(match(init, 'windows')).toBe(id);
    expect(match(init, 'linux')).toBe(id);
    expect(match(init, 'mac')).toBeNull(); // Ctrl isn't Mod there
    const withCommand = { ...init, ctrlKey: false, metaKey: true };
    expect(match(withCommand, 'mac')).toBe(id);
    expect(match(withCommand, 'windows')).toBeNull();
  });

  // [label, event off macOS, its command there, the command of the event with Ctrl and Meta swapped on macOS]
  it.each<[string, Init, AppCommandId | null, AppCommandId | null]>([
    ['no modifier', letter('s', { ctrlKey: false }), null, null],
    ['both Ctrl and Meta', letter('s', { metaKey: true }), null, null],
    // Changed: Ctrl+Alt is Mod+Alt, which the Path keys need.
    ['Ctrl+Alt+S', letter('s', { altKey: true }), 'object.path.subtract', 'object.path.subtract'],
    // AltGr reports Ctrl+Alt with AltGraph; macOS has no AltGr, so there it is Cmd+Option+S.
    ['AltGr', letter('s', { altKey: true, modifierAltGraph: true }), null, 'object.path.subtract'],
    ['Shift where it means nothing', letter('N', { shiftKey: true }), null, null],
    ['another letter', letter('p'), null, null],
    // Changed: Ctrl+Enter is Preview.
    ['a key that is no letter', { key: 'Enter', code: 'Enter', ctrlKey: true }, 'window.preview', 'window.preview'],
    ['the modifier itself', { key: 'Control', code: 'ControlLeft', ctrlKey: true }, null, null],
  ])('%s', (_label, init, other, mac) => {
    expect(match(init)).toBe(other);
    expect(match({ ...init, ctrlKey: init.metaKey ?? false, metaKey: init.ctrlKey ?? false }, 'mac')).toBe(mac);
  });

  it('ignores Caps Lock: Shift decides between Save and Save As', () => {
    expect(match(letter('S'))).toBe('file.save');
    expect(match(letter('s', { shiftKey: true }))).toBe('file.saveAs');
  });

  it.each<[string, string, string, AppCommandId | null]>([
    ['AZERTY: the letter counts, not the place', 'w', 'KeyZ', 'file.close'],
    // Changed: Ctrl+Z is Undo, which the file matcher didn't know.
    ['AZERTY: Z is where W is on QWERTY', 'z', 'KeyW', 'edit.undo'],
    ['Dvorak: S', 's', 'Semicolon', 'file.save'],
    ['Dvorak: O is where S is on QWERTY', 'o', 'KeyS', 'file.open'],
    ['Cyrillic: the key with S', 'ы', 'KeyS', 'file.save'],
    ['Greek: the key with O', 'ο', 'KeyO', 'file.open'],
    ['Azerbaijani: ü is where W is, and there is no W', 'ü', 'KeyW', 'file.close'],
    ["Hebrew: the key with W types '", "'", 'KeyW', 'file.close'],
    // Changed: punctuation is bound now, by the typed character.
    ['Dvorak: comma is where W is', ',', 'KeyW', 'object.hide'],
    ['right-handed Dvorak: 8 is where S is', '8', 'KeyS', null],
    ['right-handed Dvorak: 6 is where W is', '6', 'KeyW', null],
    ['left-handed Dvorak: the period is where O is', '.', 'KeyO', null],
    ["BÉPO: ' is where N is", "'", 'KeyN', 'view.squareGrid'],
    ['; counts only on the S key', ';', 'KeyW', 'view.guides.toggle'],
  ])('%s', (_label, key, code, id) => {
    expect(match({ key, code, ctrlKey: true })).toBe(id);
  });

  it('Lao: Shift with the key with S types ;', () => {
    expect(match({ key: ';', code: 'KeyS', ctrlKey: true, shiftKey: true })).toBe('file.saveAs');
  });
});

describe('matchShortcut: the edit keys', () => {
  const edit = (init: Init, os: OsId = 'windows') => matchShortcut(keydown(init), os)?.id ?? null;
  const letter = (key: string, extra: Init = {}): Init => ({
    key,
    code: `Key${key.toUpperCase()}`,
    ctrlKey: true,
    ...extra,
  });

  it.each<[string, Init, OsId, AppCommandId | null]>([
    ['Undo', letter('z'), 'windows', 'edit.undo'],
    ['Undo on Linux', letter('z'), 'linux', 'edit.undo'],
    ['Redo', letter('Z', { shiftKey: true }), 'windows', 'edit.redo'],
    ['Undo with Cmd', { key: 'z', code: 'KeyZ', metaKey: true }, 'mac', 'edit.undo'],
    ['Redo with Cmd', { key: 'Z', code: 'KeyZ', metaKey: true, shiftKey: true }, 'mac', 'edit.redo'],
    ['Ctrl+Z is not Undo on a Mac', letter('z'), 'mac', null],
    ['Delete', { key: 'Delete', code: 'Delete' }, 'windows', 'edit.delete'],
    ['Delete on Linux', { key: 'Delete', code: 'Delete' }, 'linux', 'edit.delete'],
    ['Backspace on a Mac', { key: 'Backspace', code: 'Backspace' }, 'mac', 'edit.delete'],
    // Changed: the second keys of ADR 0020 §3.
    ['Delete on a Mac', { key: 'Delete', code: 'Delete' }, 'mac', 'edit.delete'],
    ['Backspace on Windows', { key: 'Backspace', code: 'Backspace' }, 'windows', 'edit.delete'],
    // Changed: Ctrl+Y is the Layers panel, as in XD; Redo has no Ctrl+Y.
    ['Ctrl+Y', letter('y'), 'windows', 'view.panel.layers'],
    ['Shift+Delete', { key: 'Delete', code: 'Delete', shiftKey: true }, 'windows', null],
    ['Ctrl+Delete', { key: 'Delete', code: 'Delete', ctrlKey: true }, 'windows', null],
    ['Alt+Delete', { key: 'Delete', code: 'Delete', altKey: true }, 'windows', null],
    // Changed: one matcher for every key.
    ['a file shortcut', letter('s'), 'windows', 'file.save'],
  ])('%s', (_label, init, os, id) => {
    expect(edit(init, os)).toBe(id);
  });
});
