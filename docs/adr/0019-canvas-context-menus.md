# ADR 0019: The canvas context menu (#11, slice 11d)

- **Status:** Proposed (2026-12-16). System Architect persona; final approval by Lance on merge
- **Issue:** #11. Builds on [ADR 0003](0003-commands-undo-selection.md) §4 (selection), [ADR 0004](0004-render-geometry-hit-testing.md) §4 and [ADR 0008](0008-render-selection-overlay.md) (hits, overlay) and [ADR 0017](0017-menu-spec.md) (menu data). Look and interaction: [context-menus.md](../ui/context-menus.md)

## Context

A right-click on the canvas selects what is under the pointer and opens a menu. Today `@bp/ui` has no canvas input at all, the canvas doesn't draw the editor's selection, and all panel code is inside `AppMenu.tsx`.

**Scope:** canvas only, with in-app panels on every platform, the macOS desktop app included. **Out:** the layers (#24) and assets (#35) menus, which should reuse §1 and §2, and left-click, marquee, hover and handle drags (#18).

_(ran)_ means run in headless Chromium 158 on Linux, on a small test page and not in the app. Everything else comes from reading the code. The ADR describes what this slice's PR (#167) builds, with the changes the review accepted recorded in place.

## Decision

### 1. The trees

`CANVAS_SELECTION_MENU` and `CANVAS_EMPTY_MENU` in `menu-spec.ts`, resolved by `resolveMenu`. Submenus that `MENU_BAR` also has (Path, Arrange, Guides) become shared constants; `view.zoom` is a new submenu id. Entries name command ids without an `os`, so Cut, Copy and Paste are `edit.cut` and so on, also on macOS, where the menu bar uses system roles.

**One addition:** a `command` entry may have `label?: PerOs<string>`, which replaces the command's label. `file.export.selected` is called "Selected…", which only makes sense inside Export ▸; here it must read "Export Selected…". Use it only where a label depends on its parent menu.

Only Delete is built. Every item of the empty-canvas menu is still planned, so in this slice that whole menu is disabled.

### 2. One menu engine, two owners

Move the code of `AppMenu.tsx` that isn't about its button into `menus/menu-popup.tsx`: a `useMenuPopup` hook (state, timers, pointer, keyboard, dismissal) and `MenuPanel`. Move it, don't rewrite it.

```ts
export interface MenuPopupOptions {
  runtime: DocumentRuntime;
  os: OsId;
  host: MenuHost; // passed to resolveMenu
  label: string; // the root panel's aria-label
  testId: 'app-menu' | 'context-menu'; // `${testId}-panel-root`, `${testId}-item-edit.delete`
  /** Where focus goes when the menu closes by itself, and before a command runs. */
  focusTarget(reason: 'dismiss' | 'command', openedBy: 'keyboard' | 'pointer'): HTMLElement | null;
  /** A press here isn't outside the menu: the hamburger's button. */
  owns?(target: Element): boolean;
  onOpenChange?(open: boolean): void; // synchronous
}
export interface MenuRequest {
  entries: readonly MenuEntry[]; // fixed while open; only labels and `enabled` change
  by: 'keyboard' | 'pointer';
  start: 'first' | 'last' | null;
  place(size: Size, viewport: Size): Placement; // called once, before paint
}
export interface MenuPopup {
  open: boolean;
  rootId: string; // the root panel's DOM id, for `aria-controls`
  isOpen(): boolean; // open now, also before the render that shows it; for window listeners
  show(request: MenuRequest): void; // each call remounts the panels, so the root is placed again
  close(restoreFocus: boolean): void;
  panels: ReactNode; // the portal, or null
}
export function useMenuPopup(options: MenuPopupOptions): MenuPopup;
```

- **`host`:** the hamburger passes `{ group: 'other', desktop }`, as before the move. The context menus pass `{ desktop }` with no `group`, so command labels follow the OS's group (Mac labels on a Mac, in the web build too), which suits a panel shown at the pointer. The context trees have no `os` entries, so only labels differ. This is the one place two owners resolve labels differently.
- **`isOpen()`** exists because `open` lags `show` and `close` by a render, and the `window` listeners must see the change at once (AppMenu's F10 listener read `openRef` for the same reason before the move).
- **Each `show()` remounts the panels.** Both owners only call it while closed (the hamburger checks `!open`; the context menu is blocked by `isMenuOpen()`), so nothing observable changes; it guards a future owner.

- **It is a hook in an owner that stays mounted,** not a component that mounts on open: swallowing the click that dismissed the menu outlives the menu, and unmounting would cancel it.
- `AppMenu` keeps its button, F10, `MENU_BAR` and `placeRoot`. **`AppMenu.test.tsx` and `e2e/app-menu.spec.ts` pass unmodified;** that is the check on the move.
- **One small change for the hamburger too:** panels prevent the browser's own menu on a right-click, as the UI spec asks.

### 3. `CanvasContextMenu` handles the events

`menus/CanvasContextMenu.tsx` is a sibling of `DocumentCanvas` in `App`, inside `Workspace`. It renders nothing until it opens. Its listeners are native and on `window`, like F10's. Don't use React handlers on an element around it: React events from a portal bubble to the portal's React ancestors, so a right-click on a row would reach the canvas.

**`contextmenu`** with its target inside `main`:

1. `preventDefault()`, unless the target is a text entry (`isTextEntry`), which keeps the browser's menu (its own copy and paste).
2. Stop if the canvas isn't ready, a dialog is open, `inGesture` is true, a menu (this one or the hamburger) is already open (`isMenuOpen()`), or **this press closed a menu** (below).
3. `selectionForContextMenu` (§5), then `editor.setSelection`.
4. Read the new selection, choose the tree, and `show` it at the pointer. All of this is synchronous, so the rows are right from the first paint.

- **Open on `contextmenu` only, never on `pointerdown`.** On Linux it comes on the press, before `pointerup` _(ran)_, so the button is released over an open menu. That runs nothing: `MenuPanel` only acts on a release after a press of the primary button.
- **A right press that closes a menu doesn't open another** (UI spec §6). Preventing `pointerdown` doesn't stop `contextmenu` _(ran)_, so a capture `pointerdown` listener records `isMenuOpen()`. Add it on mount, with stable dependencies: it must run before the popup's own listener, which is added on open and closes the menu. `stopPropagation` there doesn't stop other listeners on `window`. Any new keydown clears that record, except an auto-repeat: on Windows `contextmenu` comes after the release, and a modifier held through the press repeats its keydown before it.
- **Keyboard:** `keydown` of `ContextMenu`, or of `F10` with only Shift, when the focus is in `main` (but not in a text entry) or on `body`, where it is after loading. It skips step 3 and focuses the first row. `preventDefault()` there also stops Chromium's `contextmenu` _(ran)_. Windows may still send one on release _(not tried)_; it then lands on a panel, which prevents it. A repeat opens nothing.
- **Plain F10 while it is open:** close this menu and let `AppMenu`'s listener open the hamburger. This works because the `keydown` listener is on `window` in the **capture** phase: it closes this menu before `AppMenu`'s bubble-phase listener on `window` opens the hamburger and focuses its first row. It also runs before `listenForShortcuts` and the panel's React handler, which is harmless: it acts only on F10, Shift+F10 and ContextMenu, and the open path checks the focus.
- A `wheel` outside the panels closes it.

### 4. How the canvas gives a hit

`CanvasView` stays free of the editor. It gets two props, `selection?: readonly NodeId[]` and `handleRef?: Ref<CanvasHandle>`. `App` owns the ref, and `DocumentCanvas` passes it through.

```ts
export type CanvasHit = OverlayHit | { readonly kind: 'node'; readonly hit: HitResult };
// Client (viewport) CSS px, as pointer events give them. Named apart from `menu-geometry`'s and `@bp/render`'s
// `Point` and `Box`, which are other coordinate spaces.
export interface ClientPoint {
  readonly x: number;
  readonly y: number;
}
export interface ClientBox {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}
export interface CanvasHandle {
  isReady(): boolean; // a renderer exists
  hitAt(client: ClientPoint): CanvasHit | null; // overlay first, then the document
  selectionBox(): ClientBox | null; // from the last frame; the keyboard anchor
}
```

`hitAt` subtracts the canvas's `getBoundingClientRect()`, then asks `renderer.hitTestOverlay(point)`, then a new `Renderer.hitTestDocument(point): HitResult | null`. That method calls `hitTest` with the renderer's **own** document, page and viewport. The `viewport` prop would be wrong: `setViewport` can also be called on the renderer directly, as the test hook does. `@bp/render` still imports only `@bp/model`.

### 5. The pick rule

`canvas/pick.ts`, pure functions without DOM or React:

```ts
export interface Pick {
  readonly id: NodeId;
  readonly focusedGroupId: NodeId | null;
}
/** What a plain click picks (ADR 0004 §4). #18 reuses it. Null for nothing, and for a handle. */
export function pickNode(doc: BpDocument, hit: CanvasHit | null, focusedGroupId: NodeId | null): Pick | null;
/** Null: leave the selection as it is. */
export function selectionForContextMenu(
  doc: BpDocument,
  hit: CanvasHit | null,
  selection: Selection,
): SelectionInput | null;
```

- **`pickNode`:** a title gives its artboard. For a node, if `focusedGroupId` is on `path` above the hit, the next node on `path`, keeping that scope. Otherwise the scope is null and it is `path[0]`, or `path[1]` if `path[0]` is an artboard and there is more.
- **`selectionForContextMenu`:** a handle changes nothing. Neither does a hit with a selected node on its `path`, but an artboard only counts when the hit is the artboard itself: with the artboard selected, a right-click on an object in it selects the object. Otherwise it selects the pick, or clears the selection when there is none. Modifier keys are ignored.
- **Artboard background** picks the artboard (UI spec §4). #18 can tell it apart by `hit.part === 'background'`, if a left-click there should start a marquee instead.
- **Locked objects** are passed through, as ADR 0004 §4 says. See [Open points](#open-points).

### 6. Selection: drawing and history

- `DocumentCanvas` adds a second `useSyncExternalStore` with the snapshot `editor.getState().selection`. The editor keeps that object while it doesn't change, so moves in a drag add no render beyond today's one for the document, and `Workspace` never renders.
- `CanvasView` gets an effect on `[active, selection]`, after the document effect and **before** the test hooks: `renderer.setOverlayState({ selection, hoverId: null })`. It skips this when `selection` is undefined, which also keeps the fake renderers in the existing tests valid.
- **`__bpTest.setOverlayState` keeps working:** `overlay.spec.ts` never changes the editor, so the effect doesn't run again after the hooks attach. The rule is the one for `loadDocument`: a spec uses that hook or `document`, not both.
- **Handles appear with the selection** (ADR 0008 draws them) and do nothing until #18. No flag to hide them.
- **Not in undo history and not an edit** (ADR 0003 §4). Delete records the selection it started from, so Undo brings back the object and its selection.

### 7. Keys, dialogs and busy

- `App` keeps one "open" ref per menu, and `listenForShortcuts`' `menuOpen` is true if either is. One shared boolean would depend on the order of two menus' callbacks. As with the hamburger, no page shortcut runs while the context menu is open.
- **Dialogs:** none opens over a dialog; a dialog that opens closes the menu without moving focus (already in the moved code).
- **Busy:** the menu opens, and rows follow `isEnabled`. Delete stays enabled, as it does for the key and the hamburger (ADR 0017 §2). If an Open finishes meanwhile, the selection is pruned and Delete turns grey. ADR 0018's stricter rule is only for the macOS menu bar, which stays reachable behind a file sheet.
- **Focus** goes to `main`, both on dismissal and before a command.

## File by file

Suggested commits: 1 the move, 2 the canvas, 3 the data, 4 the menu and E2E.

| File                                                                    | Change                                                                                      |
| ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 1. `ui/src/menus/menu-popup.tsx` (new), `AppMenu.tsx`                   | §2                                                                                          |
| 2. `render/src/renderer.ts`                                             | `hitTestDocument`                                                                           |
| 2. `ui/src/canvas/CanvasView.tsx`, `ui/src/document/DocumentCanvas.tsx` | §4, §6                                                                                      |
| 3. `ui/src/canvas/pick.ts` (new)                                        | §5                                                                                          |
| 3. `ui/src/menus/menu-spec.ts`                                          | Two trees, shared submenus, `label?`. `mac-menu.fixture.json` doesn't change                |
| 3. `ui/src/menus/menu-geometry.ts`                                      | `placeAtPoint(point, size, viewport)`: flip, then clamp (UI spec §5)                        |
| 4. `ui/src/menus/CanvasContextMenu.tsx` (new), `App.tsx`                | §3, §7. Props: `runtime`, `os`, `desktop`, `canvas` (the ref), `isMenuOpen`, `onOpenChange` |
| 4. `ui/src/document/strings.ts`                                         | Two strings: the panel's label and the keys announced on `main`                             |
| 4. `ui/src/shell/Workspace.tsx`                                         | `aria-keyshortcuts="Shift+F10 ContextMenu"` on `main`                                       |

## Tests (#62)

**Vitest:**

- **`pick`,** as a table: no hit, handle, title, background, object, object in a group, group outside artboards, focused group, hit outside the focused group; selected object, one of several, a selected group's member, object in a selected artboard.
- **`menu-spec`:** per context tree, the exact ids; no command or submenu id twice; no system items; "Export Selected…".
- **`menu-geometry`:** `placeAtPoint` at each edge and when too tall.
- **`renderer`:** `hitTestDocument` with a panned and zoomed viewport; null without a document; a locked object passed through to the one below (null with nothing below); a hidden one can't be hit.
- **`CanvasView`:** the overlay is set on a new selection, not on a new document, and again after a rebuild; not called without the prop. `hitAt` with an offset canvas, overlay before document.
- **`CanvasContextMenu`,** on a real runtime with a fake handle: each "stop" of §3 prevents the browser's menu and changes nothing; selection before opening; right press with either menu open; both keys, with focus in `main`, on `body` and elsewhere; F10; focus after Escape and after Delete; no Undo entry and not edited after selecting; the primary press that dismisses it is consumed and its click swallowed; a right-button press, drag and release without `contextmenu` starts nothing; a modifier's auto-repeat doesn't clear "this press closed a menu".
- **`App`:** Delete and Mod+S run nothing while it is open. A right-drag leaves the renderer's viewport, the selection and the editor alone.

**Playwright,** with `document.dispatch`, not `loadDocument` (its ids aren't in the editor), and after the canvas is ready:

- A right-click on an object selects it (`document.selection()`, `overlaySelection()`); Delete removes it; Undo restores both.
- A right-click on one of two selected objects keeps both; on empty canvas it clears the selection and shows the other tree.
- The same after `setViewport` with pan and zoom: real coordinates are what the unit tests can't show.
- Near the bottom-right corner the panel is inside the window. Shift+F10 opens it on the first row. With the hamburger open, the first right-click only closes it.
- `overlay.spec.ts` and `app-menu.spec.ts` unmodified.

**By hand, not covered by CI:** the desktop webviews (WebView2, WKWebView, WebKitGTK), the Menu key on Windows, Ctrl+click on a Mac, and touch.

## Risks

- **The move of about 600 lines** is the largest risk: its timers, refs and listener order matter. Do it as its own commit, with no behavior change besides the panels' `contextmenu`.
- **The selection now costs frames in real use:** with something selected, each document change rebuilds the renderer's parent index (0.55 ms for 5,000 nodes, measured in ADR 0008) and lays out the box. It is within that budget; #18's drags are the first real load.

## Open points

1. **Locked objects.** A right-click could select them; ADR 0004 passes through. This note keeps ADR 0004 (EM decision), because `node.delete` ignores locks, so the only working item would delete a locked object. The cost is that Unlock can't be reached on the canvas. #25 builds Lock and should decide for left- and right-clicks together; `hitTest` already has `includeLocked`.
2. **Artboard background.** Since it selects the artboard, a right-click on empty space, or on a locked object, followed by Delete removes the whole artboard. The outline shows it and Undo restores it.

## Rejected

- **A copy of the panel code,** or a component that mounts on open: two versions of the pointer and focus rules, or a lost click swallow (§2).
- **Hit testing in `ui` with the `viewport` and `doc` props:** they can differ from what is drawn.
- **`CanvasView` subscribing to the editor,** as ADR 0008 sketched: `DocumentCanvas` already does, and the canvas stays testable without one.
- **A native popup on macOS:** it needs new Rust commands and permissions, and nobody can test it here.
