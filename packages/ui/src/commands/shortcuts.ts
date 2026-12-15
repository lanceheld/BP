// Keyboard shortcuts as data (ADR 0017 §4). No React, no DOM. #12 puts its keymap behind `shortcutFor`.
import type { OsId } from '../shell/platform';
import type { AppCommandId } from './app-commands';

type Letter =
  | 'A'
  | 'B'
  | 'C'
  | 'D'
  | 'E'
  | 'F'
  | 'G'
  | 'H'
  | 'I'
  | 'J'
  | 'K'
  | 'L'
  | 'M'
  | 'N'
  | 'O'
  | 'P'
  | 'Q'
  | 'R'
  | 'S'
  | 'T'
  | 'U'
  | 'V'
  | 'W'
  | 'X'
  | 'Y'
  | 'Z';
type Digit = '0' | '1' | '2' | '3' | '4' | '5' | '6' | '7' | '8' | '9';
type FunctionKey = 'F1' | 'F2' | 'F3' | 'F4' | 'F5' | 'F6' | 'F7' | 'F8' | 'F9' | 'F10' | 'F11' | 'F12';
/** Named after `KeyboardEvent.code` where there is a name for the key, as muda's accelerators are. */
export type Key =
  | Letter
  | Digit
  | FunctionKey
  | 'Comma'
  | 'Period'
  | 'Equal'
  | 'Minus'
  | 'Quote'
  | 'Semicolon'
  | 'BracketLeft'
  | 'BracketRight'
  | 'ArrowUp'
  | 'ArrowDown'
  | 'ArrowLeft'
  | 'ArrowRight'
  | 'Backspace'
  | 'Delete'
  | 'Enter'
  | 'Escape'
  | 'Space'
  | 'Tab';

type Opt<M extends string> = '' | `${M}+`;
/** Modifiers in one fixed order, so equal shortcuts are equal strings. `Mod` is Cmd on macOS, Ctrl elsewhere. */
export type Keys = `${Opt<'Ctrl'>}${Opt<'Mod'>}${Opt<'Alt'>}${Opt<'Shift'>}${Key}`;

type PerOsKeys = Keys | { readonly mac?: Keys; readonly other?: Keys };

/** `Ctrl` is the macOS Control key and is never used elsewhere. Windows and Linux are `other`. */
const both = (mac: Keys, other: Keys): PerOsKeys => ({ mac, other });

/**
 * The accelerator of each command that has one, planned commands too, so that two never claim the same key. Delete is
 * the only one whose key differs by more than the modifier. One shortcut per command: a second one isn't shown in menus.
 */
export const SHORTCUTS: Partial<Record<AppCommandId, PerOsKeys>> = {
  'file.new': 'Mod+N',
  'file.open': 'Mod+O',
  'file.save': 'Mod+S',
  'file.saveAs': 'Mod+Shift+S',
  'file.close': 'Mod+W',
  'file.import': 'Mod+Shift+I',
  'file.export.selected': 'Mod+E',
  'file.export.batch': 'Mod+Shift+E',

  'edit.undo': 'Mod+Z',
  'edit.redo': 'Mod+Shift+Z',
  'edit.cut': 'Mod+X',
  'edit.copy': 'Mod+C',
  'edit.paste': 'Mod+V',
  'edit.pasteAppearance': 'Mod+Alt+V',
  'edit.duplicate': 'Mod+D',
  'edit.delete': { mac: 'Backspace', other: 'Delete' },
  'edit.selectAll': 'Mod+A',
  'edit.deselectAll': 'Mod+Shift+A',

  'object.group': 'Mod+G',
  'object.ungroup': 'Mod+Shift+G',
  'object.maskWithShape': 'Mod+Shift+M',
  'object.path.add': 'Mod+Alt+U',
  'object.path.subtract': 'Mod+Alt+S',
  'object.path.intersect': 'Mod+Alt+I',
  'object.path.excludeOverlap': 'Mod+Alt+X',
  'object.convertToPath': 'Mod+8',
  'object.arrange.bringToFront': 'Mod+Shift+BracketRight',
  'object.arrange.bringForward': 'Mod+BracketRight',
  'object.arrange.sendBackward': 'Mod+BracketLeft',
  'object.arrange.sendToBack': 'Mod+Shift+BracketLeft',
  'object.align.left': both('Ctrl+Mod+ArrowLeft', 'Mod+Shift+ArrowLeft'),
  'object.align.centerH': both('Ctrl+Mod+C', 'Shift+C'),
  'object.align.right': both('Ctrl+Mod+ArrowRight', 'Mod+Shift+ArrowRight'),
  'object.align.top': both('Ctrl+Mod+ArrowUp', 'Mod+Shift+ArrowUp'),
  'object.align.middleV': both('Ctrl+Mod+M', 'Shift+M'),
  'object.align.bottom': both('Ctrl+Mod+ArrowDown', 'Mod+Shift+ArrowDown'),
  'object.distribute.horizontal': both('Ctrl+Mod+H', 'Mod+Shift+H'),
  'object.distribute.vertical': both('Ctrl+Mod+V', 'Mod+Shift+V'),
  'object.component.make': 'Mod+K',
  'object.component.editMain': 'Mod+Shift+K',
  'object.component.backToInstance': 'Alt+Shift+K',
  'object.repeatGrid.make': 'Mod+R',
  'object.scroll.horizontal': both('Mod+Shift+H', 'Alt+Shift+H'),
  'object.scroll.vertical': both('Mod+Shift+V', 'Alt+Shift+V'),
  'object.scroll.both': both('Mod+Shift+D', 'Alt+Shift+D'),
  'object.lock': 'Mod+L',
  'object.hide': 'Mod+Comma',
  'object.rename': 'Mod+Alt+R',
  'object.addColorToAssets': 'Mod+Shift+C',

  'view.mode.design': 'Alt+1',
  'view.mode.prototype': 'Alt+2',
  'view.mode.share': 'Alt+3',
  'view.zoomIn': 'Mod+Equal',
  'view.zoomOut': 'Mod+Minus',
  'view.zoomFit': 'Mod+0',
  'view.zoomSelection': 'Mod+3',
  'view.zoom100': 'Mod+1',
  'view.zoom200': 'Mod+2',
  'view.layoutGrid': 'Mod+Shift+Quote',
  'view.squareGrid': 'Mod+Quote',
  'view.guides.toggle': 'Mod+Semicolon',
  'view.guides.lock': 'Mod+Shift+Semicolon',
  'view.panel.layers': 'Mod+Y',
  'view.panel.assets': 'Mod+Shift+Y',

  'window.preview': 'Mod+Enter',
  'window.recordPreview': { mac: 'Ctrl+Mod+R' },

  'help.docs': { other: 'F1' },
};

/** The command's accelerator on this OS, or null. */
export function shortcutFor(id: AppCommandId, os: OsId): Keys | null {
  const entry = SHORTCUTS[id];
  if (entry === undefined) {
    return null;
  }
  if (typeof entry === 'string') {
    return entry;
  }
  return (os === 'mac' ? entry.mac : entry.other) ?? null;
}

const MAC_SYMBOLS: Readonly<Record<string, string>> = {
  Ctrl: '⌃',
  Alt: '⌥',
  Shift: '⇧',
  Mod: '⌘',
};
const MAC_KEYS: Readonly<Partial<Record<Key, string>>> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Backspace: '⌫',
  Delete: '⌦',
  Enter: '↩',
  Escape: '⎋',
  Tab: '⇥',
  Space: 'Space',
};
const OTHER_KEYS: Readonly<Partial<Record<Key, string>>> = {
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Escape: 'Esc',
};
const PUNCTUATION: Readonly<Partial<Record<Key, string>>> = {
  Comma: ',',
  Period: '.',
  Equal: '=',
  Minus: '-',
  Quote: "'",
  Semicolon: ';',
  BracketLeft: '[',
  BracketRight: ']',
};

/** "⇧⌘S" on macOS (order ⌃⌥⇧⌘), "Ctrl+Shift+S" elsewhere. */
export function formatKeys(keys: Keys, os: OsId): string {
  const parts = keys.split('+');
  const key = parts.pop() as Key;
  const modifiers = parts;
  const keyLabel = PUNCTUATION[key] ?? (os === 'mac' ? MAC_KEYS[key] : OTHER_KEYS[key]) ?? key;
  if (os === 'mac') {
    // The canonical order is Ctrl, Mod, Alt, Shift; macOS shows Mod last.
    const shown = ['Ctrl', 'Alt', 'Shift', 'Mod'].filter((m) => modifiers.includes(m));
    return shown.map((m) => MAC_SYMBOLS[m]).join('') + keyLabel;
  }
  return [...modifiers.map((m) => (m === 'Mod' ? 'Ctrl' : m)), keyLabel].join('+');
}

const ARIA_MODIFIERS = { Ctrl: 'Control', Alt: 'Alt', Shift: 'Shift' } as const;

/** The `aria-keyshortcuts` form: `Control+Shift+S`, and `Meta+Shift+S` where Mod is Cmd. */
export function ariaKeyshortcuts(keys: Keys, os: OsId): string {
  const parts = keys.split('+');
  const key = parts.pop() as Key;
  const modifiers = parts.map((m) => (m === 'Mod' ? (os === 'mac' ? 'Meta' : 'Control') : ARIA_MODIFIERS[m as 'Ctrl']));
  return [...modifiers, PUNCTUATION[key] ?? key].join('+');
}
