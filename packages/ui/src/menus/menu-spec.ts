// The menu tree as data (ADR 0017 §3). No React, no DOM: the hamburger (11b), the macOS menu bar (11c) and the context
// menus (11d) all render what `resolveMenu` returns.
import {
  appCommand,
  commandLabel,
  isEnabled,
  isPlanned,
  type AppCommandId,
  type CommandState,
  type PerOs,
} from '../commands/app-commands';
import { shortcutFor, type Keys } from '../commands/shortcuts';
import type { OsId } from '../shell/platform';

/** Items that the macOS shell supplies, with their labels and keys. */
export type SystemRole =
  'services' | 'hide' | 'hideOthers' | 'showAll' | 'quit' | 'minimize' | 'zoom' | 'fullscreen' | 'bringAllToFront';

export type MenuEntry = { os?: 'mac' | 'other' } & (
  | { kind: 'command'; id: AppCommandId }
  | { kind: 'submenu'; id: string; label: PerOs<string>; items: readonly MenuEntry[] }
  | { kind: 'separator' }
  | { kind: 'system'; role: SystemRole }
);

export type MenuNode =
  | { kind: 'item'; id: AppCommandId; label: string; keys: Keys | null; enabled: boolean; checked: boolean | null }
  | { kind: 'submenu'; id: string; label: string; items: MenuNode[] }
  | { kind: 'separator' }
  | { kind: 'system'; role: SystemRole };

const cmd = (id: AppCommandId, os?: 'mac' | 'other'): MenuEntry => ({ kind: 'command', id, ...(os && { os }) });
const sys = (role: SystemRole): MenuEntry => ({ kind: 'system', role, os: 'mac' });
const sep: MenuEntry = { kind: 'separator' };
const sub = (id: string, label: PerOs<string>, items: readonly MenuEntry[], os?: 'mac' | 'other'): MenuEntry => ({
  kind: 'submenu',
  id,
  label,
  items,
  ...(os && { os }),
});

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
    cmd('file.open'),
    sub('file.openRecent', 'Open Recent', [cmd('file.clearRecent')]),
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
    cmd('app.exit', 'other'),
  ]),
  sub('edit', 'Edit', [
    cmd('edit.undo'),
    cmd('edit.redo'),
    sep,
    cmd('edit.cut'),
    cmd('edit.copy'),
    cmd('edit.paste'),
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
    sub('object.path', 'Path', [
      cmd('object.path.add'),
      cmd('object.path.subtract'),
      cmd('object.path.intersect'),
      cmd('object.path.excludeOverlap'),
    ]),
    cmd('object.convertToPath'),
    sep,
    sub('object.arrange', 'Arrange', [
      cmd('object.arrange.bringToFront'),
      cmd('object.arrange.bringForward'),
      cmd('object.arrange.sendBackward'),
      cmd('object.arrange.sendToBack'),
    ]),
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
    sub('view.guides', 'Guides', [
      cmd('view.guides.toggle'),
      cmd('view.guides.lock'),
      cmd('view.guides.copy'),
      cmd('view.guides.paste'),
      cmd('view.guides.clear'),
    ]),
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

const osGroup = (os: OsId): 'mac' | 'other' => (os === 'mac' ? 'mac' : 'other');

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
 * Pure. Picks the entries and labels of this OS and fills in keys and state. The result is plain JSON. State changes
 * `label`, `enabled` and `checked`, never the structure.
 */
export function resolveMenu(entries: readonly MenuEntry[], os: OsId, state: CommandState): MenuNode[] {
  const group = osGroup(os);
  const nodes: MenuNode[] = [];
  for (const entry of entries) {
    if (entry.os !== undefined && entry.os !== group) {
      continue;
    }
    switch (entry.kind) {
      case 'command': {
        const command = appCommand(entry.id);
        nodes.push({
          kind: 'item',
          id: entry.id,
          label: commandLabel(entry.id, state, group),
          keys: shortcutFor(entry.id, os),
          enabled: isEnabled(entry.id, state),
          checked: !isPlanned(command) && command.checked ? command.checked(state) : null,
        });
        break;
      }
      case 'submenu': {
        const { label } = entry;
        nodes.push({
          kind: 'submenu',
          id: entry.id,
          label: typeof label === 'string' ? label : label[group],
          items: resolveMenu(entry.items, os, state),
        });
        break;
      }
      case 'separator':
        nodes.push({ kind: 'separator' });
        break;
      case 'system':
        nodes.push({ kind: 'system', role: entry.role });
        break;
    }
  }
  return tidy(nodes);
}
