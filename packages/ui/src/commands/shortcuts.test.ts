// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { FileCommandId } from '../document/file-shortcuts';
import { APP_COMMANDS, type AppCommandId } from './app-commands';
import type { OsId } from '../shell/platform';
import { bindings } from './keymap';
import { formatKeys, shortcutFor, spokenKeys, type Keys } from './shortcuts';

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
    expect([...bindings('mac'), ...bindings('windows')].map((b) => b.id)).not.toContain('file.revert');
  });

  it('is the primary key: a second key is bound but not shown (ADR 0020 §3)', () => {
    expect(shortcutFor('edit.delete', 'mac')).toBe('Backspace');
    expect(shortcutFor('edit.delete', 'linux')).toBe('Delete');
    expect(shortcutFor('view.zoomIn', 'mac')).toBe('Mod+Equal');
    expect(shortcutFor('view.zoomIn', 'windows')).toBe('Mod+Equal');
    expect(shortcutFor('edit.redo', 'windows')).toBe('Mod+Shift+Z');
  });

  it('knows the keys of the keymap-only commands', () => {
    expect(shortcutFor('tool.select', 'mac')).toBe('V');
    expect(shortcutFor('tool.zoom', 'windows')).toBe('Z');
    expect(shortcutFor('view.mode.toggle', 'mac')).toBe('Ctrl+Tab');
    expect(shortcutFor('view.mode.toggle', 'windows')).toBe('Mod+Tab');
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

describe('the file commands', () => {
  it('only Revert has no shortcut', () => {
    for (const os of ['mac', 'windows', 'linux'] as const) {
      expect(FILE_IDS.filter((id) => shortcutFor(id, os) === null)).toEqual(['file.revert']);
    }
  });
});

describe('spokenKeys', () => {
  it.each<[Keys, OsId, string]>([
    ['Mod+Shift+S', 'mac', 'Command Shift S'],
    ['Mod+Shift+S', 'windows', 'Control Shift S'],
    ['Mod+Shift+S', 'linux', 'Control Shift S'],
    ['Ctrl+Mod+C', 'mac', 'Control Command C'],
    ['Mod+Alt+U', 'mac', 'Command Option U'],
    ['Mod+Alt+U', 'windows', 'Control Alt U'],
    ['Alt+Shift+K', 'mac', 'Option Shift K'],
    ['Alt+Shift+K', 'windows', 'Alt Shift K'],
    ['Mod+Comma', 'mac', 'Command Comma'],
    ['Mod+Period', 'mac', 'Command Period'],
    ['Mod+Equal', 'windows', 'Control Equals'],
    ['Mod+Minus', 'windows', 'Control Minus'],
    ['Mod+Quote', 'mac', 'Command Quote'],
    ['Mod+Semicolon', 'mac', 'Command Semicolon'],
    ['Mod+Shift+BracketLeft', 'mac', 'Command Shift Left Bracket'],
    ['Mod+BracketRight', 'windows', 'Control Right Bracket'],
    ['Mod+Shift+ArrowUp', 'windows', 'Control Shift Up Arrow'],
    ['Ctrl+Mod+ArrowDown', 'mac', 'Control Command Down Arrow'],
    ['ArrowLeft', 'mac', 'Left Arrow'],
    ['ArrowRight', 'windows', 'Right Arrow'],
    ['Backspace', 'mac', 'Backspace'],
    ['F1', 'windows', 'F1'],
    ['V', 'mac', 'V'],
  ])('spells out %s on %s', (keys, os, spoken) => {
    expect(spokenKeys(keys, os)).toBe(spoken);
  });
});
