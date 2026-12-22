// How menus read and show keys (ADR 0017 §4). No React, no DOM. The keys are in the keymap files (ADR 0020).
import type { Key, Keys } from '@bp/platform';
import { SPOKEN_KEYS } from '../document/strings';
import type { OsId } from '../shell/platform';
import type { AppCommandId } from './app-commands';
import { bindings, keymapGroup, type KeymapGroup } from './keymap';

export type { Key, Keys };

const PRIMARY = new Map<KeymapGroup, ReadonlyMap<AppCommandId, Keys>>();

/**
 * The command's accelerator on this OS, or null: the primary key of its `app` binding in the keymap file (ADR 0020 §1).
 * Menus show only this one; a second key is bound but not shown.
 */
export function shortcutFor(id: AppCommandId, os: OsId): Keys | null {
  const group = keymapGroup(os);
  let primary = PRIMARY.get(group);
  if (primary === undefined) {
    primary = new Map(bindings(os).flatMap((b) => (b.primary && b.context === 'app' ? [[b.id, b.keys] as const] : [])));
    PRIMARY.set(group, primary);
  }
  return primary.get(id) ?? null;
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

/**
 * The keys spelled out, for a screen reader, which may skip or misread `⇧⌘` and `'`: "Command Shift S" on macOS,
 * "Control Shift S" elsewhere. Modifiers in the canonical order (docs/ui/keyboard-shortcuts-window.md section 5).
 */
export function spokenKeys(keys: Keys, os: OsId): string {
  const parts = keys.split('+');
  const key = parts.pop() as Key;
  const modifiers = SPOKEN_KEYS.modifiers[os === 'mac' ? 'mac' : 'other'];
  const names: Readonly<Partial<Record<Key, string>>> = SPOKEN_KEYS.keys;
  return [...parts.map((m) => modifiers[m as keyof typeof modifiers]), names[key] ?? key].join(' ');
}

const ARIA_MODIFIERS = { Ctrl: 'Control', Alt: 'Alt', Shift: 'Shift' } as const;

/** The `aria-keyshortcuts` form: `Control+Shift+S`, and `Meta+Shift+S` where Mod is Cmd. */
export function ariaKeyshortcuts(keys: Keys, os: OsId): string {
  const parts = keys.split('+');
  const key = parts.pop() as Key;
  const modifiers = parts.map((m) => (m === 'Mod' ? (os === 'mac' ? 'Meta' : 'Control') : ARIA_MODIFIERS[m as 'Ctrl']));
  return [...modifiers, PUNCTUATION[key] ?? key].join('+');
}
