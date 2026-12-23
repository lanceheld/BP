// The one list of command ids that menus, the keymap and context menus name (ADR 0017 §1, §2). No React, no DOM.
import type { DocumentRuntime } from '../document/runtime';
import type { FileCommandId } from '../document/file-shortcuts';
import { DELETE_REFUSED } from '../document/strings';
import { PANEL_TITLES, type PanelId } from '../shell/leftPanelState';
import { canZoomIn, canZoomOut, hasVisibleContent, zoomFit, zoomSelection, zoomStep, zoomTo } from '../canvas/zoom';
import type { Viewport } from '@bp/render';
import type { RecentFile } from '@bp/platform';

/** `other` is Windows and Linux; browsers follow their OS. */
export type PerOs<T> = T | { readonly mac: T; readonly other: T };

/**
 * What enablement and labels read. Primitives, and one frozen array that stays the same object until it changes, so
 * two states can be compared field by field.
 */
export interface CommandState {
  readonly dialogOpen: boolean;
  /** The Home screen covers the document. */
  readonly homeOpen: boolean;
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
  /** The zoom is below the highest (Zoom In) or above the lowest (Zoom Out). */
  readonly canZoomIn: boolean;
  readonly canZoomOut: boolean;
  /** The shown page has something visible to fit (Zoom to Fit). */
  readonly hasContent: boolean;
  /** The view's zoom as a factor (1 is 100%): the dropdown's preset rows are checked from it. */
  readonly zoom: number;
  /** File > Open Recent's entries, newest first: the recent files store's frozen array (ADR 0022 §6). */
  readonly recent: readonly RecentFile[];
}

export interface BuiltCommand {
  readonly label: PerOs<string> | ((s: CommandState) => string);
  enabled(s: CommandState): boolean;
  /**
   * Present for a checkable item. A menu shows the check only on an entry that asks for it (`radio` in `menu-spec`), so a
   * command listed elsewhere (the View menu's 100%) stays a plain item.
   */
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

/** A zoom command (docs/ui/canvas-navigation.md section 2): sets the view store's viewport, if there is one to set. */
const zoomCommand = (
  label: string,
  enabled: (s: CommandState) => boolean,
  next: (runtime: DocumentRuntime) => Viewport | null,
): BuiltCommand => ({
  label,
  enabled,
  run(runtime) {
    const viewport = next(runtime);
    if (viewport !== null) {
      runtime.view.setViewport(viewport);
    }
  },
});

/** How close the zoom has to be to a preset, in percentage points, to count as it (a wheel zoom to 100.001% is 100%). */
const PRESET_TOLERANCE = 0.005;

/** A preset zoom level (docs/ui/canvas-navigation.md section 6): sets that zoom about the canvas center. */
const presetCommand = (percent: number): BuiltCommand => ({
  ...zoomCommand(
    `${percent}%`,
    () => true,
    ({ view }) => zoomTo(view.getState(), percent / 100),
  ),
  checked: (s) => Math.abs(s.zoom * 100 - percent) <= PRESET_TOLERANCE,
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
  'file.newFromHome': {
    label: 'New from Home…',
    enabled: (s) => !s.busy && !s.homeOpen,
    run: ({ home }) => home.show(),
  },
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

  // Built in slice 9c-1 (ADR 0022 §6): "Clear Menu" in the macOS structure (docs/ui/open-recent.md section 1).
  'file.clearRecent': {
    label: { mac: 'Clear Menu', other: 'Clear Recent' },
    enabled: (s) => !s.busy && s.recent.length > 0,
    run: ({ recent }) => void recent.clear(),
  },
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
  // Built in slice 14a (#14): anchored at the canvas center, or fitting content or the selection.
  'view.zoomIn': zoomCommand(
    'Zoom In',
    (s) => s.canZoomIn,
    ({ view }) => zoomStep(view.getState(), 1),
  ),
  'view.zoomOut': zoomCommand(
    'Zoom Out',
    (s) => s.canZoomOut,
    ({ view }) => zoomStep(view.getState(), -1),
  ),
  'view.zoomFit': zoomCommand(
    'Zoom to Fit',
    (s) => s.hasContent,
    ({ view, editor }) => zoomFit(view.getState(), editor.getState().document),
  ),
  'view.zoomSelection': zoomCommand(
    'Zoom to Selection',
    (s) => s.selectionCount > 0,
    ({ view, editor }) => {
      const { document, selection } = editor.getState();
      return zoomSelection(view.getState(), document, selection.ids);
    },
  ),
  'view.zoom100': presetCommand(100),
  'view.zoom200': presetCommand(200),
  // Built in slice 14c: only the zoom dropdown lists these three (no key, no menu bar entry).
  'view.zoom25': presetCommand(25),
  'view.zoom50': presetCommand(50),
  'view.zoom400': presetCommand(400),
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
  // Built in slice 12d: the window that lists the keymap (docs/ui/keyboard-shortcuts-window.md). Not while a file
  // command runs, which may need the dialog slot for a prompt or an error.
  'help.shortcuts': {
    label: 'Keyboard Shortcuts…',
    enabled: (s) => !s.busy,
    run: ({ dialogs }) => dialogs.showShortcuts(),
  },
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
  const view = runtime.view.getState();
  return {
    dialogOpen: runtime.dialogs.getState() !== null || runtime.recovery.blocking(),
    homeOpen: runtime.home.getState(),
    busy: session.busy !== null,
    canRevert: session.canRevert,
    canUndo: editor.canUndo,
    undoLabel: editor.undoLabel,
    canRedo: editor.canRedo,
    redoLabel: editor.redoLabel,
    selectionCount: editor.selection.ids.length,
    openPanel: runtime.leftPanel.getState().open,
    canZoomIn: canZoomIn(view),
    canZoomOut: canZoomOut(view),
    hasContent: hasVisibleContent(editor.document),
    zoom: view.viewport.zoom,
    recent: runtime.recent.getEntries(),
  };
}

/** Field by field: primitives by value, the recent list by identity (the store keeps one array until it changes). */
export function sameState(a: CommandState, b: CommandState): boolean {
  return (Object.keys(a) as (keyof CommandState)[]).every((key) => a[key] === b[key]);
}

/**
 * What works while the Home screen is open (docs/ui/home-screen.md section 6): everything else acts on the document,
 * which isn't visible. Open Recent's rows are not commands and stay enabled.
 */
const WORKS_ON_HOME: ReadonlySet<AppCommandId> = new Set<AppCommandId>([
  'file.new',
  'file.open',
  'file.clearRecent',
  'file.close',
  'app.exit',
  'app.about',
  'app.preferences',
  'help.docs',
  'help.shortcuts',
  'help.checkUpdates',
]);

/** Pure: a built command, no dialog open, not hidden by Home, and its own rule. */
export function isEnabled(id: AppCommandId, state: CommandState): boolean {
  const command = appCommand(id);
  const hidden = state.homeOpen && !WORKS_ON_HOME.has(id);
  return !isPlanned(command) && !state.dialogOpen && !hidden && command.enabled(state);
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

/**
 * The ids of File > Open Recent's rows (ADR 0022 §6): an entry's position in the list that made the labels, 0 the most
 * recent, or the empty list's row. No `AppCommandId` starts with `file.openRecent.`.
 */
export type RecentItemId = `file.openRecent.${number}` | 'file.openRecent.none';
export const RECENT_ITEM_PREFIX = 'file.openRecent.';
export const RECENT_NONE_ID: RecentItemId = 'file.openRecent.none';

export const recentItemId = (position: number): RecentItemId => `${RECENT_ITEM_PREFIX}${position}` as RecentItemId;

/** The position a recent row's id stands for; null for any other id, the empty row included. */
export function recentPosition(id: string): number | null {
  const match = /^file\.openRecent\.(0|[1-9][0-9]{0,8})$/.exec(id);
  return match === null ? null : Number(match[1]);
}

export const isRecentItemId = (id: string): id is RecentItemId => id === RECENT_NONE_ID || recentPosition(id) !== null;

/**
 * How menus run a row: a recent file by its position in `recent`, the list the caller resolved its rows from, so that a
 * row opens the file it showed; anything else through `runCommand`. Synchronous, for the user activation. Returns
 * whether something ran.
 */
export function runMenuItem(
  id: AppCommandId | RecentItemId,
  runtime: DocumentRuntime,
  recent: readonly RecentFile[],
): boolean {
  if (id.startsWith(RECENT_ITEM_PREFIX)) {
    const position = recentPosition(id);
    const entry = position === null ? undefined : recent[position];
    const state = readCommandState(runtime);
    if (entry === undefined || state.busy || state.dialogOpen) {
      return false;
    }
    void runtime.openRecent(entry.id); // checked against the store's list there
    return true;
  }
  return runCommand(id as AppCommandId, runtime);
}
