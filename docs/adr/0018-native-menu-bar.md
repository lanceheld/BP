# ADR 0018: The native macOS menu bar (#11, slice 11c)

- **Status:** Proposed (2026-12-16); built in the PR for slice 11c, **not yet compiled or run on macOS** (see [As built](#as-built)). The PR for slice 11c has the final status. §4 amended by [ADR 0020](0020-keymap.md) §6 (planned and disabled keys are prevented too). §1 amended by [ADR 0022](0022-recent-files.md) §6: the number of Open Recent rows changes the structure, and the bar sends `menu_set` again then, each time with a new channel (built in slice 9c-2; rebuilding while the menu is open is _(unchecked)_ on a Mac, checklist item 11). §2's "once per page load" for `menu_set` no longer holds. §3 amended by ADR 0022 As built (9c-2): a failed `menu_update` sends the whole bar again, and `show` rejects if that fails too, so `show` resolves only once Rust has the nodes. System Architect persona; final approval by Lance on merge; needs Security review (new commands, fewer permissions)
- **Issue:** #11; also the 11c items of #156 and #160. Builds on [ADR 0016](0016-window-close.md) §5 (Quit) and [ADR 0017](0017-menu-spec.md)

## Context

On macOS the app has Tauri's default menu with our own Quit, and no File commands. This slice shows `MENU_BAR` there. **Out of scope:** context menus (11d), recent files (#9), plugins (#53), the About window (#61), and the quit paths in #154.

**Nothing here can run, or even compile, for macOS:** CI and the development machine are Linux. So the code is the same on every OS, a runtime switch turns it on, and what only a Mac can show is in the [checklist](#by-hand-on-a-mac).

Versions read: tauri 2.13.0, muda 0.22.2, wry 0.58.2. _(ran)_: on Linux (WebKitGTK, Xvfb, openbox), in a throwaway copy of the app with a prototype of §2 and a small test page. _(source)_: read, not run; for WebKit that is Apple's published 7610 source (Safari 14), read through a summary. _(unchecked)_: neither.

## Decision

### 1. Where it lives

| Place                                         | What                                                                                                                                                                   |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/platform/src/menu.ts`               | `Key`, `Keys`, `SystemRole`, `MenuNode`, moved from `ui`, and `PlatformMenuBar`                                                                                        |
| `packages/platform/src/tauri/menu.ts`         | `createTauriMenuBar(invoke, createChannel)`: sends the bar, then only changes                                                                                          |
| `packages/ui/src/menus/native-menu.ts`        | `connectNativeMenu(runtime, bar, onFailure)`: state to nodes, and clicks to `runCommand`. No React                                                                     |
| `apps/desktop/src-tauri/src/menu.rs`          | The node types, validation and accelerators as pure functions; a thin builder over `tauri::menu`; the two commands                                                     |
| `packages/ui/src/menus/mac-menu.fixture.json` | `resolveMenu(MENU_BAR, 'mac', <clean state>)`. Vitest compares it with the code, and `cargo test` feeds it to Rust, so the two sides can't drift without a failed test |

```ts
export type MenuNode<Id extends string = string> =
  | { kind: 'item'; id: Id; label: string; keys: Keys | null; enabled: boolean; checked: boolean | null }
  | { kind: 'submenu'; id: string; label: string; items: MenuNode<Id>[] }
  | { kind: 'separator' }
  | { kind: 'system'; role: SystemRole };

export interface PlatformMenuBar {
  /**
   * Shows `nodes` in the system's menu bar. Later calls may change only labels and `enabled`, and replace `onCommand`,
   * which gets the id of a chosen item. Rejects if the bar can't be shown.
   */
  show(nodes: readonly MenuNode[], onCommand: (id: string) => void): Promise<void>;
}
// new member: Platform.menuBar: PlatformMenuBar | null; null on the web
```

`ui` keeps `MenuNode<AppCommandId>` and re-exports the moved types, so its other files don't change.

### 2. Commands

| Command       | Argument                                          | Effect                                                                                    |
| ------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `menu_set`    | `nodes: MenuNode[]`, `onCommand: Channel<string>` | Validates, builds the whole bar, `app.set_menu`, replaces the channel. Once per page load |
| `menu_update` | `items: { id, label, enabled }[]`                 | `set_text` and `set_enabled` on the items with these ids. Unknown ids are ignored         |

- **Both are synchronous commands,** so they run on the main thread, which menus need _(ran)_. Building 93 items took 5 to 19 ms, and an update of one item 0.2 ms, in a debug build _(ran)_.
- **Validation,** before anything is built; an error leaves the old menu. At most 500 nodes and 4 levels; only submenus at the top; ids of 1 to 100 characters from `A-Za-z0-9._-`, unique; labels of 1 to 200 characters without control characters; known roles only; `quit` exactly once; `keys` in the grammar of ADR 0017 §4. `menu_update` checks its count and labels the same way. A non-null `checked` is refused, because nothing is checkable yet: the first such command adds `CheckMenuItem`, and must handle that muda flips the check mark itself on a click _(source)_.
- **Accelerators:** `Mod` becomes `CmdOrCtrl`; the rest passes through. **Tauri silently drops an accelerator it can't parse** _(source)_, so a Rust test parses every key of the fixture with `muda::accelerator::Accelerator` (a dev-dependency, the version already in `Cargo.lock`).
- **Only keys with `Mod` are registered.** Bare Backspace (Delete, #160), `Alt+1` to `Alt+3` and `Alt+Shift+K` type or delete in text fields. A native item can't show a key without registering it, so these items show none.
- **Labels** double `&` _(ran: `A & B` shows as written)_.
- **Ids:** Rust prefixes page items with `cmd:`, so a page item can't pose as `quit`. The submenus `window` and `help` get Tauri's `WINDOW_SUBMENU_ID` and `HELP_SUBMENU_ID`, which make macOS add its window list and Search field _(source)_.
- **Never hold the state's lock while calling Tauri or dropping a channel,** as in `WindowGuard`.

**Permissions:** add `allow-menu-set` and `allow-menu-update`, and **remove `core:default`**. It lets the page build and replace native menus through Tauri's own API (#156) _(source)_, and the page uses nothing in it: `invoke` and `Channel` work without it, and `plugin:menu|create_default` is then refused _(ran, with the test page)_. A hijacked page can then only relabel our bar, with Quit in it, which is no access to data. The page could already block closing (ADR 0016 §8).

### 3. State updates

`connectNativeMenu` subscribes to the editor, the session and the dialogs, outside React. Each notification costs one `readCommandState` and a field-by-field comparison (`sameState` moves from `AppMenu.tsx` to `app-commands.ts`). Only when a field changed does it call `resolveMenu` and `show`.

The adapter sends `menu_set` the first time and after that only the items whose label or `enabled` changed, by id. **One call is in flight at a time;** states that arrive meanwhile replace each other, and the newest is compared with what was last sent successfully. A failed update is logged, and the whole bar is sent again with `menu_set`; if that fails too, `show` rejects (changed in slice 9c-2, ADR 0022 As built). StrictMode's second effect sends nothing new. The menu may lag behind by one round trip, which is harmless: `runCommand` checks fresh state.

**A click** goes to `on_menu_event`, which sends the id on the channel. The page checks that it is a known `AppCommandId` (`runCommand` throws on others, #156) and calls `runCommand`; an Open Recent row goes to `runMenuItem` instead (ADR 0022 §6). While the page hangs, clicks queue and run when it recovers, like closes (ADR 0016 §1).

**User activation doesn't matter here.** Only browser file pickers need it. On desktop, `fs_open_dialog` and `fs_save_dialog` show native dialogs from Rust _(source)_, so a command that starts from a channel message can open them.

### 4. A shortcut runs once

On macOS the page gets the key first. WebKit passes it to the page and tells AppKit that it was handled; only if the page did **not** call `preventDefault` does WebKit send the event again, and then it reaches the menu _(source)_. wry leaves this alone for a window's main webview _(source)_. So:

| Case                                                                       | Who runs it                                                                 |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| File commands, Undo, Redo                                                  | The page. `listenForShortcuts` always prevents them, also when nothing runs |
| Undo, Redo in a text field                                                 | The page leaves them alone, so the menu item runs: see §5                   |
| A command with a menu key that the page doesn't listen for                 | The menu                                                                    |
| Focus outside the webview                                                  | The menu                                                                    |
| Focus in a native file panel (a sheet on macOS), while a file command runs | The menu, so Undo, Redo and Delete are disabled then: see §5                |

**The rule for #12:** a listener that runs a command calls `preventDefault` synchronously; one that doesn't run it doesn't. On Linux the order is reversed (an enabled item takes the key and the page never sees it; a disabled one lets it through), and it also runs once _(ran)_.

There is no timer or other guard against a double run: if the checklist finds one, the fix is to not register the keys that the page handles.

### 5. Text fields

There are no text fields yet, but #20 or #23 will add one. **A disabled item with Cmd+C would break copying in them:** WebKit doesn't copy on the key itself; the menu item's `copy:` action does it _(unchecked; a known need of apps built on WKWebView)_, and ours sends no such action, enabled or not _(source)_.

- **Cut, Copy and Paste** become system roles on macOS: `cut`, `copy` and `paste` join `SystemRole`, and the tree gets `sys('cut')` and so on next to `cmd('edit.cut', 'other')`. They are macOS's own actions and are always enabled, because muda can't disable them. On the canvas they reach the page as `copy`, `cut` and `paste` DOM events _(ran on Linux)_, which is what #26 should handle for both the key and the menu. Until then they do nothing useful there; recent WebKit may replace the clipboard with nothing when Copy has no selection _(reported, unchecked)_, as it can with today's default menu.
- **Undo, Redo, Delete and Select All** stay our items. While a text field has the focus (`isTextEntry(document.activeElement)`, read on `focusin`, `focusout` and every state change), they are enabled with their plain labels, also in a dialog. Choosing one then runs `document.execCommand` with `undo`, `redo`, `delete` or `selectAll` instead of `runCommand`, after checking the focus again. `execCommand('undo')` in an input works and doesn't touch the document's history _(ran on Linux)_.
- **While a file command is running** (`busy`), Undo, Redo and Delete are disabled in the bar and refused on a click, on fresh state. A native file panel is not one of our dialogs, and on macOS it is a sheet that blocks its window but not the menu bar. The panel's name field has the keyboard, so Cmd+Z never reaches the page and would reach our Undo item, and edit the document behind the sheet _(source; review of the first version, not run on a Mac)_. Keys on the canvas still go through the page's listener, so Undo during a quick Save keeps working there. With a DOM text field focused the four items stay enabled, because they then edit the field. **Cmd+A in the panel's name field does nothing yet,** because Select All is our item and disabled (planned, #18), where Tauri's default menu had one: a `selectAll` system role would fix it, once #18 has decided what Select All does on the canvas.

### 6. Quit, and when the page isn't there

- **Quit** stays as ADR 0016 §5: our item, id `quit`, Cmd+Q, handled in Rust by `close()` on the `main` window, so the close guard asks about unsaved changes. Only where it is built moves, to `menu.rs`. Rust supplies the label, not the page. This label and the small bar's "Blank Page" and "Window" are English strings in Rust, for #54 like ADR 0016's dialog text; the roles' own labels (Hide and so on) come from the OS.
- **Before the page has loaded:** `setup` starts with a small bar made by the same builder: Blank Page (Hide, Hide Others, Show All, Quit) and Window (Minimize). `menu_set` replaces it. Tauri's default menu is no longer used.
- **After a crash or reload** the last bar stays and Quit works. Page items do nothing until the new page calls `menu_set` _(ran: a reload sets the bar again)_.
- **While the page hangs,** choosing Quit with the mouse works, as does the red button; after 5 seconds ADR 0016's dialog appears. **Cmd+Q probably doesn't:** WebKit holds the key until the page answers (§4) _(source)_. Only native code could change that.
- **#154 stays open.** This slice covers the app menu's Quit and Cmd+Q, as before. Dock > Quit, logout, restart, shutdown, AppleScript and Force Quit still drop unsaved changes without asking. #154 should also list Cmd+Q on a hung page.

### 7. The hamburger

Today `App` doesn't render it when `platform.kind === 'tauri'` and the OS is macOS, and `Workspace.test.tsx` checks that _(source)_. The condition becomes: no hamburger when `os === 'mac'` and `platform.menuBar !== null`. **If `show` rejects, log it and show the hamburger,** so a bar that fails on a Mac we can't test on leaves a working app (it also has Exit there).

### 8. Runtime switch, and trying it on Linux

```rust
/// macOS; elsewhere only a debug build that asks for it, to look at the bar.
fn native_menu() -> bool {
    cfg!(target_os = "macos") || (cfg!(debug_assertions) && std::env::var_os("BP_NATIVE_MENU").is_some())
}
```

`run` installs the small bar, and `menu_set` accepts a call, only if this is true. Windows and Linux releases refuse it. With the page's existing `?os=mac` override (dev builds only), the real bar shows on Linux, with Ctrl for Cmd:

```sh
BP_NATIVE_MENU=1 pnpm --filter @bp/desktop tauri dev --config '{"build":{"devUrl":"http://127.0.0.1:1420/?os=mac"}}'
```

A `devUrl` with a query reaches the page _(ran)_. GTK shows Hide, Services and similar items as disabled _(source)_, and the page itself expects Cmd, so keys work only through enabled menu items.

**Mac-only code: none.** There is no `#[cfg(target_os = "macos")]` block; `cfg!` above is the only place that names macOS. What differs is inside Tauri and muda.

## Size

**One PR,** planned at about 300 lines of code and as many of tests (as built it is much larger: `menu.rs` alone is about 860 lines with its tests, and the PR about 3,000 lines with docs and the fixture); the prototype of the Rust half took about 100 lines. Splitting Rust from the page would leave commands that nothing calls. If it grows well past that, move the second bullet of §5 to a follow-up that blocks #20 and #23. Commits in order: the ADR; types to `@bp/platform`; `menu.rs` with permissions; adapter; `native-menu.ts` and `App`; docs; then fixes from review. Docs in the same PR: a status line in ADR 0016 (§5) and ADR 0017, and `docs/ui/app-menu.md` (the fallback in §7).

## Tests (#62)

**Vitest:**

- **Spec:** the fixture equals the resolved macOS bar. On macOS `cut`, `copy` and `paste` are roles and not commands; elsewhere the reverse. No key is used twice, counting the roles' keys. Submenus `window` and `help` exist.
- **`tauri/menu`:** the first `show` sends `menu_set` with all nodes; the next sends only changed items; no change sends nothing; three states during one call send one update with the newest; a failed update is logged and sent again with the next change; a rejected `menu_set` rejects `show`; a click calls the newest `onCommand`.
- **`native-menu`,** on a real runtime with a fake bar: an edit enables Undo with its label; a drag's later moves send nothing; a dialog disables the commands; `edit.undo` runs once; an unknown id and a command that has become disabled do nothing. With an input focused: the four items are enabled with plain labels, also in a dialog; Undo calls `execCommand` and leaves the document alone; after blur the state is the document's again. Stopping removes every listener.
- **`App`:** no hamburger with a bar on macOS; the hamburger with `?os=mac` and no bar, on Windows with a bar, and after `show` rejects. One `menu_set` in StrictMode.
- **One key, one run:** for each built command with a macOS key, the keydown is `defaultPrevented` outside text fields. §4 rests on this.

**`cargo test`** (CI runs it on Linux, in the job "Rust (desktop crate)", with `cargo fmt` and `clippy`), on pure functions: the fixture passes validation, and every accelerator in it parses; `Mod+Shift+S` maps to `CmdOrCtrl+Shift+S`; Backspace and `Alt+1` give none; `&` is doubled; each validation rule refuses its bad input; the small bar is valid and has Quit; `cmd:quit` isn't Quit; `default.json` has exactly the new permission list.

**Not automated:** building a real menu needs a display and GTK's main thread. Before the PR, run §8's command under Xvfb: the bar's items and order; Undo follows an edit; New, Save and Undo from the menu; Quit on an edited document asks. Also save and open a file, to confirm that nothing needed `core:default`. Add the Linux bar to #145.

### By hand on a Mac

Before any macOS build reaches users, together with ADR 0016's list:

1. The bar shows Blank Page, File, Edit, Object, Plugins, View, Window, Help, in that order, and there is no hamburger. Note any item macOS adds itself (Show Tab Bar, Merge All Windows and the like, from automatic window tabbing): none should appear unexpectedly.
2. Make three edits, press Cmd+Z once: **exactly one** is undone. The same for Cmd+Shift+Z, and for Undo chosen with the mouse.
3. Cmd+N, Cmd+O, Cmd+S, Shift+Cmd+S and Cmd+W each act once. File > Open and Save As show their dialogs.
4. Undo is grey in a new document, and reads "Undo …" after an edit.
5. Quit and Cmd+Q on an edited document ask; Cancel keeps it. Both work right after launch, before the page appears.
6. Hide, Hide Others, Show All, Minimize, Zoom, Full Screen and Services work; Window lists the window; Help has the Search field.
7. Once a text field exists: Cmd+X, C, V, A, Z, Shift+Cmd+Z and Backspace act on its text, not on the canvas.
8. In the Save As panel, with edits in the document: Cmd+Z, Shift+Cmd+Z and Backspace don't change the document (Undo, Redo and Delete are grey while it is open), and Cmd+X, C, V act on the name field. Cmd+A is known not to (§5). Also File > Open's panel.
9. With a hung page: Quit with the mouse, then Cmd+Q. Note what each does in #154.
10. With the canvas context menu open, and then the zoom dropdown: Cmd+Y and Backspace run nothing (the Layers panel doesn't toggle, the selection isn't deleted), and there is no beep. Arrow keys, Enter and Escape still work in the menu. ADR 0020 "Slice 12c" §A.
11. **Open Recent (ADR 0022 §6, slice 9c-2), unchecked:** at launch the rows appear once the list is read. Save As a large document to a new name and open File > Open Recent while it writes: when the save ends the list grows by one and the bar is rebuilt (`menu_set`) while the menu is open. Nothing crashes, the menu closes or shows the new rows, and a click on a row opens the file its label named, or nothing. Two files named `Index.bp` show their folders; a file name with `&` shows the `&`.

## Risks

- **All of the macOS behavior is untested.** The worst likely results are a command that runs twice (§4) and dead keys in text fields (§5). Items 2, 3 and 7 find both, and §7 covers a bar that doesn't appear.
- **Non-US keyboards:** AppKit matches the typed character and the page has its own rules (ADR 0015 §3), so a key the page doesn't recognize may still reach the menu. It still runs once.
- **The structure changes with the number of recent files** (ADR 0022 §6, slice 9c-2): the bar is then rebuilt with `menu_set`. Plugins (#53) will need the same.

## Rejected

- **Building the menu in the page with `@tauri-apps/api/menu`:** it needs `core:menu`, one round trip per item, and it leaves Quit to the page.
- **The full menu in Rust from the start,** from a generated file: page items would do nothing before the page has loaded, and the file could get out of date.
- **The menu alone handling keys on macOS:** disabled items and key repeats would behave differently from Windows and Linux, and only a Mac could test it.
- **Tauri events instead of a channel:** they need `core:event`, and any script in the page can listen or send.

## As built

- **Levels:** "at most 4 levels" is 4 levels of submenu, the top-level submenus being the first. The real bar needs 2.
- **Default menu:** `run` also calls `enable_macos_default_menu(false)`, so that Tauri doesn't build its default menu before `setup` replaces it. It is not a `cfg` block.
- **Quit's key** is `CmdOrCtrl+Q` in Rust (ADR 0016 said `Cmd+Q`), so that the Linux trial shows Ctrl+Q.
- **Packages:** `Platform.menuBar` is the fourth member; `createFakePlatform(fs, window, menuBar = null)`. `packages/ui/tsconfig.json` got `resolveJsonModule` for the fixture. The adapter and its tests are in `packages/platform/src/tauri/menu.ts`; the page's side is `packages/ui/src/menus/native-menu.ts`.
- **Linux run under Xvfb and openbox** (`BP_NATIVE_MENU=1`, `?os=mac`, `tauri dev`, a throwaway page that ran snippets in the page): the bar read Blank Page, File, Edit, Object, Plugins, View, Window, Help, with no hamburger; Edit > Undo went from grey to "Undo Artboard" after an edit; Undo from the menu undid it, Redo showed "Redo Artboard"; Ctrl+Z and Ctrl+Shift+Z each undid or redid exactly one of three edits; File > New, Save (native dialog, file written) and Open (file read back) worked; Quit on an edited document, and Ctrl+Q, showed the unsaved-changes dialog, and Cancel kept the document; `plugin:menu|create_default`, `plugin:menu|new` and `plugin:app|version` were refused without `core:default`. GTK printed four "no accelerator installed" warnings for Hide, Hide Others, Minimize and Quit when `menu_set` replaced the small bar, and showed Hide and the like with Ctrl keys, disabled.
- **Review fix:** Undo, Redo and Delete are disabled while a file command is running (§5), in `native-menu.ts` only; `menu.rs`, the capability and the dependencies are unchanged. Left for a follow-up: label and key validation in Rust, a partly failed `menu_update`, Cut, Copy and Paste in the small bar, Cmd+A in file panels, the muda pin and Rust advisories.
- **Not tried:** a text field (there is none), the hamburger fallback in a real run, a hung or reloaded page, and everything in the [macOS checklist](#by-hand-on-a-mac).
