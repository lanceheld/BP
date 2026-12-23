// The menu tree as data (ADR 0017 §3). No React, no DOM: the hamburger (11b), the macOS menu bar (11c) and the context
// menus (11d) all render what `resolveMenu` returns.
import {
  appCommand,
  commandLabel,
  isEnabled,
  isPlanned,
  recentItemId,
  RECENT_NONE_ID,
  type AppCommandId,
  type CommandState,
  type PerOs,
  type RecentItemId,
} from '../commands/app-commands';
import { RECENT } from '../document/strings';
import type { MenuNode as PlatformMenuNode, SystemRole } from '@bp/platform';
import { shortcutFor } from '../commands/shortcuts';
import type { OsId } from '../shell/platform';
import { recentLabels } from './recent-labels';

/**
 * `host: 'desktop'` is for an entry the web build omits (Exit): a difference by host, not by state. A command's `label`
 * replaces the command's own, only where that depends on the parent menu ("Selected…" outside Export ▸; ADR 0019 §1).
 */
export type MenuEntry = { os?: 'mac' | 'other'; host?: 'desktop' } & (
  | { kind: 'command'; id: AppCommandId; label?: PerOs<string>; radio?: true }
  | { kind: 'submenu'; id: string; label: PerOs<string>; items: readonly MenuEntry[] }
  | { kind: 'separator' }
  | { kind: 'system'; role: SystemRole }
  /** File > Open Recent's entries, from `CommandState.recent` (ADR 0022 §6): one row each, or No Recent Files. */
  | { kind: 'recentFiles' }
);

export type MenuNode = PlatformMenuNode<AppCommandId | RecentItemId>;
export type { SystemRole };

const cmd = (id: AppCommandId, os?: 'mac' | 'other', host?: 'desktop'): MenuEntry => ({
  kind: 'command',
  id,
  ...(os && { os }),
  ...(host && { host }),
});
/** A row that shows the command's check (a preset level in the zoom dropdown). */
const radio = (id: AppCommandId): MenuEntry => ({ kind: 'command', id, radio: true });
const sys = (role: SystemRole): MenuEntry => ({ kind: 'system', role, os: 'mac' });
const sep: MenuEntry = { kind: 'separator' };
const sub = (id: string, label: PerOs<string>, items: readonly MenuEntry[], os?: 'mac' | 'other'): MenuEntry => ({
  kind: 'submenu',
  id,
  label,
  items,
  ...(os && { os }),
});

const labelled = (id: AppCommandId, label: PerOs<string>): MenuEntry => ({ kind: 'command', id, label });

// Submenus that the menu bar and the context menus share.
const PATH_SUBMENU = sub('object.path', 'Path', [
  cmd('object.path.add'),
  cmd('object.path.subtract'),
  cmd('object.path.intersect'),
  cmd('object.path.excludeOverlap'),
]);
const ARRANGE_SUBMENU = sub('object.arrange', 'Arrange', [
  cmd('object.arrange.bringToFront'),
  cmd('object.arrange.bringForward'),
  cmd('object.arrange.sendBackward'),
  cmd('object.arrange.sendToBack'),
]);
const GUIDES_SUBMENU = sub('view.guides', 'Guides', [
  cmd('view.guides.toggle'),
  cmd('view.guides.lock'),
  cmd('view.guides.copy'),
  cmd('view.guides.paste'),
  cmd('view.guides.clear'),
]);

/** Submenus. Order and separators are the PM's (#11), to be checked in #56. */
export const MENU_BAR: readonly MenuEntry[] = [
  sub(
    'app',
    'Blank Page',
    [
      cmd('app.about', 'mac'),
      sep,
      cmd('app.preferences', 'mac'),
      sep,
      sys('services'),
      sep,
      sys('hide'),
      sys('hideOthers'),
      sys('showAll'),
      sep,
      sys('quit'),
    ],
    'mac',
  ),
  sub('file', 'File', [
    cmd('file.new'),
    cmd('file.newFromHome'),
    cmd('file.open'),
    sub('file.openRecent', 'Open Recent', [{ kind: 'recentFiles' }, sep, cmd('file.clearRecent')]),
    sep,
    cmd('file.close'),
    cmd('file.save'),
    cmd('file.saveAs'),
    cmd('file.revert'),
    sep,
    cmd('file.import'),
    sub('file.export', 'Export', [
      cmd('file.export.selected'),
      cmd('file.export.batch'),
      cmd('file.export.allArtboards'),
    ]),
    cmd('file.export.prototype'),
    cmd('file.export.specs'),
    sep,
    cmd('app.exit', 'other', 'desktop'),
  ]),
  sub('edit', 'Edit', [
    cmd('edit.undo'),
    cmd('edit.redo'),
    sep,
    // On macOS these are the system's own actions, so that a text field keeps them (ADR 0018 §5).
    cmd('edit.cut', 'other'),
    cmd('edit.copy', 'other'),
    cmd('edit.paste', 'other'),
    sys('cut'),
    sys('copy'),
    sys('paste'),
    cmd('edit.pasteAppearance'),
    cmd('edit.duplicate'),
    cmd('edit.delete'),
    sep,
    cmd('edit.selectAll'),
    cmd('edit.deselectAll'),
    sep,
    cmd('edit.copySvg'),
    cmd('edit.copyCss'),
    sep,
    cmd('app.preferences', 'other'),
  ]),
  sub('object', 'Object', [
    cmd('object.group'),
    cmd('object.ungroup'),
    cmd('object.maskWithShape'),
    sep,
    PATH_SUBMENU,
    cmd('object.convertToPath'),
    sep,
    ARRANGE_SUBMENU,
    sub('object.align', 'Align', [
      cmd('object.align.left'),
      cmd('object.align.centerH'),
      cmd('object.align.right'),
      cmd('object.align.top'),
      cmd('object.align.middleV'),
      cmd('object.align.bottom'),
    ]),
    sub('object.distribute', 'Distribute', [cmd('object.distribute.horizontal'), cmd('object.distribute.vertical')]),
    sep,
    cmd('object.component.make'),
    cmd('object.component.editMain'),
    cmd('object.component.backToInstance'),
    cmd('object.repeatGrid.make'),
    sub('object.scroll', 'Scroll Group', [
      cmd('object.scroll.horizontal'),
      cmd('object.scroll.vertical'),
      cmd('object.scroll.both'),
    ]),
    sep,
    cmd('object.lock'),
    cmd('object.hide'),
    cmd('object.rename'),
    sep,
    cmd('object.addColorToAssets'),
    cmd('object.addCharacterStyle'),
  ]),
  sub('plugins', 'Plugins', [
    cmd('plugins.manage'),
    cmd('plugins.installFromFile'),
    sep,
    sub('plugins.dev', 'Development', [cmd('plugins.dev.showFolder'), cmd('plugins.dev.reload')]),
  ]),
  sub('view', 'View', [
    cmd('view.mode.design'),
    cmd('view.mode.prototype'),
    cmd('view.mode.share'),
    sep,
    cmd('view.zoomIn'),
    cmd('view.zoomOut'),
    cmd('view.zoomFit'),
    cmd('view.zoomSelection'),
    cmd('view.zoom100'),
    cmd('view.zoom200'),
    sep,
    cmd('view.layoutGrid'),
    cmd('view.squareGrid'),
    GUIDES_SUBMENU,
    sep,
    cmd('view.panel.layers'),
    cmd('view.panel.assets'),
    cmd('view.panel.plugins'),
    sep,
    sys('fullscreen'),
  ]),
  sub('window', 'Window', [
    cmd('window.preview'),
    cmd('window.previewDevice'),
    cmd('window.recordPreview', 'mac'),
    sep,
    sys('minimize'),
    sys('zoom'),
    sep,
    sys('bringAllToFront'),
  ]),
  sub('help', 'Help', [
    cmd('help.docs'),
    cmd('help.shortcuts'),
    sep,
    cmd('help.checkUpdates'),
    sep,
    cmd('app.about', 'other'),
  ]),
];

/**
 * The canvas context menu with something selected (docs/ui/context-menus.md section 2). Command ids without an `os`:
 * Cut, Copy and Paste are our commands here also on macOS, since the panel is ours on every OS.
 */
export const CANVAS_SELECTION_MENU: readonly MenuEntry[] = [
  cmd('edit.cut'),
  cmd('edit.copy'),
  cmd('edit.paste'),
  cmd('edit.pasteAppearance'),
  cmd('edit.duplicate'),
  cmd('edit.delete'),
  sep,
  cmd('object.group'),
  cmd('object.ungroup'),
  cmd('object.maskWithShape'),
  PATH_SUBMENU,
  sep,
  ARRANGE_SUBMENU,
  sep,
  cmd('object.component.make'),
  cmd('object.repeatGrid.make'),
  sep,
  cmd('object.lock'),
  cmd('object.hide'),
  sep,
  cmd('edit.copySvg'),
  cmd('edit.copyCss'),
  sep,
  labelled('file.export.selected', 'Export Selected…'),
];

/** The canvas context menu with nothing selected. All planned except the Zoom submenu, built in #14 slice 14a. */
export const CANVAS_EMPTY_MENU: readonly MenuEntry[] = [
  cmd('edit.paste'),
  cmd('edit.selectAll'),
  sep,
  cmd('view.layoutGrid'),
  cmd('view.squareGrid'),
  GUIDES_SUBMENU,
  sep,
  sub('view.zoom', 'Zoom', [
    cmd('view.zoomIn'),
    cmd('view.zoomOut'),
    cmd('view.zoomFit'),
    cmd('view.zoom100'),
    cmd('view.zoom200'),
  ]),
];

/** The zoom dropdown on the app bar's readout (docs/ui/canvas-navigation.md section 6): one panel, no submenus. */
export const ZOOM_MENU: readonly MenuEntry[] = [
  cmd('view.zoomIn'),
  cmd('view.zoomOut'),
  sep,
  cmd('view.zoomFit'),
  cmd('view.zoomSelection'),
  sep,
  radio('view.zoom25'),
  radio('view.zoom50'),
  radio('view.zoom100'),
  radio('view.zoom200'),
  radio('view.zoom400'),
];

/** Separators at an end of a list, or next to another, are dropped. */
function tidy(nodes: MenuNode[]): MenuNode[] {
  const out: MenuNode[] = [];
  for (const node of nodes) {
    if (node.kind === 'separator' && (out.length === 0 || out[out.length - 1]?.kind === 'separator')) {
      continue;
    }
    out.push(node);
  }
  while (out[out.length - 1]?.kind === 'separator') {
    out.pop();
  }
  return out;
}

/**
 * File > Open Recent's rows (docs/ui/open-recent.md sections 1 to 3): ids are positions in `state.recent`. Labels are
 * cleaned and shortened in the middle, keeping the extension, with folders for equal names on desktop
 * (`recentLabels`), which also keeps them under what the native menu takes.
 */
function recentRows(state: CommandState, os: OsId): MenuNode[] {
  if (state.recent.length === 0) {
    return [{ kind: 'item', id: RECENT_NONE_ID, label: RECENT.none, keys: null, enabled: false, checked: null }];
  }
  const enabled = !state.busy && !state.dialogOpen;
  const labels = recentLabels(state.recent, os);
  return state.recent.map((_, position) => ({
    kind: 'item',
    id: recentItemId(position),
    label: labels[position] as string,
    keys: null,
    enabled,
    checked: null,
  }));
}

/** Where the menu is shown, apart from the keys' OS. */
export interface MenuHost {
  /** Which structure: macOS's (app menu, system items) or the other (Preferences under Edit, About under Help). Default: from the OS. A browser on a Mac shows `other`, with Mac keys. */
  readonly group?: 'mac' | 'other';
  /** The desktop app (default), or the web build, which has no Exit. */
  readonly desktop?: boolean;
}

/**
 * Pure. Picks the entries and labels of this host and fills in keys (`os`) and state. The result is plain JSON. State
 * changes `label`, `enabled` and `checked`, and never the structure, except for one thing: the number of recent files
 * (ADR 0022 §6).
 *
 * Labels that show two states ("Lock / Unlock"): a planned item keeps its "A / B" label while it is disabled, the
 * action that applies in a new document first (objects start unlocked and visible, grids hidden, guides visible,
 * panels closed). A built item shows only the verb the click will perform, never a slash.
 */
export function resolveMenu(
  entries: readonly MenuEntry[],
  os: OsId,
  state: CommandState,
  { group = os === 'mac' ? 'mac' : 'other', desktop = true }: MenuHost = {},
): MenuNode[] {
  const nodes: MenuNode[] = [];
  for (const entry of entries) {
    if ((entry.os !== undefined && entry.os !== group) || (entry.host === 'desktop' && !desktop)) {
      continue;
    }
    switch (entry.kind) {
      case 'command': {
        const command = appCommand(entry.id);
        nodes.push({
          kind: 'item',
          id: entry.id,
          label:
            entry.label === undefined
              ? commandLabel(entry.id, state, group)
              : typeof entry.label === 'string'
                ? entry.label
                : entry.label[group],
          keys: shortcutFor(entry.id, os),
          enabled: isEnabled(entry.id, state),
          checked: entry.radio === true && !isPlanned(command) && command.checked ? command.checked(state) : null,
        });
        break;
      }
      case 'submenu': {
        const { label } = entry;
        nodes.push({
          kind: 'submenu',
          id: entry.id,
          label: typeof label === 'string' ? label : label[group],
          items: resolveMenu(entry.items, os, state, { group, desktop }),
        });
        break;
      }
      case 'separator':
        nodes.push({ kind: 'separator' });
        break;
      case 'system':
        nodes.push({ kind: 'system', role: entry.role });
        break;
      case 'recentFiles':
        nodes.push(...recentRows(state, os));
        break;
    }
  }
  return tidy(nodes);
}
