# ADR 0020: The keymap as data, one matcher, one listener (#12, slice 12a)

- **Status:** Proposed (2026-12-18). System Architect persona; final approval by Lance on merge
- **Issue:** #12. Builds on [ADR 0015](0015-document-ui-wiring.md) §3 (layout rules), [ADR 0017](0017-menu-spec.md) §4 (`Keys`, `shortcutFor`) and [ADR 0018](0018-native-menu-bar.md) §4 (a shortcut runs once)

## Context

Keys live in `SHORTCUTS` (`commands/shortcuts.ts`), and two matchers in `document/file-shortcuts.ts` read it: `matchFileShortcut` (Mod+letter) and `matchEditShortcut` (Undo, Redo, Delete). Every other key, planned commands' included, falls through to the browser. ADR 0017 said: "#12 takes over by putting its keymap files behind `shortcutFor` and deleting `SHORTCUTS`. Menus don't change." Slice 12a does that, in one PR, and adds nothing visible.

Markers: _(source)_ means read on Adobe's public XD shortcut page (helpx "Keyboard shortcuts in Adobe XD"); _(recollection)_ means remembered, not checked; _(unchecked)_ means an assumption nothing has tried.

## Decision

### 1. Two data files behind `shortcutFor`

`packages/ui/src/commands/keymap.mac.json` and `keymap.win.json` (Windows and Linux share `win`). One object per file, keyed by command id; JSON keys make one entry per command per file.

```json
{
  "file.save": "Mod+S",
  "edit.delete": { "keys": ["Delete", "Backspace"] },
  "tool.select": "V"
}
```

- A value is one `Keys` string or `{ "keys": [primary, ...extra], "repeat"?: true, "context"?: "app" }`. **The first key is the primary:** `shortcutFor` returns it and menus show only it. No other fields.
- `repeat: true` lets a held key run its command on every repeat (arrow nudge will want it); without it a repeat runs nothing. No 12a binding sets it.
- `context` is a closed union, only `'app'` in 12a (the default). A later slice widens it (text editing, #23); a key may then appear once per context. The matcher looks up the context's own binding first, then `'app'`'s, which applies in every context. **Open for #23:** whether a key bound in `'app'` may be bound again in another context. Either the loader refuses it (`'app'` conflicts with every context) or this section is amended to "the context's own binding wins". 12a can't reach the case, since `'app'` is the only context, and the loader checks duplicates per context and key (System Architect's note on the PR).
- `SHORTCUTS` is deleted. `shortcutFor(id, os)` keeps its signature and reads the primary key of the `'app'` binding. `formatKeys` and `ariaKeyshortcuts` are unchanged, so `mac-menu.fixture.json` and every menu test stay equal: that is the proof that menus didn't change.

**Validation.** JSON can't be checked by the `Keys` template type, so `parseKeymap(raw, group)` validates at module load and throws one error listing every problem. It is pure and cheap (about 80 entries); the files ship in the bundle, and the unit test makes a throw at startup impossible on `main`. It refuses: a property that isn't an `AppCommandId`; `app.exit` (§5); a value of another shape or with extra fields; an empty `keys`; a string that doesn't match `^(Ctrl\+)?(Mod\+)?(Alt\+)?(Shift\+)?<Key>$`, so `Shift+Mod+S`, `Mod+s` and `Cmd+S` fail; `Ctrl+` in `win` (Mod is Ctrl there); and the same `Keys` twice in a file and context, across or within commands. `<Key>` comes from `KEY_NAMES`, a `Record<Key, true>`, so adding a `Key` to `@bp/platform` doesn't compile until it is listed. `JSON.parse` keeps the last of two equal property names, so a unit test reads the raw text for duplicate top-level names.

### 2. Commands that only the keymap has

12a adds planned entries to `APP_COMMANDS`, so their keys are reserved and E2E has single keys to press:

| Id                                                                 | Keys (both files)                                | Planned |
| ------------------------------------------------------------------ | ------------------------------------------------ | ------- |
| `tool.select`, `tool.rectangle`, `tool.ellipse`, `tool.polygon`    | V, R, E, Y                                       | 15      |
| `tool.line`, `tool.pen`, `tool.text`, `tool.artboard`, `tool.zoom` | L, P, T, A, Z                                    | 15      |
| `view.mode.toggle` ("Switch Design and Prototype Mode")            | mac `Ctrl+Tab`, win `Mod+Tab` (Ctrl+Tab on both) | 42      |

Keys _(source)_. Tools are `planned: 15`, because #15's tests select each tool "by click and by key"; drawing comes in #14, #16, #17, #23 and #28. `app-commands.ts` exports `KEYMAP_ONLY: ReadonlySet<AppCommandId>` with these ten. **They never appear in a menu:** the menu-spec test "every command in the table is in the tree" skips them, and a new test checks that none is in `MENU_BAR` or either canvas menu. `pm-parity`'s "no accelerator on any other command" skips them too. Escape (back to Select) is #15's.

### 3. Second keys

| Command       | mac                        | win                        | Why                                                                                                                                                                                                                                                 |
| ------------- | -------------------------- | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `edit.delete` | Backspace, Delete          | Delete, Backspace          | XD lists ⌫ on macOS and Delete on Windows only _(source)_; the other key also deletes there _(recollection)_, and nothing else uses it                                                                                                              |
| `view.zoomIn` | Mod+Equal, Mod+Shift+Equal | Mod+Equal, Mod+Shift+Equal | XD lists "Ctrl + +" _(source)_, which is Shift+Equal on US keyboards; the primary stays `Mod+Equal`                                                                                                                                                 |
| `edit.redo`   | Mod+Shift+Z **only**       | Mod+Shift+Z **only**       | **No Ctrl+Y.** XD's Windows table gives Redo only Ctrl+Shift+Z and gives Ctrl+Y to the Layers panel _(source)_; `view.panel.layers` is `Mod+Y` already. Parity wins over the Windows convention; this settles the conflict in shell-layout.md §11.2 |

### 4. One matcher

`eventToKeys(event, os): Keys | null` builds the canonical string; `matchShortcut(event, os, context = 'app'): Binding | null` looks it up in a reverse index built once per group: one `Map<string, Binding>` keyed by context and keys (`` `${context} ${keys}` ``). Rules, in order:

1. **No key:** a modifier itself (`Shift`, `Control`, `Alt`, `Meta`, `AltGraph`, `CapsLock`) gives null.
2. **Modifiers:** on macOS Mod is `metaKey` and Ctrl is `ctrlKey`. Elsewhere Mod is `ctrlKey`, and `metaKey` (Windows or Super key) gives null. **AltGr:** off macOS, `getModifierState('AltGraph')` gives null: the user is typing a character. A real Ctrl+Alt is Mod+Alt, which `Mod+Alt+U/S/I/X/V/R` need.
3. **Letters,** unchanged from ADR 0015 §3 without Alt: `key` if it is a to z (case ignored, so Caps Lock doesn't matter and Shift decides); another printable ASCII character is no letter, except `NON_LATIN_ASCII` (Hebrew `'` on KeyW, Lao `;` on KeyS); otherwise the letter in `code` (Cyrillic, Greek). **With Alt, the letter comes from `code`,** because Option changes `key` on macOS (Cmd+Opt+S types ß). New letters add no exception without a named layout; the test adds a non-Latin row for each.
4. **Digits by `code`** (`Digit0`–`Digit9`): Option and AZERTY's unshifted `&` change `key`. Numpad digits match nothing.
5. **Punctuation** (`Comma`, `Period`, `Semicolon`, `Quote`, `BracketLeft`, `BracketRight`, `Minus`, `Equal`): **without Shift or Alt, by the typed character** (`,` `.` `;` `'` `[` `]` `-`, and `=` or `+` for Equal), so German Cmd+`+` zooms in and AZERTY's `,` key is Comma; if that character isn't printable ASCII (German `ü` on BracketLeft, Russian `х`), by `code`. **With Shift or Alt, by `code`**, since the shifted character depends on the layout (US `{` is Shift+BracketLeft). Whether XD binds these by character or by key is unknown.
6. **Named keys by `key`:** arrows, `F1`–`F12`, `Enter` (numpad Enter too), `Escape`, `Tab`, `Delete`, `Backspace`. **Space by `code`** (Option+Space types a no-break space).

**Porting the matcher tests.** `matchFileShortcut` and `matchEditShortcut` are deleted; their tables move to `keymap.test.ts`, row for row, asserting `matchShortcut(...)?.id`. Rows whose result changes, on purpose: Ctrl+Alt+S is `object.path.subtract`, and the AltGr row gains `modifierAltGraph: true` and stays null; Dvorak `,` on KeyW is `object.hide`; `;` on KeyW is `view.guides.toggle`; BÉPO `'` is `view.squareGrid`; Ctrl+Enter is `window.preview`; Backspace on Windows and Delete on a Mac are `edit.delete`; Ctrl+Y on Windows is `view.panel.layers`; "a file shortcut" in the edit table is `file.save`. The PR lists these in its description.

### 5. Never bound

`app.exit` is never in a keymap, on any host: `runCommand` doesn't check the host, and on the web it would clear the document (comment on #12). The loader refuses it. Alt+F4 stays `DISPLAY_ONLY_HINTS`. macOS system roles' keys (Mod+Q, Mod+H, Mod+Alt+H, Mod+M, Ctrl+Mod+F) are in no keymap, so they reach AppKit.

### 6. One listener

`listenForShortcuts(window, options)` replaces the old one and moves to `commands/shortcut-listener.ts` with `isTextEntry`. `document/file-shortcuts.ts` keeps only `FileCommandId`. One capture-phase `keydown` listener on `window`, as now. For a matched binding:

| Case                                                              | preventDefault | Runs                                  | Logged (§7)   |
| ----------------------------------------------------------------- | -------------- | ------------------------------------- | ------------- |
| **File command**, anywhere (text field, dialog or menu open)      | yes, always    | unless menu open, repeat or composing | yes, if tried |
| Any other, with focus in text entry, a dialog open or a menu open | **no**         | no                                    | no            |
| `edit.cut`, `edit.copy`, `edit.paste` (`KEY_PASSTHROUGH`)         | **no**         | no                                    | `passthrough` |
| Key repeat (binding without `repeat`) or IME composition          | yes            | no                                    | no            |
| Planned command                                                   | **yes**        | no                                    | `planned`     |
| Built command                                                     | yes            | `runCommand` (`ran` or `disabled`)    | outcome       |

File commands keep today's rules exactly, but run through `runCommand` like everything else: it checks `busy` and dialogs on fresh state and is synchronous, so a picker keeps the key's user activation.

**A planned or disabled command's key is prevented.** Reasons: on desktop a disabled menu item's key does nothing, and the web build should match; a stray browser default loses work or breaks the canvas (Mod+R reload, Mod+W, Mod+D bookmark, Mod+0/Equal/Minus page zoom rescales the whole UI, WebView2's own accelerators _(unchecked)_); the key means the same before and after its command ships; and on macOS the native item is disabled too, so preventing loses nothing and avoids AppKit's beep for a disabled key equivalent _(unchecked)_. Where a browser keeps a key for itself (Mod+N, Mod+W, Mod+T, Ctrl+Tab, probably Mod+1–8 tab switching _(unchecked)_), `preventDefault` does nothing and nothing breaks. **The exception is the clipboard keys:** preventing Mod+C cancels the DOM `copy` event in browsers and the system Copy role on macOS, which #26 needs (ADR 0018 §5). #26 may add Paste Appearance there.

This **amends ADR 0018 §4's rule**: "a matched key outside text entry, dialogs and open menus is prevented whether or not its command runs; the clipboard keys and skipped keys reach the menu." Runs-once still holds: the page prevents a key exactly when it owns it, and the macOS checklist (ADR 0018, items 2, 3 and 7) covers it.

`App.tsx` wires it as `listenForShortcuts(window, { os, run: (id) => runCommand(id, runtime), menuOpen: isMenuOpen, dialogOpen, onDispatch })`, where `onDispatch` is set only in `e2e` mode.

### 7. Test hook

`window.__bpTest.keymap`, from `commands/keymap-test-hooks.ts`, registered by `App` in the `e2e` mode only, like `document` (ADR 0015 §6):

```ts
export interface BpTestKeymapHooks {
  /** Every binding of the page's OS (after `?os=`), primary and extra keys, in file order. */
  bindings(): { id: string; keys: Keys; primary: boolean; repeat: boolean; context: KeyContext }[];
  /** What the listener resolved since the last clear, oldest first. */
  log(): KeyDispatch[];
  clear(): void;
}
```

Because planned and disabled commands are logged with their outcome, E2E can check every binding, not only built ones.

## Interface sketch

```ts
// commands/keymap.ts — no React, no DOM beyond the event type
export type KeymapGroup = 'mac' | 'win';
export type KeyContext = 'app';
export type KeymapEntry =
  Keys | { readonly keys: readonly [Keys, ...Keys[]]; readonly repeat?: true; readonly context?: KeyContext };
export interface Binding {
  readonly id: AppCommandId;
  readonly keys: Keys;
  readonly primary: boolean;
  readonly repeat: boolean;
  readonly context: KeyContext;
}
export type ShortcutEvent = Pick<
  KeyboardEvent,
  'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'getModifierState'
>;
export const OS_ONLY: { readonly mac: readonly AppCommandId[]; readonly win: readonly AppCommandId[] };
export function keymapGroup(os: OsId): KeymapGroup; // mac → 'mac', windows and linux → 'win'
export function parseKeymap(raw: unknown, group: KeymapGroup): readonly Binding[]; // throws KeymapError
export function bindings(os: OsId): readonly Binding[]; // parsed once per group
export function createMatcher(list: readonly Binding[]): (keys: Keys, context: KeyContext) => Binding | null;
export function eventToKeys(event: ShortcutEvent, os: OsId): Keys | null;
export function matchShortcut(event: ShortcutEvent, os: OsId, context?: KeyContext): Binding | null;

// commands/shortcut-listener.ts
export type KeyOutcome = 'ran' | 'disabled' | 'planned' | 'passthrough';
export interface KeyDispatch {
  readonly id: AppCommandId;
  readonly keys: Keys;
  readonly outcome: KeyOutcome;
}
export const KEY_PASSTHROUGH: ReadonlySet<AppCommandId>; // edit.cut, edit.copy, edit.paste
export interface ShortcutListenerOptions {
  readonly os: OsId;
  run(id: AppCommandId): boolean; // runCommand
  menuOpen(): boolean;
  dialogOpen(): boolean;
  onDispatch?(dispatch: KeyDispatch): void;
  /** Tests only: another keymap, e.g. one with `repeat`. */
  match?(event: ShortcutEvent): Binding | null;
}
export function isTextEntry(element: EventTarget | null): boolean; // moved unchanged
export function listenForShortcuts(target: Window, options: ShortcutListenerOptions): () => void;
```

## Test approach (#62)

**Vitest.** Both files parse, and `parseKeymap` refuses each bad input of §1 (one row each). The mac and win files bind the same commands, except `OS_ONLY` (`window.recordPreview` mac only, `help.docs` win only). No two bindings share keys within a context, and no mac key is a system role's. Every bound command is in `APP_COMMANDS`; every `KEYMAP_ONLY` command is bound in both files and is in no menu tree. `eventToKeys` as a table: the ported letter rows, digits (AZERTY `&` on Digit1, Option+1 typing `¡`), punctuation (US `;`, German `+` on BracketRight, German `ü`, US Shift+`{`, Shift+`+`), named keys, AltGraph, Meta off macOS, a modifier alone. **Round trip:** for every binding of both groups, a US-layout event built from its `Keys` matches that binding. The listener tests port one for one, plus: a planned key is prevented, logged and not run; a clipboard key isn't prevented; a tool key in an input isn't prevented or logged; a `repeat` binding (injected `match`) runs on repeats. The "one key, one run on macOS" test covers every binding outside text entry except `KEY_PASSTHROUGH`.

**Playwright** (web build, Chromium, Firefox and WebKit, `?os=mac` and `?os=windows`; the picker's user-activation check runs in Chromium only). Table-driven over `__bpTest.keymap.bindings()`: press each with a `pressKeys(page, keys, os)` helper in `e2e/support/` (Mod → Meta or Control; `S` → `KeyS`, `1` → `Digit1`), then assert the last log entry's id, keys and outcome. Built commands that open a picker or prompt run in a fresh page, or with state that disables them. Single keys: with an injected `<input>` focused, each tool key types its letter and logs nothing; on the canvas it logs `planned`. Headless browsers deliver keys a real tab keeps (ADR 0015 §3), so this proves dispatch, not reachability.

## Deferred to later slices

- The Plugins panel key (not in XD's table _(source)_): unbound; Plugins is reached by its button and the View menu. (The panel toggles themselves are built in 12b, below.)
- Arrow and Shift+arrow nudge (sets `repeat`), Space pan, modifier drags (Shift, Alt/Option, Cmd), Option-hover measuring: with #14, #17, #18 and #19. Space pan landed with #14 slice 14b, outside the keymap (`canvas/navigation.ts`, canvas-navigation.md section 5).
- Tooltips with shortcut labels (#15; the three panel toggles got theirs in 12b), the Keyboard Shortcuts window (`help.shortcuts`), the full parity pass against XD's published list for the Path/Pen, Text and preview groups, and the `text` context (#23).
- User customization (XD had none).
- **Bound keys with a menu or dialog open** (UI/UX's note on the PR): today they are neither prevented nor run, so Mod+R reloads and Mod+0, Mod+Equal and Mod+Minus zoom the page while an in-app menu or the unsaved-changes prompt is up, against the reason §6 gives for preventing planned keys. A candidate for a later slice: outside text entry, prevent (but don't run) bound keys while a menu or dialog is open. The System Architect weighs in there.
- **Numpad zoom:** Ctrl+NumpadAdd, Ctrl+NumpadSubtract and Ctrl+Numpad0 match nothing (rule 4), so they still zoom the page in the browser. A candidate for extra zoom keys in a later slice or in QA's layout pass (#56).

## Risks

- **Non-US layouts:** rules 3 to 5 are reasoned, not tried on real keyboards. Alt letters by `code` put Cmd+Opt+S where S is on QWERTY for AZERTY and Dvorak users; Shift+punctuation by `code` differs from the unshifted rule on Dvorak. Whether Windows reports AltGraph for left Ctrl+Alt on AltGr layouts _(unchecked)_ decides if Polish users can reach `Mod+Alt+S`. QA's exploratory pass (#56) should press these.
- **Preventing more keys on macOS desktop** changes ADR 0018 §4; a key the page now prevents no longer reaches a native item. Only planned or disabled items are affected, but nothing has run on a Mac.
- **Browser features in the tab:** the prevent rule takes every bound key from the browser outside text fields, planned ones included. For example: Mod+D (bookmark), Mod+R (reload) and page zoom by key; the developer tools keys Cmd+Option+I on macOS (`object.path.intersect`) and Ctrl+Shift+I and Ctrl+Shift+C on Windows and Linux (below); Firefox's Ctrl+Shift+K (console, `object.component.editMain`) and Ctrl+Shift+E (network, `file.export.batch`); Mod+L (address bar, `object.lock`); Cmd+Comma (browser settings on macOS, `object.hide`); Cmd+Y (history in Chrome on macOS, `view.panel.layers`); Ctrl+E and Ctrl+K (address-bar search in Chrome on Windows; `file.export.selected`, `object.component.make`); Mod+G and Mod+Shift+G (find next and previous; `object.group`, `object.ungroup`); and Mod+Shift+A (Chrome's tab search, Firefox's add-ons; `edit.deselectAll`). That is intended; menus and pinch still zoom the page.
- **Browser developer keys in the web build:** on Windows and Linux the prevent rule for planned keys also blocks Ctrl+Shift+I (planned `file.import`) and Ctrl+Shift+C (planned `object.addColorToAssets`) outside text fields, so they no longer open the browser's developer tools; F12 is unbound and still does. Accepted for parity with XD's keys, and listed for Lance.
- **Bundle:** two JSON files (a few kB) and the parser load at startup.

## As built (slice 12a)

Built as decided. Where the code had to choose:

- **Punctuation by the typed character, wherever it is typed** (§4 rule 5): without Shift or Alt, a typed `,` `.` `;` `'` `[` `]` `-` `=` `+` names its key whatever `code` says, so AZERTY's `,` (on KeyM), Dvorak's `,` (on KeyW) and BÉPO's `'` (on KeyN) match as the ported rows require. Only a non-ASCII character, Shift or Alt falls back to `code`. Digits still come first, so AZERTY's unshifted `-` on Digit6 is Mod+6, not Zoom Out; QA's layout pass (#56) should look at it.
- **Ported rows that changed, beyond §4's list:** AZERTY `z` on KeyW with Ctrl is `edit.undo` (the file matcher didn't know Undo), and the macOS half of the AltGr row (Cmd+Option+S with `modifierAltGraph`) is `object.path.subtract`, because AltGr is only checked off macOS.
- `shortcutFor` stays in `commands/shortcuts.ts` and reads the primary keys of `bindings(os)`. `keymap.ts` exports `KEY_NAMES` and `KeymapError`, whose `problems` lists each refusal.
- The hook is a `keymap` getter on `window.__bpTest` next to `document` (`canvas/test-hooks.ts`), so `BpTestHooks` types it for `e2e/`; `e2e/support/hooks.ts` re-exports `BpTestKeymapHooks`, `KeyDispatch`, `KeyOutcome` and `TestBinding`. `App` registers it with the document hooks in its `e2e` effect, and `onDispatch` forwards to it through a ref.
- File commands log `ran` or `disabled` when they are tried. They go through the same `runsNow` rule as every other key (no run on an IME composition, nor on a repeat unless the binding sets `repeat`), so the two paths can't disagree; they still prevent every press and run from text fields.
- Planned keys are prevented too, which in the web build on Windows and Linux takes Ctrl+Shift+I and Ctrl+Shift+C from the browser's developer tools (see Risks). The clipboard keys log `passthrough` on every press, repeats included, since nothing runs.
- ADRs 0015, 0017, 0018 and 0019 still name `SHORTCUTS`, `matchFileShortcut` and the old `listenForShortcuts`; they are left as the record of their decisions, and this ADR supersedes those parts. `docs/ui/app-menu.md` section 9 is updated.

## As built (slice 12b)

The panel keys are built, as `docs/ui/shell-layout.md` section 11.8 specifies. Where the code had to choose:

- **The panel state is a store on the runtime.** `shell/leftPanelStore.ts` (no React) holds `{ open, width }` and persists committed changes to `bp.ui.leftPanel` as before; `DocumentRuntime.leftPanel` is the app's one store, and `Workspace` renders it through `useLeftPanel(store)` (a bare `Workspace`, as in tests, makes its own). So `view.panel.layers`, `view.panel.assets` and `view.panel.plugins` are ordinary built commands: `run` calls `runtime.leftPanel.togglePanel(id)`, the same call as the toggle's `onClick`, from the keymap (Mod+Y, Mod+Shift+Y; Plugins unbound), the hamburger and the macOS bar.
- **Enablement and labels:** enabled whenever no dialog is open (the general `isEnabled` rule), also while a file command runs. `CommandState` gains `openPanel: PanelId | null`, so labels read `Hide <X> Panel` for the open panel and `Show <X> Panel` otherwise, with `checked` left null. The native bar subscribes to the store, so its labels follow every route; a resize changes nothing it shows, so `sameState` keeps drags from resending the bar. A held key still runs once (§1: no `repeat`).
- **The focus rule** is in `Workspace`. A store listener runs before React removes the old panel's content, so it notes when focus is inside `#left-panel` as the open panel changes; a layout effect after that commit moves focus to the closed panel's toggle on a close, or to the open panel's toggle on a switch whose focused element is gone. One path for the button, the key and both menus, so a click in WebKit (which doesn't focus the button) is covered too.
- **Closing mid-drag:** the store's close saves the width reached so far (the drag's live width is already in the state), and `LeftPanel` clears its drag and `body`'s `cursor` and `user-select` in a layout effect when the panel closes, since the resizer's own handlers never see the release.
- **Tooltips brought forward for these three buttons:** `title` is `${name} (${formatKeys(keys, os)})` from `shortcutFor`, and Layers and Assets carry `aria-keyshortcuts` from `ariaKeyshortcuts`; Plugins shows its name only. The accessible names are unchanged. The tools' tooltips stay with #15.

## Rejected

- **Keymaps as `.ts` files** (typed by `Keys` for free): #12 asks for data files, and a later customization or shortcut window reads JSON more easily.
- **One file with `mac` and `other` per entry** (today's shape): the per-OS diff is the reason for two files, and XD's list is published per OS.
- **Letting planned keys through to the browser:** the key would change meaning when its command ships, and reload or page zoom are worse than nothing.
- **Everything by `code`:** Mod+letter must follow the printed letter (ADR 0015 §3), and German users zoom with the `+` key they see.
