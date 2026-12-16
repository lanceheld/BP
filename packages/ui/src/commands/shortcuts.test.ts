// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { matchFileShortcut, type FileCommandId } from '../document/file-shortcuts';
import type { OsId } from '../shell/platform';
import { APP_COMMANDS, type AppCommandId } from './app-commands';
import { formatKeys, shortcutFor, SHORTCUTS, type Keys } from './shortcuts';

const FILE_IDS: readonly FileCommandId[] = [
  'file.new',
  'file.open',
  'file.save',
  'file.saveAs',
  'file.revert',
  'file.close',
];
const ALL = Object.keys(APP_COMMANDS) as AppCommandId[];

describe('shortcutFor', () => {
  it('never uses the Control key off macOS', () => {
    for (const os of ['windows', 'linux'] as const) {
      expect(ALL.filter((id) => /(^|\+)Ctrl\+/.test(shortcutFor(id, os) ?? ''))).toEqual([]);
    }
  });

  it('is in the one canonical modifier order, so equal shortcuts are equal strings', () => {
    const order = ['Ctrl', 'Mod', 'Alt', 'Shift'];
    for (const os of ['mac', 'windows'] as const) {
      const unordered = ALL.filter((id) => {
        const parts = (shortcutFor(id, os) ?? 'X').split('+').slice(0, -1);
        return parts.join() !== order.filter((m) => parts.includes(m)).join();
      });
      expect(unordered).toEqual([]);
    }
  });

  it('knows the keys of the built commands, and none for Revert', () => {
    expect(shortcutFor('file.saveAs', 'mac')).toBe('Mod+Shift+S');
    expect(shortcutFor('edit.undo', 'linux')).toBe('Mod+Z');
    expect(shortcutFor('edit.delete', 'mac')).toBe('Backspace');
    expect(shortcutFor('edit.delete', 'windows')).toBe('Delete');
    expect(shortcutFor('file.revert', 'mac')).toBeNull();
    expect(shortcutFor('window.recordPreview', 'mac')).toBe('Ctrl+Mod+R');
    expect(shortcutFor('window.recordPreview', 'windows')).toBeNull();
    expect(shortcutFor('help.docs', 'mac')).toBeNull();
    expect(shortcutFor('help.docs', 'linux')).toBe('F1');
    expect(Object.keys(SHORTCUTS)).not.toContain('file.revert');
  });
});

describe('formatKeys', () => {
  it.each<[Keys, string, string]>([
    ['Mod+Shift+S', '⇧⌘S', 'Ctrl+Shift+S'],
    ['Mod+Alt+V', '⌥⌘V', 'Ctrl+Alt+V'],
    ['Mod+Shift+BracketLeft', '⇧⌘[', 'Ctrl+Shift+['],
    ['Backspace', '⌫', 'Backspace'],
    ['Delete', '⌦', 'Delete'],
    ['Alt+1', '⌥1', 'Alt+1'],
    ['F1', 'F1', 'F1'],
    ['Mod+Enter', '⌘↩', 'Ctrl+Enter'],
  ])('%s', (keys, mac, other) => {
    expect(formatKeys(keys, 'mac')).toBe(mac);
    expect(formatKeys(keys, 'windows')).toBe(other);
    expect(formatKeys(keys, 'linux')).toBe(other);
  });

  it('shows Ctrl and the arrows on macOS', () => {
    expect(formatKeys('Ctrl+Mod+ArrowLeft', 'mac')).toBe('⌃⌘←');
  });

  it('shows the macOS modifiers in the order ⌃⌥⇧⌘', () => {
    expect(formatKeys('Ctrl+Mod+Alt+Shift+A', 'mac')).toBe('⌃⌥⇧⌘A');
  });
});

describe('the file shortcuts', () => {
  const eventFor = (keys: Keys, os: OsId) => {
    const parts = keys.split('+');
    const letter = (parts.pop() as string).toLowerCase();
    return {
      key: letter,
      code: `Key${letter.toUpperCase()}`,
      ctrlKey: os !== 'mac',
      metaKey: os === 'mac',
      altKey: parts.includes('Alt'),
      shiftKey: parts.includes('Shift'),
    };
  };

  it.each(['mac', 'windows', 'linux'] as const)("%s: each shortcut's event matches its command", (os) => {
    const matched = FILE_IDS.flatMap((id) => {
      const keys = shortcutFor(id, os);
      return keys === null ? [] : [matchFileShortcut(eventFor(keys, os), os)];
    });
    expect(matched).toEqual(FILE_IDS.filter((id) => shortcutFor(id, os) !== null));
  });

  it('only Revert has no shortcut, and no other letter matches', () => {
    expect(FILE_IDS.filter((id) => shortcutFor(id, 'mac') === null)).toEqual(['file.revert']);
    expect(matchFileShortcut(eventFor('Mod+P', 'mac'), 'mac')).toBeNull();
  });
});
