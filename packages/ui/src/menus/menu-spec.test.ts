import { describe, expect, it } from 'vitest';
import {
  APP_COMMANDS,
  appCommand,
  isPlanned,
  isRecentItemId,
  KEYMAP_ONLY,
  type AppCommandId,
  type CommandState,
} from '../commands/app-commands';
import { bindings } from '../commands/keymap';
import { shortcutFor, type Keys } from '../commands/shortcuts';
import type { FileCommandId } from '../document/file-shortcuts';
import type { OsId } from '../shell/platform';
import macMenuFixture from './mac-menu.fixture.json';
import {
  CANVAS_EMPTY_MENU,
  CANVAS_SELECTION_MENU,
  MENU_BAR,
  resolveMenu,
  ZOOM_MENU,
  type MenuEntry,
  type MenuNode,
  type SystemRole,
} from './menu-spec';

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
  homeOpen: false,
  busy: false,
  canRevert: false,
  canUndo: false,
  undoLabel: null,
  canRedo: false,
  redoLabel: null,
  selectionCount: 0,
  openPanel: null,
  canZoomIn: true,
  canZoomOut: true,
  hasContent: false,
  zoom: 1,
  recent: [],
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
/** Command ids only: File > Open Recent's rows are positions, not commands. */
const commandIds = (os: OsId): AppCommandId[] =>
  itemsOf(resolved(os)).flatMap((node) => (node.kind === 'item' && !isRecentItemId(node.id) ? [node.id] : []));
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

  it('every command in the table is in a tree, except those only the keymap has: none is forgotten', () => {
    const inTree = new Set(
      [...entriesOf(MENU_BAR), ...entriesOf(ZOOM_MENU)].flatMap((e) => (e.kind === 'command' ? [e.id] : [])),
    );
    expect(
      (Object.keys(APP_COMMANDS) as AppCommandId[]).filter((id) => !inTree.has(id) && !KEYMAP_ONLY.has(id)),
    ).toEqual([]);
  });

  it('no keymap-only command is in the menu bar or a canvas menu (ADR 0020 §2)', () => {
    expect(KEYMAP_ONLY.size).toBe(10);
    for (const tree of [MENU_BAR, CANVAS_SELECTION_MENU, CANVAS_EMPTY_MENU]) {
      const ids = entriesOf(tree).flatMap((e) => (e.kind === 'command' ? [e.id] : []));
      expect(ids.filter((id) => KEYMAP_ONLY.has(id))).toEqual([]);
    }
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
      ...(Object.keys(APP_COMMANDS) as AppCommandId[]).flatMap((id) =>
        replaced.includes(id) ? [] : (shortcutFor(id, os) ?? []),
      ),
      ...(os === 'mac' ? MAC_SYSTEM_KEYS : []),
    ];
    expect(keys.length).toBeGreaterThan(50);
    expect(keys.filter((key, i) => keys.indexOf(key) !== i)).toEqual([]);
  });

  it('every shortcut belongs to a command in the table', () => {
    for (const os of OSES) {
      expect(bindings(os).filter((binding) => !(binding.id in APP_COMMANDS))).toEqual([]);
    }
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

  it('gives the panel rows their keys, a Show or Hide label and no check mark (shell-layout.md 11.8.4)', () => {
    const panelRows = (os: OsId, state: CommandState) =>
      itemsOf(resolved(os, state)).flatMap((node) =>
        node.kind === 'item' && node.id.startsWith('view.panel.')
          ? [{ id: node.id, label: node.label, keys: node.keys, enabled: node.enabled, checked: node.checked }]
          : [],
      );
    for (const os of OSES) {
      expect(panelRows(os, CLEAN)).toEqual([
        { id: 'view.panel.layers', label: 'Show Layers Panel', keys: 'Mod+Y', enabled: true, checked: null },
        { id: 'view.panel.assets', label: 'Show Assets Panel', keys: 'Mod+Shift+Y', enabled: true, checked: null },
        { id: 'view.panel.plugins', label: 'Show Plugins Panel', keys: null, enabled: true, checked: null },
      ]);
      expect(panelRows(os, { ...CLEAN, openPanel: 'layers' }).map((row) => row.label)).toEqual([
        'Hide Layers Panel',
        'Show Assets Panel',
        'Show Plugins Panel',
      ]);
      expect(panelRows(os, { ...CLEAN, openPanel: 'plugins', busy: true }).map((row) => row.label)).toEqual([
        'Show Layers Panel',
        'Show Assets Panel',
        'Hide Plugins Panel',
      ]);
      expect(panelRows(os, { ...CLEAN, dialogOpen: true }).map((row) => row.enabled)).toEqual([false, false, false]);
    }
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

describe('the canvas context menus (docs/ui/context-menus.md section 2)', () => {
  const SELECTED = { ...CLEAN, selectionCount: 1 };
  /** Ids with submenus as `[id, children]` and separators as `-`. */
  const ids = (nodes: readonly MenuNode[]): unknown[] =>
    nodes.map((node) =>
      node.kind === 'submenu' ? [node.id, ids(node.items)] : node.kind === 'item' ? node.id : node.kind,
    );
  const TREES = [
    ['selection', CANVAS_SELECTION_MENU],
    ['empty', CANVAS_EMPTY_MENU],
  ] as const;

  it.each(OSES)('%s: with something selected, these ids in this order', (os) => {
    expect(ids(resolveMenu(CANVAS_SELECTION_MENU, os, SELECTED))).toEqual([
      'edit.cut',
      'edit.copy',
      'edit.paste',
      'edit.pasteAppearance',
      'edit.duplicate',
      'edit.delete',
      'separator',
      'object.group',
      'object.ungroup',
      'object.maskWithShape',
      [
        'object.path',
        ['object.path.add', 'object.path.subtract', 'object.path.intersect', 'object.path.excludeOverlap'],
      ],
      'separator',
      [
        'object.arrange',
        [
          'object.arrange.bringToFront',
          'object.arrange.bringForward',
          'object.arrange.sendBackward',
          'object.arrange.sendToBack',
        ],
      ],
      'separator',
      'object.component.make',
      'object.repeatGrid.make',
      'separator',
      'object.lock',
      'object.hide',
      'separator',
      'edit.copySvg',
      'edit.copyCss',
      'separator',
      'file.export.selected',
    ]);
  });

  it.each(OSES)('%s: with nothing selected, these ids in this order', (os) => {
    expect(ids(resolveMenu(CANVAS_EMPTY_MENU, os, CLEAN))).toEqual([
      'edit.paste',
      'edit.selectAll',
      'separator',
      'view.layoutGrid',
      'view.squareGrid',
      [
        'view.guides',
        ['view.guides.toggle', 'view.guides.lock', 'view.guides.copy', 'view.guides.paste', 'view.guides.clear'],
      ],
      'separator',
      ['view.zoom', ['view.zoomIn', 'view.zoomOut', 'view.zoomFit', 'view.zoom100', 'view.zoom200']],
    ]);
  });

  it.each(TREES)('%s: no command or submenu id twice, no system items and no OS- or host-only entries', (_n, tree) => {
    const all = entriesOf(tree);
    const keys = all.flatMap((e) => (e.kind === 'command' || e.kind === 'submenu' ? [e.id] : []));
    expect(keys.filter((key, i) => keys.indexOf(key) !== i)).toEqual([]);
    expect(all.filter((e) => e.kind === 'system')).toEqual([]);
    expect(all.filter((e) => e.os !== undefined || e.host !== undefined)).toEqual([]);
  });

  it.each(TREES)('%s: every id is a command in the table', (_n, tree) => {
    const commands = entriesOf(tree).flatMap((e) => (e.kind === 'command' ? [e.id] : []));
    expect(commands.filter((id) => !(id in APP_COMMANDS))).toEqual([]);
  });

  it('shares Path, Arrange and Guides with the menu bar', () => {
    const subOf = (tree: readonly MenuEntry[], id: string) =>
      entriesOf(tree).find((e) => e.kind === 'submenu' && e.id === id);
    expect(subOf(CANVAS_SELECTION_MENU, 'object.path')).toBe(subOf(MENU_BAR, 'object.path'));
    expect(subOf(CANVAS_SELECTION_MENU, 'object.arrange')).toBe(subOf(MENU_BAR, 'object.arrange'));
    expect(subOf(CANVAS_EMPTY_MENU, 'view.guides')).toBe(subOf(MENU_BAR, 'view.guides'));
  });

  it('says "Export Selected…" here, and "Selected…" inside the bar’s Export', () => {
    const label = (nodes: readonly MenuNode[], id: string) =>
      itemsOf(nodes).find((n): n is Extract<MenuNode, { kind: 'item' }> => n.kind === 'item' && n.id === id)?.label;
    for (const os of OSES) {
      expect(label(resolveMenu(CANVAS_SELECTION_MENU, os, SELECTED), 'file.export.selected')).toBe('Export Selected…');
      expect(label(resolveMenu(MENU_BAR, os, SELECTED), 'file.export.selected')).toBe('Selected…');
    }
  });

  it('a label override may differ per OS', () => {
    const tree: MenuEntry[] = [{ kind: 'command', id: 'edit.delete', label: { mac: 'M', other: 'O' } }];
    expect(itemsOf(resolveMenu(tree, 'mac', SELECTED))[0]).toMatchObject({ label: 'M', enabled: true });
    expect(itemsOf(resolveMenu(tree, 'windows', SELECTED))[0]).toMatchObject({ label: 'O', enabled: true });
  });

  it('Cut, Copy and Paste are commands on macOS too, and only Delete and the zoom commands are enabled today', () => {
    const selected = itemsOf(resolveMenu(CANVAS_SELECTION_MENU, 'mac', SELECTED));
    expect(selected.filter((n) => n.kind === 'item' && n.enabled).map((n) => n.kind === 'item' && n.id)).toEqual([
      'edit.delete',
    ]);
    expect(selected.find((n) => n.kind === 'item' && n.id === 'edit.cut')).toMatchObject({ keys: 'Mod+X' });
    // Zoom to Fit is off on an empty page (#14, slice 14a).
    const empty = itemsOf(resolveMenu(CANVAS_EMPTY_MENU, 'windows', CLEAN));
    expect(empty.filter((n) => n.kind === 'item' && n.enabled).map((n) => n.kind === 'item' && n.id)).toEqual([
      'view.zoomIn',
      'view.zoomOut',
      'view.zoom100',
      'view.zoom200',
    ]);
  });
});

describe('the zoom dropdown (docs/ui/canvas-navigation.md section 6)', () => {
  const items = (state: CommandState, os: OsId = 'windows') => resolveMenu(ZOOM_MENU, os, state);
  const rows = (nodes: readonly MenuNode[]) =>
    nodes.filter((n): n is Extract<MenuNode, { kind: 'item' }> => n.kind === 'item');
  const checked = (zoom: number) =>
    rows(items({ ...CLEAN, zoom })).flatMap((n) => (n.checked === true ? [n.label] : []));

  it('lists the steps, the fits and the five presets, with separators between the groups', () => {
    expect(items(CLEAN).map((n) => (n.kind === 'item' ? n.label : n.kind))).toEqual([
      'Zoom In',
      'Zoom Out',
      'separator',
      'Zoom to Fit',
      'Zoom to Selection',
      'separator',
      '25%',
      '50%',
      '100%',
      '200%',
      '400%',
    ]);
    expect(rows(items(CLEAN)).map((n) => n.id)).toEqual([
      'view.zoomIn',
      'view.zoomOut',
      'view.zoomFit',
      'view.zoomSelection',
      'view.zoom25',
      'view.zoom50',
      'view.zoom100',
      'view.zoom200',
      'view.zoom400',
    ]);
  });

  it('shows the keymap keys, on 100% and 200% only among the presets', () => {
    const keys = Object.fromEntries(rows(items(CLEAN)).map((n) => [n.id, n.keys]));
    expect(keys).toEqual({
      'view.zoomIn': 'Mod+Equal',
      'view.zoomOut': 'Mod+Minus',
      'view.zoomFit': 'Mod+0',
      'view.zoomSelection': 'Mod+3',
      'view.zoom25': null,
      'view.zoom50': null,
      'view.zoom100': 'Mod+1',
      'view.zoom200': 'Mod+2',
      'view.zoom400': null,
    });
  });

  it('checks the preset equal to the zoom, within a hundredth of a percentage point, and none between presets', () => {
    expect(checked(1)).toEqual(['100%']);
    expect(checked(0.25)).toEqual(['25%']);
    expect(checked(4)).toEqual(['400%']);
    expect(checked(1.00001)).toEqual(['100%']);
    expect(checked(1.0001)).toEqual([]);
    expect(checked(0.99)).toEqual([]);
    expect(checked(0.3333)).toEqual([]);
  });

  it('checks only the presets: the other rows are plain items', () => {
    const nodes = rows(items(CLEAN));
    expect(nodes.filter((n) => n.checked === null).map((n) => n.id)).toEqual([
      'view.zoomIn',
      'view.zoomOut',
      'view.zoomFit',
      'view.zoomSelection',
    ]);
    // The same commands elsewhere show no check.
    const view = itemsOf(resolveMenu(CANVAS_EMPTY_MENU, 'windows', CLEAN));
    expect(view.filter((n) => n.kind === 'item').every((n) => n.kind === 'item' && n.checked !== true)).toBe(true);
  });

  it('enables the steps and fits by state, and the presets always', () => {
    const enabled = (state: CommandState) => Object.fromEntries(rows(items(state)).map((n) => [n.id, n.enabled]));
    expect(enabled({ ...CLEAN, canZoomIn: false })).toMatchObject({ 'view.zoomIn': false, 'view.zoomOut': true });
    expect(enabled({ ...CLEAN, canZoomOut: false })).toMatchObject({ 'view.zoomIn': true, 'view.zoomOut': false });
    expect(enabled({ ...CLEAN, hasContent: false, selectionCount: 0 })).toMatchObject({
      'view.zoomFit': false,
      'view.zoomSelection': false,
    });
    expect(enabled({ ...CLEAN, hasContent: true, selectionCount: 1 })).toMatchObject({
      'view.zoomFit': true,
      'view.zoomSelection': true,
    });
    const presets = Object.entries(enabled({ ...CLEAN, canZoomIn: false, hasContent: false })).filter(([id]) =>
      /zoom\d+$/.test(id),
    );
    expect(presets).toHaveLength(5);
    expect(presets.every(([, on]) => on)).toBe(true);
  });

  it('disables every row while a dialog is open', () => {
    expect(
      rows(items({ ...CLEAN, dialogOpen: true, hasContent: true, selectionCount: 1 })).some((n) => n.enabled),
    ).toBe(false);
  });
});

describe('File > Open Recent (docs/ui/open-recent.md sections 1 to 3)', () => {
  const recentPanel = (state: CommandState, os: OsId = 'windows') => {
    const file = resolveMenu(MENU_BAR, os, state).find((node) => node.kind === 'submenu' && node.id === 'file');
    const sub = (file as Extract<MenuNode, { kind: 'submenu' }>).items.find(
      (node) => node.kind === 'submenu' && node.id === 'file.openRecent',
    );
    return (sub as Extract<MenuNode, { kind: 'submenu' }>).items;
  };
  const three = [
    { id: 'c', name: 'Checkout.bp', openedAt: 3 },
    { id: 'b', name: 'Landing page.bp', openedAt: 2 },
    { id: 'a', name: 'Alpha.bp', openedAt: 1 },
  ];

  it('empty: a disabled No Recent Files, a separator and a disabled Clear', () => {
    expect(recentPanel(CLEAN)).toEqual([
      { kind: 'item', id: 'file.openRecent.none', label: 'No Recent Files', keys: null, enabled: false, checked: null },
      { kind: 'separator' },
      { kind: 'item', id: 'file.clearRecent', label: 'Clear Recent', keys: null, enabled: false, checked: null },
    ]);
    expect(recentPanel(CLEAN, 'mac').at(-1)).toMatchObject({ label: 'Clear Menu' });
  });

  it('lists the entries newest first, with position ids, and an enabled Clear', () => {
    const items = recentPanel({ ...CLEAN, recent: three });
    expect(items.map((node) => (node.kind === 'item' ? [node.id, node.label, node.enabled, node.keys] : '-'))).toEqual([
      ['file.openRecent.0', 'Checkout.bp', true, null],
      ['file.openRecent.1', 'Landing page.bp', true, null],
      ['file.openRecent.2', 'Alpha.bp', true, null],
      '-',
      ['file.clearRecent', 'Clear Recent', true, null],
    ]);
  });

  it.each<[string, Partial<CommandState>]>([
    ['busy', { busy: true }],
    ['a dialog open', { dialogOpen: true }],
  ])('disables every row with %s', (_name, state) => {
    expect(recentPanel({ ...CLEAN, ...state, recent: three }).some((n) => n.kind === 'item' && n.enabled)).toBe(false);
  });

  it('cuts a long name in the middle, keeping .bp, and cleans it', () => {
    const long = `${'a'.repeat(252)}.bp`;
    const override = String.fromCodePoint(0x202e);
    const [first, second] = recentPanel({
      ...CLEAN,
      recent: [
        { id: 'x', name: long, openedAt: 2 },
        { id: 'y', name: `Land${override}ing.bp`, openedAt: 1 },
      ],
    });
    const label = (first as { label: string }).label;
    expect(Array.from(label)).toHaveLength(80);
    expect(label).toContain('…');
    expect(label.endsWith('.bp')).toBe(true);
    expect((second as { label: string }).label).toBe('Landing.bp');
  });

  it('adds the folders to equal names on desktop, and nothing on the web', () => {
    const desktop = [
      { id: 'c', name: 'Index.bp', location: '/Users/me/Shop/Mobile', openedAt: 3 },
      { id: 'b', name: 'Index.bp', location: '/Users/me/Site/Mobile', openedAt: 2 },
      { id: 'a', name: 'Alpha.bp', location: '/Users/me', openedAt: 1 },
    ];
    const labels = (state: CommandState) =>
      recentPanel(state, 'mac').flatMap((node) => (node.kind === 'item' ? [node.label] : []));
    expect(labels({ ...CLEAN, recent: desktop })).toEqual([
      'Index.bp \u2014 Shop/Mobile',
      'Index.bp \u2014 Site/Mobile',
      'Alpha.bp',
      'Clear Menu',
    ]);
    const web = desktop.map(({ id, name, openedAt }) => ({ id, name, openedAt }));
    expect(labels({ ...CLEAN, recent: web })).toEqual(['Index.bp', 'Index.bp', 'Alpha.bp', 'Clear Menu']);
  });

  it('keeps every label under the 200 characters the native menu takes, whatever the path', () => {
    const name = `${'n'.repeat(252)}.bp`;
    const folder = 'f'.repeat(255);
    const recent = [0, 1].map((n) => ({
      id: `e${n}`,
      name,
      location: `/${folder}/${n}${folder}/${folder}`.slice(0, 4096),
      openedAt: n,
    }));
    for (const node of recentPanel({ ...CLEAN, recent }, 'mac')) {
      if (node.kind === 'item') {
        expect(Array.from(node.label).length).toBeLessThan(200);
      }
    }
  });

  it('survives a JSON round trip with entries', () => {
    const menu = resolveMenu(MENU_BAR, 'mac', { ...CLEAN, recent: three });
    expect(JSON.parse(JSON.stringify(menu))).toEqual(menu);
  });
});
