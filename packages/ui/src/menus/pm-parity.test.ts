// The PM's menu tree (issue #11, comment 7742392665), written out by hand, so a typo in the keymap files,
// `app-commands.ts` or `menu-spec.ts` fails here. Not derived from the code.
import { describe, expect, it } from 'vitest';
import { APP_COMMANDS, KEYMAP_ONLY, type AppCommandId, type CommandState } from '../commands/app-commands';
import { shortcutFor, type Keys } from '../commands/shortcuts';
import type { OsId } from '../shell/platform';
import { MENU_BAR, resolveMenu, type MenuNode } from './menu-spec';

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

/** [command, macOS key, Windows and Linux key]. Mod is Cmd on macOS and Ctrl elsewhere. */
const KEYS: readonly (readonly [AppCommandId, Keys | null, Keys | null])[] = [
  ['file.new', 'Mod+N', 'Mod+N'],
  ['file.open', 'Mod+O', 'Mod+O'],
  ['file.close', 'Mod+W', 'Mod+W'],
  ['file.save', 'Mod+S', 'Mod+S'],
  ['file.saveAs', 'Mod+Shift+S', 'Mod+Shift+S'],
  ['file.import', 'Mod+Shift+I', 'Mod+Shift+I'],
  ['file.export.selected', 'Mod+E', 'Mod+E'],
  ['file.export.batch', 'Mod+Shift+E', 'Mod+Shift+E'],
  ['edit.undo', 'Mod+Z', 'Mod+Z'],
  ['edit.redo', 'Mod+Shift+Z', 'Mod+Shift+Z'],
  ['edit.cut', 'Mod+X', 'Mod+X'],
  ['edit.copy', 'Mod+C', 'Mod+C'],
  ['edit.paste', 'Mod+V', 'Mod+V'],
  ['edit.pasteAppearance', 'Mod+Alt+V', 'Mod+Alt+V'],
  ['edit.duplicate', 'Mod+D', 'Mod+D'],
  ['edit.delete', 'Backspace', 'Delete'],
  ['edit.selectAll', 'Mod+A', 'Mod+A'],
  ['edit.deselectAll', 'Mod+Shift+A', 'Mod+Shift+A'],
  ['object.group', 'Mod+G', 'Mod+G'],
  ['object.ungroup', 'Mod+Shift+G', 'Mod+Shift+G'],
  ['object.maskWithShape', 'Mod+Shift+M', 'Mod+Shift+M'],
  ['object.path.add', 'Mod+Alt+U', 'Mod+Alt+U'],
  ['object.path.subtract', 'Mod+Alt+S', 'Mod+Alt+S'],
  ['object.path.intersect', 'Mod+Alt+I', 'Mod+Alt+I'],
  ['object.path.excludeOverlap', 'Mod+Alt+X', 'Mod+Alt+X'],
  ['object.convertToPath', 'Mod+8', 'Mod+8'],
  ['object.arrange.bringToFront', 'Mod+Shift+BracketRight', 'Mod+Shift+BracketRight'],
  ['object.arrange.bringForward', 'Mod+BracketRight', 'Mod+BracketRight'],
  ['object.arrange.sendBackward', 'Mod+BracketLeft', 'Mod+BracketLeft'],
  ['object.arrange.sendToBack', 'Mod+Shift+BracketLeft', 'Mod+Shift+BracketLeft'],
  ['object.align.left', 'Ctrl+Mod+ArrowLeft', 'Mod+Shift+ArrowLeft'],
  ['object.align.centerH', 'Ctrl+Mod+C', 'Shift+C'],
  ['object.align.right', 'Ctrl+Mod+ArrowRight', 'Mod+Shift+ArrowRight'],
  ['object.align.top', 'Ctrl+Mod+ArrowUp', 'Mod+Shift+ArrowUp'],
  ['object.align.middleV', 'Ctrl+Mod+M', 'Shift+M'],
  ['object.align.bottom', 'Ctrl+Mod+ArrowDown', 'Mod+Shift+ArrowDown'],
  ['object.distribute.horizontal', 'Ctrl+Mod+H', 'Mod+Shift+H'],
  ['object.distribute.vertical', 'Ctrl+Mod+V', 'Mod+Shift+V'],
  ['object.component.make', 'Mod+K', 'Mod+K'],
  ['object.component.editMain', 'Mod+Shift+K', 'Mod+Shift+K'],
  ['object.component.backToInstance', 'Alt+Shift+K', 'Alt+Shift+K'],
  ['object.repeatGrid.make', 'Mod+R', 'Mod+R'],
  ['object.scroll.horizontal', 'Mod+Shift+H', 'Alt+Shift+H'],
  ['object.scroll.vertical', 'Mod+Shift+V', 'Alt+Shift+V'],
  ['object.scroll.both', 'Mod+Shift+D', 'Alt+Shift+D'],
  ['object.lock', 'Mod+L', 'Mod+L'],
  ['object.hide', 'Mod+Comma', 'Mod+Comma'],
  ['object.rename', 'Mod+Alt+R', 'Mod+Alt+R'],
  ['object.addColorToAssets', 'Mod+Shift+C', 'Mod+Shift+C'],
  ['view.mode.design', 'Alt+1', 'Alt+1'],
  ['view.mode.prototype', 'Alt+2', 'Alt+2'],
  ['view.mode.share', 'Alt+3', 'Alt+3'],
  ['view.zoomIn', 'Mod+Equal', 'Mod+Equal'],
  ['view.zoomOut', 'Mod+Minus', 'Mod+Minus'],
  ['view.zoomFit', 'Mod+0', 'Mod+0'],
  ['view.zoomSelection', 'Mod+3', 'Mod+3'],
  ['view.zoom100', 'Mod+1', 'Mod+1'],
  ['view.zoom200', 'Mod+2', 'Mod+2'],
  ['view.layoutGrid', 'Mod+Shift+Quote', 'Mod+Shift+Quote'],
  ['view.squareGrid', 'Mod+Quote', 'Mod+Quote'],
  ['view.guides.toggle', 'Mod+Semicolon', 'Mod+Semicolon'],
  ['view.guides.lock', 'Mod+Shift+Semicolon', 'Mod+Shift+Semicolon'],
  ['view.panel.layers', 'Mod+Y', 'Mod+Y'],
  ['view.panel.assets', 'Mod+Shift+Y', 'Mod+Shift+Y'],
  ['window.preview', 'Mod+Enter', 'Mod+Enter'],
  ['window.recordPreview', 'Ctrl+Mod+R', null],
  ['help.docs', null, 'F1'],
];

/** One line per node: indentation is depth; items are `label (id)`; system items `[role]`; separators `-`. */
function render(nodes: readonly MenuNode[], depth = 0): string[] {
  const pad = '  '.repeat(depth);
  return nodes.flatMap((node) => {
    switch (node.kind) {
      case 'separator':
        return [`${pad}-`];
      case 'system':
        return [`${pad}[${node.role}]`];
      case 'item':
        return [`${pad}${node.label} (${node.id})`];
      case 'submenu':
        return [`${pad}${node.label} <${node.id}>`, ...render(node.items, depth + 1)];
    }
  });
}

/** Clear Recent is "Clear Menu" in the macOS structure (docs/ui/open-recent.md section 1); the list starts empty. */
const fileMenu = (clear: string) => [
  'File <file>',
  '  New (file.new)',
  '  New from Home… (file.newFromHome)',
  '  Open… (file.open)',
  '  Open Recent <file.openRecent>',
  '    No Recent Files (file.openRecent.none)',
  '    -',
  `    ${clear} (file.clearRecent)`,
  '  -',
  '  Close (file.close)',
  '  Save (file.save)',
  '  Save As… (file.saveAs)',
  '  Revert to Saved (file.revert)',
  '  -',
  '  Import… (file.import)',
  '  Export <file.export>',
  '    Selected… (file.export.selected)',
  '    Batch… (file.export.batch)',
  '    All Artboards… (file.export.allArtboards)',
  '  Export HTML Prototype… (file.export.prototype)',
  '  Export Design Specs… (file.export.specs)',
];
const EDIT = [
  'Edit <edit>',
  '  Undo (edit.undo)',
  '  Redo (edit.redo)',
  '  -',
  '  Cut (edit.cut)',
  '  Copy (edit.copy)',
  '  Paste (edit.paste)',
  '  Paste Appearance (edit.pasteAppearance)',
  '  Duplicate (edit.duplicate)',
  '  Delete (edit.delete)',
  '  -',
  '  Select All (edit.selectAll)',
  '  Deselect All (edit.deselectAll)',
  '  -',
  '  Copy as SVG (edit.copySvg)',
  '  Copy CSS Properties (edit.copyCss)',
];
const MIDDLE = [
  'Object <object>',
  '  Group (object.group)',
  '  Ungroup (object.ungroup)',
  '  Mask with Shape (object.maskWithShape)',
  '  -',
  '  Path <object.path>',
  '    Add (object.path.add)',
  '    Subtract (object.path.subtract)',
  '    Intersect (object.path.intersect)',
  '    Exclude Overlap (object.path.excludeOverlap)',
  '  Convert to Path (object.convertToPath)',
  '  -',
  '  Arrange <object.arrange>',
  '    Bring to Front (object.arrange.bringToFront)',
  '    Bring Forward (object.arrange.bringForward)',
  '    Send Backward (object.arrange.sendBackward)',
  '    Send to Back (object.arrange.sendToBack)',
  '  Align <object.align>',
  '    Left (object.align.left)',
  '    Center (object.align.centerH)',
  '    Right (object.align.right)',
  '    Top (object.align.top)',
  '    Middle (object.align.middleV)',
  '    Bottom (object.align.bottom)',
  '  Distribute <object.distribute>',
  '    Horizontally (object.distribute.horizontal)',
  '    Vertically (object.distribute.vertical)',
  '  -',
  '  Make Component (object.component.make)',
  '  Edit Main Component (object.component.editMain)',
  '  Back to Previous Instance (object.component.backToInstance)',
  '  Make Repeat Grid (object.repeatGrid.make)',
  '  Scroll Group <object.scroll>',
  '    Horizontal (object.scroll.horizontal)',
  '    Vertical (object.scroll.vertical)',
  '    Both (object.scroll.both)',
  '  -',
  '  Lock / Unlock (object.lock)',
  '  Hide / Show (object.hide)',
  '  Rename (object.rename)',
  '  -',
  '  Add Color to Assets (object.addColorToAssets)',
  '  Add Character Style to Assets (object.addCharacterStyle)',
  'Plugins <plugins>',
  '  Manage Plugins… (plugins.manage)',
  '  Install Plugin from File… (plugins.installFromFile)',
  '  -',
  '  Development <plugins.dev>',
  '    Show Develop Folder (plugins.dev.showFolder)',
  '    Reload Plugins (plugins.dev.reload)',
  'View <view>',
  '  Design Mode (view.mode.design)',
  '  Prototype Mode (view.mode.prototype)',
  '  Share Mode (view.mode.share)',
  '  -',
  '  Zoom In (view.zoomIn)',
  '  Zoom Out (view.zoomOut)',
  '  Zoom to Fit (view.zoomFit)',
  '  Zoom to Selection (view.zoomSelection)',
  '  100% (view.zoom100)',
  '  200% (view.zoom200)',
  '  -',
  '  Show / Hide Layout Grid (view.layoutGrid)',
  '  Show / Hide Square Grid (view.squareGrid)',
  '  Guides <view.guides>',
  '    Hide / Show All Guides (view.guides.toggle)',
  '    Lock / Unlock All Guides (view.guides.lock)',
  '    Copy Guides (view.guides.copy)',
  '    Paste Guides (view.guides.paste)',
  '    Clear Guides (view.guides.clear)',
  '  -',
  // Built in slice 12b: the label is the verb a click performs, here with every panel closed (shell-layout.md 11.8.4).
  '  Show Layers Panel (view.panel.layers)',
  '  Show Assets Panel (view.panel.assets)',
  '  Show Plugins Panel (view.panel.plugins)',
];

/** On macOS, Cut, Copy and Paste are the system's own items (ADR 0018 §5). */
const MAC_EDIT = EDIT.map((line) => {
  const role = /^ {2}(Cut|Copy|Paste) \(edit\.\w+\)$/.exec(line)?.[1];
  return role === undefined ? line : `  [${role.toLowerCase()}]`;
});

const MAC = [
  'Blank Page <app>',
  '  About Blank Page (app.about)',
  '  -',
  '  Preferences… (app.preferences)',
  '  -',
  '  [services]',
  '  -',
  '  [hide]',
  '  [hideOthers]',
  '  [showAll]',
  '  -',
  '  [quit]',
  ...fileMenu('Clear Menu'),
  ...MAC_EDIT,
  ...MIDDLE,
  '  -',
  '  [fullscreen]',
  'Window <window>',
  '  Preview (window.preview)',
  '  Preview on Device… (window.previewDevice)',
  '  Start / Stop Recording (window.recordPreview)',
  '  -',
  '  [minimize]',
  '  [zoom]',
  '  -',
  '  [bringAllToFront]',
  'Help <help>',
  '  Blank Page Help (help.docs)',
  '  Keyboard Shortcuts… (help.shortcuts)',
  '  -',
  '  Check for Updates… (help.checkUpdates)',
];
const OTHER = [
  ...fileMenu('Clear Recent'),
  '  -',
  '  Exit (app.exit)',
  ...EDIT,
  '  -',
  '  Preferences… (app.preferences)',
  ...MIDDLE,
  'Window <window>',
  '  Preview (window.preview)',
  '  Preview on Device… (window.previewDevice)',
  'Help <help>',
  '  Blank Page Help (help.docs)',
  '  Keyboard Shortcuts… (help.shortcuts)',
  '  -',
  '  Check for Updates… (help.checkUpdates)',
  '  -',
  '  About Blank Page (app.about)',
];

describe("the PM's tree, written out", () => {
  it("has the PM's accelerator of every command on macOS", () => {
    expect(KEYS.map(([id]) => [id, shortcutFor(id, 'mac')])).toEqual(KEYS.map(([id, mac]) => [id, mac]));
  });

  it.each<OsId>(['windows', 'linux'])("has the PM's accelerator of every command on %s", (os) => {
    expect(KEYS.map(([id]) => [id, shortcutFor(id, os)])).toEqual(KEYS.map(([id, , other]) => [id, other]));
  });

  it('has no accelerator on any other command, on any OS, except those only the keymap has (ADR 0020 §2)', () => {
    const listed = new Set(KEYS.map(([id]) => id));
    const others = (Object.keys(APP_COMMANDS) as AppCommandId[]).filter(
      (id) => !listed.has(id) && !KEYMAP_ONLY.has(id),
    );
    expect(others).toContain('file.revert');
    expect(others).toContain('app.preferences');
    expect(others).toContain('app.exit');
    for (const os of ['mac', 'windows', 'linux'] as const) {
      expect(others.filter((id) => shortcutFor(id, os) !== null)).toEqual([]);
    }
  });

  it('lists the menu on macOS: labels, ids, order, separators and submenus', () => {
    // Labels and ids as in the PM's tables, with the OS items as system roles.
    expect(render(resolveMenu(MENU_BAR, 'mac', CLEAN))).toEqual(MAC);
  });

  it.each<OsId>(['windows', 'linux'])('lists the menu on %s', (os) => {
    expect(render(resolveMenu(MENU_BAR, os, CLEAN))).toEqual(OTHER);
  });
});
