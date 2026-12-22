// What the Keyboard Shortcuts window lists (docs/ui/keyboard-shortcuts-window.md section 3), built from the keymap and
// `APP_COMMANDS`: no second list of keys. No React, no DOM. It reads no document, selection or panel, so it can't vary
// with them.
import type { Keys } from '@bp/platform';
import { SHORTCUTS_WINDOW } from '../document/strings';
import { MENU_BAR, type MenuEntry } from '../menus/menu-spec';
import type { OsId } from '../shell/platform';
import { APP_COMMANDS, appCommand, isPlanned, type AppCommandId } from './app-commands';
import { shortcutFor } from './shortcuts';

export type ShortcutGroupId = keyof typeof SHORTCUTS_WINDOW.groups;

export interface ShortcutRow {
  readonly id: AppCommandId;
  readonly label: string;
  readonly keys: Keys;
  /** Not built yet. */
  readonly planned: boolean;
}

export interface ShortcutGroup {
  readonly id: ShortcutGroupId;
  readonly heading: string;
  readonly rows: readonly ShortcutRow[];
}

/** The label of the submenu each command is in, where it is in one below a top-level menu. */
function submenus(os: 'mac' | 'other'): ReadonlyMap<AppCommandId, string> {
  const names = new Map<AppCommandId, string>();
  const walk = (entries: readonly MenuEntry[], submenu: string | null, depth: number): void => {
    for (const entry of entries) {
      if (entry.kind === 'command' && submenu !== null) {
        names.set(entry.id, submenu);
      } else if (entry.kind === 'submenu') {
        const { label } = entry;
        walk(entry.items, depth === 0 ? null : typeof label === 'string' ? label : label[os], depth + 1);
      }
    }
  };
  walk(MENU_BAR, null, 0);
  return names;
}

/**
 * The window's label of a command: its override, or its menu label without the `…`, after its submenu's name. A label
 * that depends on state needs an override.
 */
function rowLabel(id: AppCommandId, os: 'mac' | 'other', submenu: ReadonlyMap<AppCommandId, string>): string {
  const overrides: Readonly<Partial<Record<AppCommandId, string>>> = SHORTCUTS_WINDOW.labels;
  const override = overrides[id];
  if (override !== undefined) {
    return override;
  }
  const { label } = appCommand(id);
  if (typeof label === 'function') {
    throw new Error(`"${id}" has a label that depends on state, and no override in SHORTCUTS_WINDOW.labels`);
  }
  const name = (typeof label === 'string' ? label : label[os]).replace(/…$/, '');
  const parent = submenu.get(id);
  return parent === undefined ? name : SHORTCUTS_WINDOW.inSubmenu.replace('{submenu}', parent).replace('{label}', name);
}

/**
 * One group per command id prefix that has a bound command on this OS, in the order of `SHORTCUTS_WINDOW.groups`; in a
 * group, the order of `APP_COMMANDS`. A command without a primary key is left out, and so is an empty group.
 */
export function shortcutGroups(os: OsId): readonly ShortcutGroup[] {
  const variant = os === 'mac' ? 'mac' : 'other';
  const submenu = submenus(variant);
  const rows = (Object.keys(APP_COMMANDS) as AppCommandId[]).flatMap((id): ShortcutRow[] => {
    const keys = shortcutFor(id, os);
    return keys === null
      ? []
      : [{ id, label: rowLabel(id, variant, submenu), keys, planned: isPlanned(appCommand(id)) }];
  });
  return (Object.keys(SHORTCUTS_WINDOW.groups) as ShortcutGroupId[]).flatMap((group) => {
    const own = rows.filter((row) => row.id.startsWith(`${group}.`));
    return own.length === 0 ? [] : [{ id: group, heading: SHORTCUTS_WINDOW.groups[group], rows: own }];
  });
}
