# ADR 0017: Menu spec, app commands and shortcut labels (#11, slice 11a)

- **Status:** Proposed (2026-12-15); §4's `SHORTCUTS` replaced by the keymap files, [ADR 0020](0020-keymap.md) §1. §3 amended by [ADR 0022](0022-recent-files.md) §6: a `recentFiles` entry kind, whose row count follows the data, and `CommandState.recent`, a frozen array compared by identity; on the macOS bar a change in that count rebuilds the bar (slice 9c-2), and equal names get their folders on desktop. System Architect persona; final approval by Lance on merge
- **Issue:** #11; builds on [ADR 0003](0003-commands-undo-selection.md), [ADR 0015](0015-document-ui-wiring.md) §3 and ADR 0016 §5 (PR #153)

## Context

The hamburger menu (11b), the macOS menu bar (11c) and the canvas context menus (11d) must show the same items, shortcuts and states. Slice 11a adds these as data with unit tests; nothing is visible. The items are in the [PM's comment on #11](https://github.com/lanceheld/BP/issues/11#issuecomment-7742392665); this note fixes their shape and was checked against that list. Markers: _(source)_ means read in the source of muda 0.22.2, not run; _(unchecked)_ means an assumption that nothing has tried yet.

## Decision

Three files in `packages/ui/src`, without React or DOM: `commands/app-commands.ts` (what exists), `commands/shortcuts.ts` (keys) and `menus/menu-spec.ts` (the tree).

### 1. App commands: the one list of ids

The `@bp/commands` registry can't be that list: its commands need arguments (`node.delete` takes ids), and file commands, undo and panel toggles aren't in it. An **app command** takes no arguments: it reads what it needs, then calls the registry, the file commands or the editor.

```ts
export type PerOs<T> = T | { readonly mac: T; readonly other: T }; // other: Windows and Linux; browsers follow their OS
export interface BuiltCommand {
  readonly label: PerOs<string> | ((s: CommandState) => string); // "Undo Move"
  enabled(s: CommandState): boolean;
  checked?(s: CommandState): boolean; // present = checkable
  run(runtime: DocumentRuntime): void;
  readonly planned?: undefined;
}
export type PlannedCommand = { readonly label: PerOs<string>; readonly planned: number }; // the issue that builds it
export const APP_COMMANDS = {
  'file.save': { label: 'Save', enabled: (s) => !s.busy, run: (r) => void r.run('file.save') },
  'object.group': { label: 'Group', planned: 25 }, // always disabled; and so on
} satisfies Record<FileCommandId, BuiltCommand> & Record<string, BuiltCommand | PlannedCommand>;
export type AppCommandId = keyof typeof APP_COMMANDS;
```

- **"Maps to a command or is marked disabled" is checked by the compiler:** an item can only name an `AppCommandId`, which has either `run` or `planned`, never both. Every `FileCommandId` must be there, and `run` uses the typed `editor.dispatch`, so a missing registry command doesn't compile.
- **Built in 11a:** the six `file.*`, `edit.undo`, `edit.redo` and `edit.delete` (`node.delete` on the selection). Panel toggles are `planned: 11`: their state is in a hook inside `Workspace`, which 11b lifts out, widening `run`'s parameter. The PR that builds a feature replaces its `planned` entry. (The panel toggles were built in #12, slice 12b: see [ADR 0020, As built (slice 12b)](0020-keymap.md#as-built-slice-12b).)
- Menus run commands only through `runCommand(id, runtime)`. It checks `isEnabled` on fresh state, because a native menu can be out of date, then calls `run` synchronously: a file picker needs the click's user activation.

### 2. Enablement

`readCommandState(runtime): CommandState` returns only primitives: `dialogOpen`; the session's `busy` (as a boolean) and `canRevert`; the editor's `canUndo`, `undoLabel`, `canRedo`, `redoLabel` and `selectionCount`. A command that needs another fact adds a field, such as desktop or web for Check for Updates. `isEnabled(id, state)` is pure: built, no dialog open, and `enabled(state)`. File commands are off while `busy`; editing isn't (ADR 0014 §4).

**Drags:** the editor notifies on every move, so **no React component subscribes to it for a closed menu**. 11a has no subscription. 11b reads the state when the menu opens and subscribes only while it is open. 11c subscribes outside React: each move costs one constant-time read and a field-by-field comparison, and nothing is sent unless a field changed. A later field that looks at the selected nodes ("is a group") is recomputed only when the `selection` object changes, or the document changes outside a gesture.

### 3. The tree

```ts
export type MenuEntry = { os?: 'mac' | 'other'; host?: 'desktop' } & (
  | { kind: 'command'; id: AppCommandId }
  | { kind: 'submenu'; id: string; label: PerOs<string>; items: readonly MenuEntry[] }
  | { kind: 'separator' }
  | { kind: 'system'; role: SystemRole }
);
export const MENU_BAR: readonly MenuEntry[]; // submenus
export type MenuNode =
  | { kind: 'item'; id: AppCommandId; label: string; keys: Keys | null; enabled: boolean; checked: boolean | null }
  | { kind: 'submenu'; id: string; label: string; items: MenuNode[] }
  | { kind: 'separator' }
  | { kind: 'system'; role: SystemRole };
export function resolveMenu(entries: readonly MenuEntry[], os: OsId, state: CommandState, host?: MenuHost): MenuNode[];
export interface MenuHost {
  group?: 'mac' | 'other';
  desktop?: boolean;
} // amended in 11b, see "As built (slice 11b)"
```

- `SystemRole` is for macOS items that the desktop shell supplies, with their labels: `services`, `hide`, `hideOthers`, `showAll`, `quit`, `minimize`, `zoom`, `fullscreen`, `bringAllToFront`. The PM's ids for these (`app.hide`, `window.minimize`, …) become roles, not commands.
- An item that sits elsewhere per OS is one command with two entries: Preferences, and About (the PM's `app.about` and `help.about` become `app.about`). Exit (`app.exit`: desktop Windows and Linux only) is a command that runs `file.close` (see 11b below).
- `resolveMenu` is pure: it picks the OS's entries and labels, and drops separators left at an end or next to another. Its result is plain JSON, and renderers use nothing else. **State changes `label`, `enabled` and `checked`, never the structure,** and a command appears at most once in the menu bar per OS. So 11c can build the menu once and update items by id.
- Lists that depend on data (recent files #9, plugins #53) get their own `kind` in those issues; until then, a planned command stands in.

### 4. Shortcuts

```ts
type Opt<M extends string> = '' | `${M}+`;
export type Keys = `${Opt<'Ctrl'>}${Opt<'Mod'>}${Opt<'Alt'>}${Opt<'Shift'>}${Key}`; // Key: 'S', '0', 'F1', 'Comma', 'ArrowUp', …
export const SHORTCUTS: Partial<Record<AppCommandId, Keys | { readonly mac?: Keys; readonly other?: Keys }>>;
export function shortcutFor(id: AppCommandId, os: OsId): Keys | null;
export function formatKeys(keys: Keys, os: OsId): string; // 'Mod+Shift+S': "⇧⌘S" (order ⌃⌥⇧⌘) or "Ctrl+Shift+S"
```

- `Mod` is Cmd on macOS and Ctrl elsewhere; `Ctrl` is the macOS Control key and is not allowed off macOS. Only one modifier order compiles, so equal shortcuts are equal strings. muda accepts the same key names _(source)_.
- **One table:** `file-shortcuts.ts` drops its own. `matchFileShortcut` keeps its modifier and layout rules, builds a `Keys` from the event and compares it with `shortcutFor` of each `FileCommandId`. Its existing tests must pass unchanged.
- **No duplicates** per OS, planned commands included. On macOS that also covers the system roles' keys _(source)_: Mod+Q, Mod+H, Mod+Alt+H, Mod+M, Ctrl+Mod+F. A second shortcut for one command isn't shown in menus and belongs to #12.
- **#12 takes over** by putting its keymap files behind `shortcutFor` and deleting `SHORTCUTS`. Menus don't change.

## As built (slice 11a)

- `runCommand(id, runtime)` returns whether it ran. `appCommand`, `isPlanned` and `commandLabel(id, state, 'mac' | 'other')` are exported next to it, and `resolveMenu` uses them.
- Planned commands have the PM's labels (with "A / B" labels as written, until their issue makes them follow the state) and the PM's keys, so no shortcut is claimed twice. The PM's items that need data or a later kind are not in the tree yet: the recent files and "No recent files", the installed plugins, and the macOS list of open windows. `view.mode.toggle` (Ctrl+Tab) is keymap only and belongs to #12. Exit's Alt+F4 is a label only: the OS handles it, so it is not in `SHORTCUTS` (#12 would bind it), and 11b adds a display-only hint.
- The tree has the submenus `app` (macOS only), `file`, `edit`, `object`, `plugins`, `view`, `window` and `help`. The system roles and `window.recordPreview` are macOS only; Exit, and About and Preferences outside the app menu, are for the other OSes.
- Where the PM lists several issues for a command, `planned` is the one that builds the command itself (`edit.selectAll` is 18, not 6; `view.mode.design` and the three panel toggles are 11, because their state is in `Workspace` and 11b lifts it out). The panel toggles have since been built in #12, slice 12b ([ADR 0020, As built (slice 12b)](0020-keymap.md#as-built-slice-12b)).
- `app-commands.ts` is the menu label catalogue until the i18n layer (#54) exists; don't add a second one. Labels differ on purpose by platform convention: Exit on Windows and Linux, Quit on macOS.

## As built (slice 11b)

- **`resolveMenu` takes the host.** `resolveMenu(entries, os, state, { group?, desktop? })`: `os` is the OS whose keys are shown; `group` (`mac` or `other`, default from `os`) picks the structure; `desktop` (default `true`) is false in the web build. A browser on a Mac passes `os: 'mac', group: 'other', desktop: false`: Mac keys, the other structure, no Exit. A `MenuEntry` may carry `host: 'desktop'`; the web build omits it, and the separator tidy removes the separator before Exit. This is a difference by host, not by state, so the structure still doesn't depend on `CommandState`. The default `desktop: true` is the native menu bar's (11c).
- **Exit is built.** `app.exit` runs `file.close` (on desktop that is the prompt for unsaved changes, then `Platform.window.close`, ADR 0016), under the label Exit. Its `Alt+F4` is `DISPLAY_ONLY_HINTS` in `menus/menu-constants.ts`, next to the renderer, never in `SHORTCUTS`.
- **Keys.** `matchFileShortcut`'s rules are unchanged; `matchEditShortcut` adds Undo (`Mod+Z`), Redo (`Mod+Shift+Z`) and Delete (bare Delete, or Backspace on a Mac) from the same `shortcutFor` table, and `listenForShortcuts` replaces `listenForFileShortcuts`. Undo, Redo and Delete are skipped in a text field, while a dialog or the menu is open, and on a key repeat. A matched file shortcut is still prevented while the menu is open, and runs nothing. A second key for a command (Ctrl+Y, Backspace on Windows) is #12's.
- **Delete is enabled whenever something is selected.** A `node.delete` refusal shows a message on the toast (`runtime.showMessage`, one slot with the download message) instead of disabling the item (docs/ui/app-menu.md section 10).
- **`aria-keyshortcuts`** comes from `ariaKeyshortcuts(keys, os)` next to `formatKeys`.
- The menu subscribes to the editor, session and dialogs only while open, and compares `CommandState` field by field, as section 2 says.

## What later slices need

- **11b (done):** a click calls `runCommand` with no `await` before it, and Undo, Redo and Delete keys work (see above). #12 still owns the general keymap.
- **11c:** `MenuNode`, `Keys` and `SystemRole` move to `@bp/platform`, which can't import `ui` (ids become `string`), and replace the sketch in ARCHITECTURE.md. Rust maps `Mod` to `Cmd` and doubles `&` in labels, which muda reads as a mnemonic _(source)_. To settle there: **Quit** is our own item, handled in Rust so it works when the page hangs, never the predefined one (ADR 0016 §5); **a shortcut must run once**, though both page and menu may get the key _(unchecked)_, which is harmless for Close but not for Undo; and **text fields** must keep Cut, Copy, Paste and Undo, before #20 or #23 adds one.
- **11c (built, [ADR 0018](0018-native-menu-bar.md); not run on macOS):** `Key`, `Keys`, `SystemRole` and `MenuNode<Id>` moved to `@bp/platform`, and `ui` re-exports them. `SystemRole` gained `cut`, `copy` and `paste`: on macOS they are roles in the tree and `edit.cut`, `edit.copy` and `edit.paste` are in the tree for the other OSes only. `sameState` moved from `AppMenu.tsx` to `app-commands.ts`.
- **11d:** more `MenuEntry[]` constants through the same `resolveMenu`. Right-click selects first, so the state needs nothing new.

## Tests (#62), Vitest

- **Spec:** every command in the tree exists, and is built or has a positive issue number; unique submenu ids; per OS, no command twice and no shortcut twice; `system` entries only on macOS, Quit among them.
- **Commands,** on a real runtime with the fake platform: each built one does its work; `runCommand` does nothing when disabled, planned or with a dialog open. `isEnabled` as a table: clean, edited, busy, dialog open, with and without selection, undo and redo. `Undo Move` after a move, else `Undo`. Moves after the first in a gesture give an equal `CommandState`.
- **`resolveMenu`:** per-OS entries and labels, separators, `checked`; survives a JSON round trip; structure doesn't depend on state. **Shortcuts:** no `Ctrl` off macOS; `formatKeys` on both; each file shortcut's event matches its command.

## Rejected

- **File commands and undo in the `@bp/commands` registry:** they aren't synchronous, undoable document changes.
- **Label, keys and rules on each menu item:** context menus and #12 would repeat them.
- **Tauri's accelerator strings:** `Cmd`, `Command` and `CmdOrCtrl` can mean the same key, which hides duplicates.
