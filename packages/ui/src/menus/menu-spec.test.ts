import { describe, expect, it } from 'vitest';
import { APP_COMMANDS, appCommand, isPlanned, type AppCommandId, type CommandState } from '../commands/app-commands';
import { SHORTCUTS, shortcutFor, type Keys } from '../commands/shortcuts';
import type { FileCommandId } from '../document/file-shortcuts';
import type { OsId } from '../shell/platform';
import macMenuFixture from './mac-menu.fixture.json';
import { MENU_BAR, resolveMenu, type MenuEntry, type MenuNode, type SystemRole } from './menu-spec';

const OSES: readonly OsId[] = ['mac', 'windows', 'linux'];
const FILE_IDS: readonly FileCommandId[] = [
  'file.new',
  'file.open',
  'file.save',
  'file.saveAs',
  'file.revert',
  'file.close',
];
const CLEAN: CommandState = {
  dialogOpen: false,
  busy: false,
  canRevert: false,
  canUndo: false,
  undoLabel: null,
  canRedo: false,
  redoLabel: null,
  selectionCount: 0,
};
/** Keys that macOS gives to the system items: Hide, Hide Others, Quit, Minimize, Full Screen, Cut, Copy, Paste. */
const MAC_SYSTEM_KEYS: readonly Keys[] = [
  'Mod+Q',
  'Mod+H',
  'Mod+Alt+H',
  'Mod+M',
  'Ctrl+Mod+F',
  'Mod+X',
  'Mod+C',
  'Mod+V',
];

const entriesOf = (entries: readonly MenuEntry[]): MenuEntry[] =>
  entries.flatMap((entry) => (entry.kind === 'submenu' ? [entry, ...entriesOf(entry.items)] : [entry]));
const itemsOf = (nodes: readonly MenuNode[]): MenuNode[] =>
  nodes.flatMap((node) => (node.kind === 'submenu' ? [node, ...itemsOf(node.items)] : [node]));
const resolved = (os: OsId, state: CommandState = CLEAN) => resolveMenu(MENU_BAR, os, state);
const commandIds = (os: OsId): AppCommandId[] =>
  itemsOf(resolved(os)).flatMap((node) => (node.kind === 'item' ? [node.id] : []));
/** The shape of a menu, without what state changes. */
const shape = (nodes: readonly MenuNode[]): unknown[] =>
  nodes.map((node) =>
    node.kind === 'submenu'
      ? [node.id, shape(node.items)]
      : node.kind === 'item'
        ? node.id
        : node.kind === 'system'
          ? node.role
          : '-',
  );

describe('the menu bar, as specified by #11', () => {
  it('every item maps to an existing command that is built or planned for an issue', () => {
    const ids = entriesOf(MENU_BAR).flatMap((entry) => (entry.kind === 'command' ? [entry.id] : []));
    expect(ids.length).toBeGreaterThan(90);
    const wrong = ids.filter((id) => {
      const command = appCommand(id) as ReturnType<typeof appCommand> | undefined;
      return (
        command === undefined || (isPlanned(command) && !(Number.isInteger(command.planned) && command.planned > 0))
      );
    });
    expect(wrong).toEqual([]);
  });

  it('every command in the table is in the tree: none is forgotten', () => {
    const inTree = new Set(entriesOf(MENU_BAR).flatMap((e) => (e.kind === 'command' ? [e.id] : [])));
    expect(Object.keys(APP_COMMANDS).filter((id) => !inTree.has(id as AppCommandId))).toEqual([]);
  });

  it('every file command is there and built', () => {
    expect(FILE_IDS.filter((id) => isPlanned(appCommand(id)))).toEqual([]);
    expect(commandIds('windows')).toEqual(expect.arrayContaining([...FILE_IDS]));
  });

  it('submenu ids are unique', () => {
    const ids = entriesOf(MENU_BAR).flatMap((e) => (e.kind === 'submenu' ? [e.id] : []));
    expect(ids.length).toBeGreaterThan(10);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(OSES)('%s: no command twice', (os) => {
    const ids = commandIds(os);
    expect(ids.filter((id, i) => ids.indexOf(id) !== i)).toEqual([]);
  });

  it.each(OSES)('%s: no shortcut twice', (os) => {
    // On macOS Cut, Copy and Paste are system roles, whose keys are in MAC_SYSTEM_KEYS.
    const replaced: readonly string[] = os === 'mac' ? ['edit.cut', 'edit.copy', 'edit.paste'] : [];
    const keys: Keys[] = [
      ...(Object.keys(SHORTCUTS) as AppCommandId[]).flatMap((id) =>
        replaced.includes(id) ? [] : (shortcutFor(id, os) ?? []),
      ),
      ...(os === 'mac' ? MAC_SYSTEM_KEYS : []),
    ];
    expect(keys.length).toBeGreaterThan(50);
    expect(keys.filter((key, i) => keys.indexOf(key) !== i)).toEqual([]);
  });

  it('every shortcut belongs to a command in the table', () => {
    expect(Object.keys(SHORTCUTS).filter((id) => !(id in APP_COMMANDS))).toEqual([]);
  });

  it('system items are on macOS only, and Quit is one of them', () => {
    const roles = (os: OsId) => itemsOf(resolved(os)).flatMap((node) => (node.kind === 'system' ? [node.role] : []));
    expect(roles('mac')).toEqual(
      expect.arrayContaining<SystemRole>([
        'quit',
        'hide',
        'hideOthers',
        'showAll',
        'services',
        'minimize',
        'fullscreen',
        'cut',
        'copy',
        'paste',
      ]),
    );
    expect(roles('windows')).toEqual([]);
    expect(roles('linux')).toEqual([]);
  });

  it('has a fixture that equals the resolved macOS bar, which `cargo test` feeds to Rust (ADR 0018 §1)', () => {
    expect(macMenuFixture).toEqual(resolveMenu(MENU_BAR, 'mac', CLEAN));
  });

  it('has Cut, Copy and Paste as system roles on macOS and as commands elsewhere (ADR 0018 §5)', () => {
    const ids = (os: OsId) => itemsOf(resolved(os)).flatMap((node) => (node.kind === 'item' ? [node.id] : []));
    const roles = (os: OsId) => itemsOf(resolved(os)).flatMap((node) => (node.kind === 'system' ? [node.role] : []));
    for (const [id, role] of [
      ['edit.cut', 'cut'],
      ['edit.copy', 'copy'],
      ['edit.paste', 'paste'],
    ] as const) {
      expect(ids('mac')).not.toContain(id);
      expect(roles('mac')).toContain(role);
      for (const os of ['windows', 'linux'] as const) {
        expect(ids(os)).toContain(id);
        expect(roles(os)).not.toContain(role);
      }
    }
  });

  it('has the submenus window and help, which macOS adds its window list and Search field to (ADR 0018 §2)', () => {
    expect(resolved('mac').flatMap((n) => (n.kind === 'submenu' ? [n.id] : []))).toEqual(
      expect.arrayContaining(['window', 'help']),
    );
  });

  it('keeps the PM split: About, Preferences and Exit sit elsewhere per OS', () => {
    const where = (os: OsId, id: AppCommandId) => {
      const top = resolved(os).find((n) => itemsOf([n]).some((m) => m.kind === 'item' && m.id === id));
      return top?.kind === 'submenu' ? top : undefined;
    };
    expect(where('mac', 'app.about')?.id).toBe('app');
    expect(where('windows', 'app.about')?.id).toBe('help');
    expect(where('mac', 'app.preferences')?.id).toBe('app');
    expect(where('linux', 'app.preferences')?.id).toBe('edit');
    expect(where('mac', 'app.exit')).toBeUndefined();
    expect(where('windows', 'app.exit')?.id).toBe('file');
    expect(where('mac', 'window.recordPreview')?.id).toBe('window');
    expect(where('windows', 'window.recordPreview')).toBeUndefined();
  });
});

describe('resolveMenu', () => {
  it('gives each OS its keys and labels', () => {
    const save = (os: OsId) => itemsOf(resolved(os)).find((n) => n.kind === 'item' && n.id === 'file.save');
    const del = (os: OsId) => itemsOf(resolved(os)).find((n) => n.kind === 'item' && n.id === 'edit.delete');
    expect(save('mac')).toMatchObject({ label: 'Save', keys: 'Mod+S', enabled: true, checked: null });
    expect(save('windows')).toMatchObject({ keys: 'Mod+S' });
    expect(del('mac')).toMatchObject({ keys: 'Backspace' });
    expect(del('linux')).toMatchObject({ keys: 'Delete' });
  });

  it('shows state in label, enabled and checked, and a planned item as disabled', () => {
    const state = { ...CLEAN, canUndo: true, undoLabel: 'Move', selectionCount: 1 };
    const find = (id: AppCommandId) => itemsOf(resolved('mac', state)).find((n) => n.kind === 'item' && n.id === id);
    expect(find('edit.undo')).toMatchObject({ label: 'Undo Move', enabled: true });
    expect(find('edit.redo')).toMatchObject({ label: 'Redo', enabled: false });
    expect(find('edit.delete')).toMatchObject({ enabled: true });
    expect(find('object.group')).toMatchObject({ label: 'Group', enabled: false, keys: 'Mod+G', checked: null });
  });

  it('puts the submenus of the PM in order', () => {
    expect(resolved('mac').map((n) => (n.kind === 'submenu' ? n.id : n.kind))).toEqual([
      'app',
      'file',
      'edit',
      'object',
      'plugins',
      'view',
      'window',
      'help',
    ]);
    expect(resolved('windows').map((n) => (n.kind === 'submenu' ? n.id : n.kind))).toEqual([
      'file',
      'edit',
      'object',
      'plugins',
      'view',
      'window',
      'help',
    ]);
  });

  it("the structure doesn't depend on state", () => {
    const busy = {
      ...CLEAN,
      busy: true,
      canRevert: true,
      canUndo: true,
      canRedo: true,
      selectionCount: 4,
      dialogOpen: true,
    };
    for (const os of OSES) {
      expect(shape(resolved(os, busy))).toEqual(shape(resolved(os)));
    }
  });

  it('survives a JSON round trip', () => {
    for (const os of OSES) {
      const menu = resolved(os, { ...CLEAN, canUndo: true, undoLabel: 'Move' });
      expect(JSON.parse(JSON.stringify(menu))).toEqual(menu);
    }
  });

  it('drops separators at an end of a list or next to another, also after dropping entries', () => {
    const sep: MenuEntry = { kind: 'separator' };
    const only = (os: 'mac' | 'other'): MenuEntry => ({ kind: 'command', id: 'app.about', os });
    const entries: MenuEntry[] = [
      sep,
      { kind: 'command', id: 'file.new' },
      sep,
      only('mac'),
      sep,
      { kind: 'command', id: 'file.open' },
      sep,
      sep,
      { kind: 'submenu', id: 's', label: { mac: 'M', other: 'O' }, items: [sep, only('mac'), sep] },
      sep,
    ];

    expect(shape(resolveMenu(entries, 'windows', CLEAN))).toEqual(['file.new', '-', 'file.open', '-', ['s', []]]);
    expect(shape(resolveMenu(entries, 'mac', CLEAN))).toEqual([
      'file.new',
      '-',
      'app.about',
      '-',
      'file.open',
      '-',
      ['s', ['app.about']],
    ]);
    expect(resolveMenu(entries, 'mac', CLEAN).at(-1)).toMatchObject({ label: 'M' });
    expect(resolveMenu(entries, 'linux', CLEAN).at(-1)).toMatchObject({ label: 'O' });
  });

  it('has no separator at an end or next to another, in any real menu', () => {
    const lists = (nodes: readonly MenuNode[]): MenuNode[][] => [
      [...nodes],
      ...nodes.flatMap((n) => (n.kind === 'submenu' ? lists(n.items) : [])),
    ];
    for (const os of OSES) {
      for (const list of lists(resolved(os))) {
        const kinds = list.map((n) => n.kind);
        expect(kinds[0]).not.toBe('separator');
        expect(kinds.at(-1)).not.toBe('separator');
        expect(kinds.join(',')).not.toContain('separator,separator');
      }
    }
  });
});

describe('resolveMenu for a host', () => {
  const ids = (nodes: readonly MenuNode[]) =>
    itemsOf(nodes).flatMap((n) => (n.kind === 'item' ? [n.id] : n.kind === 'submenu' ? [n.id] : []));

  it('the web build has no Exit, nor the separator before it', () => {
    const file = (desktop: boolean) =>
      resolveMenu(MENU_BAR, 'windows', CLEAN, { desktop }).find((n) => n.kind === 'submenu' && n.id === 'file');
    expect(ids([file(true) as MenuNode])).toContain('app.exit');
    expect(ids([file(false) as MenuNode])).not.toContain('app.exit');
    expect((file(false) as { items: MenuNode[] }).items.at(-1)?.kind).not.toBe('separator');
  });

  it('a Mac browser has the other structure with Mac keys', () => {
    const menu = resolveMenu(MENU_BAR, 'mac', CLEAN, { group: 'other', desktop: false });
    expect(menu.map((n) => (n.kind === 'submenu' ? n.id : n.kind))).toEqual([
      'file',
      'edit',
      'object',
      'plugins',
      'view',
      'window',
      'help',
    ]);
    const all = itemsOf(menu);
    expect(all.some((n) => n.kind === 'system')).toBe(false);
    expect(ids(menu)).toEqual(expect.arrayContaining(['app.about', 'app.preferences']));
    expect(ids(menu)).not.toContain('app.exit');
    expect(all.find((n) => n.kind === 'item' && n.id === 'edit.undo')).toMatchObject({ keys: 'Mod+Z' });
    expect(all.find((n) => n.kind === 'item' && n.id === 'edit.delete')).toMatchObject({ keys: 'Backspace' });
  });

  it('defaults to the desktop app of the OS', () => {
    expect(ids(resolveMenu(MENU_BAR, 'linux', CLEAN))).toContain('app.exit');
  });
});
