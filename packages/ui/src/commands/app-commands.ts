// The one list of command ids that menus, the keymap and context menus name (ADR 0017 §1, §2). No React, no DOM.
import type { DocumentRuntime } from '../document/runtime';
import type { FileCommandId } from '../document/file-shortcuts';
import { DELETE_REFUSED } from '../document/strings';
import { PANEL_TITLES, type PanelId } from '../shell/leftPanelState';

/** `other` is Windows and Linux; browsers follow their OS. */
export type PerOs<T> = T | { readonly mac: T; readonly other: T };

/** What enablement and labels read. Primitives only, so two states can be compared field by field. */
export interface CommandState {
  readonly dialogOpen: boolean;
  /** A file command is running. */
  readonly busy: boolean;
  readonly canRevert: boolean;
  readonly canUndo: boolean;
  readonly undoLabel: string | null;
  readonly canRedo: boolean;
  readonly redoLabel: string | null;
  readonly selectionCount: number;
  /** The open left panel. */
  readonly openPanel: PanelId | null;
}

export interface BuiltCommand {
  readonly label: PerOs<string> | ((s: CommandState) => string);
  enabled(s: CommandState): boolean;
  /** Present for a checkable item. */
  checked?(s: CommandState): boolean;
  run(runtime: DocumentRuntime): void;
  readonly planned?: undefined;
}

/** Not built yet: always disabled. `planned` is the issue that builds it. Its entry is replaced there. */
export interface PlannedCommand {
  readonly label: PerOs<string>;
  readonly planned: number;
}

const todo = (label: PerOs<string>, planned: number): PlannedCommand => ({ label, planned });

/**
 * Each does what a click on its toggle does (shell-layout.md section 11.8.1). The label is the verb the click will
 * perform (the two-state rule in `resolveMenu`), and there is no check mark.
 */
const panelCommand = (id: PanelId): BuiltCommand => ({
  label: (s) => `${s.openPanel === id ? 'Hide' : 'Show'} ${PANEL_TITLES[id]} Panel`,
  enabled: () => true, // `isEnabled` still turns it off while a dialog is open
  run: ({ leftPanel }) => leftPanel.togglePanel(id),
});

const fileCommand = (
  id: FileCommandId,
  label: string,
  enabled: (s: CommandState) => boolean = (s) => !s.busy,
): BuiltCommand => ({
  label,
  enabled,
  run: (runtime) => void runtime.run(id), // no `await` before the platform call: a picker needs the click's activation
});

export const APP_COMMANDS = {
  // Built in slice 11a (Exit is slice 11b, #160).
  'file.new': fileCommand('file.new', 'New'),
  'file.open': fileCommand('file.open', 'Open…'),
  'file.save': fileCommand('file.save', 'Save'),
  'file.saveAs': fileCommand('file.saveAs', 'Save As…'),
  'file.revert': fileCommand('file.revert', 'Revert to Saved', (s) => !s.busy && s.canRevert),
  'file.close': fileCommand('file.close', 'Close'),
  // Exit is Close under another name: the same prompt for unsaved changes, then `Platform.window.close` (ADR 0016). The menu
  // lists it on desktop Windows and Linux only; on the web `file.close` just clears the document. Alt+F4 is a hint only.
  'app.exit': fileCommand('file.close', 'Exit'),
  'edit.undo': {
    label: (s) => (s.undoLabel === null ? 'Undo' : `Undo ${s.undoLabel}`),
    enabled: (s) => s.canUndo,
    run: ({ editor }) => void editor.undo(),
  },
  'edit.redo': {
    label: (s) => (s.redoLabel === null ? 'Redo' : `Redo ${s.redoLabel}`),
    enabled: (s) => s.canRedo,
    run: ({ editor }) => void editor.redo(),
  },
  'edit.delete': {
    label: 'Delete',
    enabled: (s) => s.selectionCount > 0,
    run({ editor, showMessage }) {
      const result = editor.dispatch('node.delete', { ids: [...editor.getState().selection.ids] });
      if (!result.ok) {
        // Enabled whenever something is selected, so a refusal says why (docs/ui/app-menu.md section 10).
        const { code } = result.error;
        showMessage(
          code === 'inside_instance' || code === 'master_in_use' ? DELETE_REFUSED[code] : DELETE_REFUSED.other,
        );
      }
    },
  },

  // Planned. Labels are the PM's; "A / B" labels follow the state once built.
  'app.about': todo('About Blank Page', 61),
  'app.preferences': todo('Preferences…', 41),

  'file.clearRecent': todo('Clear Recent', 9),
  'file.import': todo('Import…', 27),
  'file.export.selected': todo('Selected…', 31),
  'file.export.batch': todo('Batch…', 31),
  'file.export.allArtboards': todo('All Artboards…', 31),
  'file.export.prototype': todo('Export HTML Prototype…', 48),
  'file.export.specs': todo('Export Design Specs…', 49),

  'edit.cut': todo('Cut', 26),
  'edit.copy': todo('Copy', 26),
  'edit.paste': todo('Paste', 26),
  'edit.pasteAppearance': todo('Paste Appearance', 26),
  'edit.duplicate': todo('Duplicate', 26),
  'edit.selectAll': todo('Select All', 18),
  'edit.deselectAll': todo('Deselect All', 18),
  'edit.copySvg': todo('Copy as SVG', 26),
  'edit.copyCss': todo('Copy CSS Properties', 26),

  'object.group': todo('Group', 25),
  'object.ungroup': todo('Ungroup', 25),
  'object.maskWithShape': todo('Mask with Shape', 30),
  'object.path.add': todo('Add', 29),
  'object.path.subtract': todo('Subtract', 29),
  'object.path.intersect': todo('Intersect', 29),
  'object.path.excludeOverlap': todo('Exclude Overlap', 29),
  'object.convertToPath': todo('Convert to Path', 28),
  'object.arrange.bringToFront': todo('Bring to Front', 25),
  'object.arrange.bringForward': todo('Bring Forward', 25),
  'object.arrange.sendBackward': todo('Send Backward', 25),
  'object.arrange.sendToBack': todo('Send to Back', 25),
  'object.align.left': todo('Left', 25),
  'object.align.centerH': todo('Center', 25),
  'object.align.right': todo('Right', 25),
  'object.align.top': todo('Top', 25),
  'object.align.middleV': todo('Middle', 25),
  'object.align.bottom': todo('Bottom', 25),
  'object.distribute.horizontal': todo('Horizontally', 25),
  'object.distribute.vertical': todo('Vertically', 25),
  'object.component.make': todo('Make Component', 33),
  'object.component.editMain': todo('Edit Main Component', 33),
  'object.component.backToInstance': todo('Back to Previous Instance', 33),
  'object.repeatGrid.make': todo('Make Repeat Grid', 32),
  'object.scroll.horizontal': todo('Horizontal', 38),
  'object.scroll.vertical': todo('Vertical', 38),
  'object.scroll.both': todo('Both', 38),
  'object.lock': todo('Lock / Unlock', 25),
  'object.hide': todo('Hide / Show', 25),
  'object.rename': todo('Rename', 24),
  'object.addColorToAssets': todo('Add Color to Assets', 35),
  'object.addCharacterStyle': todo('Add Character Style to Assets', 35),

  'plugins.manage': todo('Manage Plugins…', 53),
  'plugins.installFromFile': todo('Install Plugin from File…', 53),
  'plugins.dev.showFolder': todo('Show Develop Folder', 53),
  'plugins.dev.reload': todo('Reload Plugins', 53),

  'view.mode.design': todo('Design Mode', 11),
  'view.mode.prototype': todo('Prototype Mode', 42),
  'view.mode.share': todo('Share Mode', 48),
  'view.zoomIn': todo('Zoom In', 14),
  'view.zoomOut': todo('Zoom Out', 14),
  'view.zoomFit': todo('Zoom to Fit', 14),
  'view.zoomSelection': todo('Zoom to Selection', 14),
  'view.zoom100': todo('100%', 14),
  'view.zoom200': todo('200%', 14),
  'view.layoutGrid': todo('Show / Hide Layout Grid', 19),
  'view.squareGrid': todo('Show / Hide Square Grid', 19),
  'view.guides.toggle': todo('Hide / Show All Guides', 19),
  'view.guides.lock': todo('Lock / Unlock All Guides', 19),
  'view.guides.copy': todo('Copy Guides', 19),
  'view.guides.paste': todo('Paste Guides', 19),
  'view.guides.clear': todo('Clear Guides', 19),
  // Built in slice 12b (#12): the same toggle as the panel buttons.
  'view.panel.layers': panelCommand('layers'),
  'view.panel.assets': panelCommand('assets'),
  'view.panel.plugins': panelCommand('plugins'),

  'window.preview': todo('Preview', 46),
  'window.previewDevice': todo('Preview on Device…', 46),
  'window.recordPreview': todo('Start / Stop Recording', 46),

  'help.docs': todo('Blank Page Help', 59),
  'help.shortcuts': todo('Keyboard Shortcuts…', 12),
  'help.checkUpdates': todo('Check for Updates…', 57),

  // Only the keymap has these (ADR 0020 §2): no menu lists them. Keys reserved now, so E2E has single keys to press.
  'tool.select': todo('Select', 15),
  'tool.rectangle': todo('Rectangle', 15),
  'tool.ellipse': todo('Ellipse', 15),
  'tool.polygon': todo('Polygon', 15),
  'tool.line': todo('Line', 15),
  'tool.pen': todo('Pen', 15),
  'tool.text': todo('Text', 15),
  'tool.artboard': todo('Artboard', 15),
  'tool.zoom': todo('Zoom', 15),
  'view.mode.toggle': todo('Switch Design and Prototype Mode', 42),
} satisfies Record<FileCommandId, BuiltCommand> & Record<string, BuiltCommand | PlannedCommand>;

export type AppCommandId = keyof typeof APP_COMMANDS;

/** The command that toggles each left panel, for its button's tooltip and `aria-keyshortcuts`. */
export const PANEL_COMMANDS: Readonly<Record<PanelId, AppCommandId>> = {
  assets: 'view.panel.assets',
  layers: 'view.panel.layers',
  plugins: 'view.panel.plugins',
};

/** The commands that only the keymap has: bound in both keymap files, in no menu (ADR 0020 §2). */
export const KEYMAP_ONLY: ReadonlySet<AppCommandId> = new Set<AppCommandId>([
  'tool.select',
  'tool.rectangle',
  'tool.ellipse',
  'tool.polygon',
  'tool.line',
  'tool.pen',
  'tool.text',
  'tool.artboard',
  'tool.zoom',
  'view.mode.toggle',
]);

const TABLE: Readonly<Record<AppCommandId, BuiltCommand | PlannedCommand>> = APP_COMMANDS;

export function appCommand(id: AppCommandId): BuiltCommand | PlannedCommand {
  return TABLE[id];
}

export function isPlanned(command: BuiltCommand | PlannedCommand): command is PlannedCommand {
  return command.planned !== undefined;
}

/** Reads the facts that enablement needs, nothing else (ADR 0017 §2). */
export function readCommandState(runtime: DocumentRuntime): CommandState {
  const editor = runtime.editor.getState();
  const session = runtime.session.getState();
  return {
    dialogOpen: runtime.dialogs.getState() !== null,
    busy: session.busy !== null,
    canRevert: session.canRevert,
    canUndo: editor.canUndo,
    undoLabel: editor.undoLabel,
    canRedo: editor.canRedo,
    redoLabel: editor.redoLabel,
    selectionCount: editor.selection.ids.length,
    openPanel: runtime.leftPanel.getState().open,
  };
}

/** Field by field, which is all that `CommandState` holds: primitives. */
export function sameState(a: CommandState, b: CommandState): boolean {
  return (Object.keys(a) as (keyof CommandState)[]).every((key) => a[key] === b[key]);
}

/** Pure: a built command, no dialog open, and its own rule. */
export function isEnabled(id: AppCommandId, state: CommandState): boolean {
  const command = appCommand(id);
  return !isPlanned(command) && !state.dialogOpen && command.enabled(state);
}

export function resolveLabel(label: BuiltCommand['label'], state: CommandState, os: 'mac' | 'other'): string {
  const value = typeof label === 'function' ? label(state) : label;
  return typeof value === 'string' ? value : value[os];
}

export function commandLabel(id: AppCommandId, state: CommandState, os: 'mac' | 'other'): string {
  return resolveLabel(appCommand(id).label, state, os);
}

/**
 * How menus run a command. Checks on fresh state, because a native menu can be out of date, then runs synchronously
 * (a file picker needs the click's user activation). Returns whether it ran.
 */
export function runCommand(id: AppCommandId, runtime: DocumentRuntime): boolean {
  if (!isEnabled(id, readCommandState(runtime))) {
    return false;
  }
  (appCommand(id) as BuiltCommand).run(runtime);
  return true;
}
