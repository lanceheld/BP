# BP architecture

This document describes how BP's code is organized and how data moves through it. The stack itself, and why it was chosen, is recorded in [ADR 0001](adr/0001-tech-stack.md).

> **Status:** only `docs/` exists so far. The packages below are created by the monorepo scaffold (#3); interfaces here are sketches that #3 and later issues turn into code. Change this document through a PR when the design changes.

## Package layout

```
apps/desktop      Tauri 2 app (src-tauri + frontend entry)
apps/web          web build / PWA entry (same UI); required as the E2E target, deployment optional
packages/model    scene graph types, schema, migrations
packages/commands command bus, undo/redo
packages/render   CanvasKit renderer, hit testing
packages/ui       React chrome: panels, inspector, toolbar, menus
packages/io       .bp read/write, import/export
packages/platform abstraction over Tauri vs browser APIs (fs, menus, fonts, clipboard)
```

| Package                    | Owns                                                                                                                                                                                                | May depend on                                                |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `model`                    | Node types, document schema, ids, geometry helpers, schema version + migrations. Pure data and pure functions.                                                                                      | nothing (no React, CanvasKit, DOM or platform code)          |
| `commands`                 | Command definitions, command bus, the editor store (document + selection, Immer patches), undo/redo stack, dirty tracking ([ADR 0003](adr/0003-commands-undo-selection.md)).                        | `model`                                                      |
| `render`                   | Scene → CanvasKit draw calls, viewport, render loop, hit testing, resource caches (images, fonts, paths).                                                                                           | `model`                                                      |
| `io`                       | `.bp` serialization, import/export (SVG, PNG, PDF, `.xd` …). Pure transforms over bytes and models; no direct file access.                                                                          | `model`                                                      |
| `platform`                 | The **only** place that calls Tauri APIs or browser-specific APIs (File System Access, Local Font Access, clipboard, menus).                                                                        | `model` (types only)                                         |
| `ui`                       | React chrome, tools, keymap and menu specs (layout and theme specs: `docs/ui/`); turns user input into commands and subscribes `render` and autosave (via `io` + `platform.recovery`) to the store. | `commands`, `render`, `model`, `io`, `platform` (interfaces) |
| `apps/desktop`, `apps/web` | Composition roots: pick the platform implementation, mount `ui`, start the renderer.                                                                                                                | everything                                                   |

Rules (enforced by lint import boundaries once #3/#4 land):

- A package may depend only on packages listed above it in the table (apps → `ui` → `commands`/`render`/`io`/`platform` → `model`); no cycles. `model` imports nothing from the workspace.
- `commands`, `render` and `io` never import each other. They communicate only through the model and the store.
- No `@tauri-apps/*` import and no feature-detection of browser-only APIs outside `packages/platform`.
- `ui` depends on the `platform` **interface**; the concrete Tauri or browser implementation is injected by the app.

```mermaid
graph TD
  desktop[apps/desktop] --> ui
  web[apps/web] --> ui
  desktop --> platform
  web --> platform
  ui --> commands
  ui --> render
  ui --> io
  ui --> platform
  ui --> model
  commands --> model
  render --> model
  io --> model
  platform -. types .-> model
```

## Document model

The concrete schema, validation, serialization and migration design is in [ADR 0002](adr/0002-scene-graph-schema.md).

- The document is a plain JSON-serializable object: no classes, functions or cyclic references. This keeps it trivially serializable (`io`), patchable (Immer) and inspectable in tests (`window.__bpTest`).
- Nodes are stored **normalized**: a flat map `nodes: Record<NodeId, Node>` plus `children: NodeId[]` on containers, and a root list of artboards per page. Small, local patches follow from this.
- Every document carries a `schemaVersion`. `packages/model` owns forward migrations; loading an older file runs them in order. Each schema change ships with a migration and a test.
- Transient UI state (selection, hover, active tool, viewport) is **not** part of the document and not saved. Changing only the selection is not undoable, but each history entry records the selection before and after it, so undo/redo restores it ([ADR 0003](adr/0003-commands-undo-selection.md)).

## Data flow

```mermaid
flowchart LR
  input[Pointer / keyboard / menu] --> tool[Active tool or shortcut handler<br/>packages/ui]
  tool --> cmd[Command<br/>packages/commands]
  cmd -->|Immer produceWithPatches| store[(Zustand document store)]
  store -->|patches + inverse patches| undo[Undo stack]
  store -->|patches| dirty[Dirty flag]
  store -->|debounced| autosave[Autosave via io + platform.recovery]
  store -->|changed node ids| render[Renderer invalidation<br/>packages/render]
  store --> panels[React panels re-render via selectors]
```

1. **Input.** A pointer event, key press or menu item reaches `ui`. The keymap and menu specs map it to a command id; tools translate pointer gestures (in document coordinates) into commands.
2. **Command.** A command is a named, serializable intent (`{ type: 'node.move', ids, dx, dy }`). The command bus validates it and runs its reducer inside Immer's `produceWithPatches` against the document.
3. **Patches.** The store commits the new document and receives `patches` and `inversePatches`.
   - **Undo/redo:** the pair is pushed to the undo stack. Continuous gestures (dragging, typing in a field) coalesce into one undo entry by a transaction id. Undo applies the inverse patches; redo reapplies the forward ones.
   - **Dirty tracking:** the document is dirty when the undo pointer differs from the pointer at the last save. A save takes `editor.savePoint()` first and passes it to `markSaved(point)` when the write finishes, so edits made meanwhile stay dirty ([ADR 0014](adr/0014-web-fs-document-session.md)).
   - **Autosave:** patches mark the document as needing a save; a debounced job in `ui` encodes it with `io` and writes a recovery copy through `platform.recovery` ([ADR 0021](adr/0021-autosave-recovery.md)).
4. **Render invalidation.** The set of node ids touched by the patches is sent to the renderer, which marks their cached geometry/pictures and screen bounds dirty and schedules a frame.
5. **Chrome.** React panels subscribe to the store with selectors and re-render only when their slice changes.

`render` and `io` never import `commands`. The wiring in steps 3 and 4 (store subscription → autosave job, store subscription → renderer invalidation) lives in `ui` / the app composition root, which passes patches or changed ids to `render` and documents to `io`.

Commands are the single path for document changes, including those from import, plugins (#53) and tests. `window.__bpTest` records the last dispatched command.

## Render loop

Viewport math, world transforms, bounds and hit testing (renderer slice 1) are specified in [ADR 0004](adr/0004-render-geometry-hit-testing.md).

- **Scheduling.** Rendering is on demand: a frame is requested with `requestAnimationFrame` only when something is invalid (document patch, viewport change, selection or hover change, resource load). Multiple invalidations before the next frame collapse into one draw. No continuous loop while idle, except during prototype playback and animations.
- **Surface.** One CanvasKit WebGL2 surface sized to the canvas element × `devicePixelRatio`. On WebGL context loss the surface and GPU resources are recreated from the scene graph.
- **Viewport transform.** The view holds `zoom` and `pan`; the document→screen matrix is `scale(dpr) · translate(pan) · scale(zoom)`. All model geometry is in **document coordinates**; only the renderer and pointer handling know about screen space.
- **Draw.** Each frame:
  1. compute the damaged region: the union of old and new screen bounds of invalidated nodes, or the full viewport after a pan/zoom/resize;
  2. clip to the damaged region (dirty-rect), or clear everything when the region is large; start with full redraws and add dirty-rects once #55 benchmarks justify it;
  3. walk pages → artboards → nodes in z-order, culling nodes whose bounds miss the clip, and emit CanvasKit calls: paths, fills/strokes/gradients via `Paint`/`Shader`, effects (shadows and blurs) via image and color filters on a layer, not `MaskFilter` ([ADR 0006](adr/0006-render-effects-blend-goldens.md)), blend modes, text via the Paragraph API, booleans via PathOps (cached per node);
  4. draw overlays in screen space on top: selection boxes, handles, guides, smart-guide measurements, hover outlines;
  5. flush.
- **Caching.** Per-node caches (built paths, paragraphs, optionally recorded `SkPicture`s for complex groups) are keyed by node id and invalidated from patches.
- **Hit testing.** The pointer position is converted to document coordinates with the inverse view matrix. Candidate nodes come from a spatial index of document-space bounds (rebuilt incrementally from patches), then are tested precisely (path contains, stroke width, text bounds) top-down in z-order. Handle and overlay hits are tested first, in screen space, so handle size is independent of zoom.
- **Headless.** The same draw code runs against a CPU CanvasKit surface in Node for golden-image tests (#62) and for raster export. Golden images (`packages/render/goldens`, workflow in [CONTRIBUTING.md](../CONTRIBUTING.md) and [ADR 0006](adr/0006-render-effects-blend-goldens.md)) are generated on Linux, and Linux CI is the reference; on-screen output across webviews is expected to be visually consistent, not bit-exact.

## Platform abstraction

`packages/platform` exports one interface; `apps/desktop` injects the Tauri implementation and `apps/web` the browser one. Sketch (names will be finalized in #3):

```ts
export interface Platform {
  kind: 'tauri' | 'web';
  fs: {
    // Final for openFile/saveFile/readFile: ADR 0013, web adapter ADR 0014 (FileHandle is opaque; cancel = null; errors = PlatformFsError)
    openFile(opts: { accept: FileType[] }): Promise<FileHandle | null>; // native dialog / showOpenFilePicker / <input type=file>
    saveFile(
      handle: FileHandle | null,
      data: Uint8Array | (() => Promise<Uint8Array>), // lazy: called only after the target is chosen
      opts: { suggestedName: string; accept: FileType[] },
    ): Promise<FileHandle | null>; // null handle = Save As
    readFile(handle: FileHandle): Promise<Uint8Array>;
    savesByDownload(handle: FileHandle | null): boolean; // saving there downloads a copy (null = Save As); for wording (ADR 0015), and to skip recording download-only handles in recent files (ADR 0022)
  };
  // ADR 0022 (#9): files opened or saved lately, newest first, at most 10; ids cross into `ui`, never handles or paths.
  recent: {
    readonly supported: boolean; // false where nothing can ever be listed (no File System Access)
    list(): Promise<readonly RecentFile[]>; // { id, name, location?, openedAt }
    add(handle: FileHandle): Promise<readonly RecentFile[]>; // a download-only handle is ignored
    open(id: string): Promise<FileHandle | null>; // web: asks for read permission, so call it from the click; null = declined
    remove(id: string): Promise<readonly RecentFile[]>;
    clear(): Promise<void>;
  };
  // ADR 0021 (#9): one recovery copy per window, a whole `.bp` file. Web: IndexedDB; desktop: files in the app's local data folder (9b).
  recovery: {
    claim(): Promise<ClaimedRecovery | null>; // the newest copy no running window owns
    write(copy: { bytes: Uint8Array; name: string | null; savedAt: number }): Promise<void>;
    clear(): Promise<void>;
  };
  window: {
    // Final: ADR 0016. On the web both do nothing; `beforeunload` protects the tab.
    onCloseRequested(listener: () => Promise<void>): () => void; // the window stays open; resolve once the user has been asked
    close(): Promise<void>; // without asking
  };
  // ADR 0018. null on the web. On desktop it is non-null on every OS, but only macOS shows it (Windows and Linux releases refuse `menu_set`); wherever it isn't shown, `ui` renders the spec (#11) as the hamburger menu.
  menuBar: {
    show(nodes: readonly MenuNode[], onCommand: (id: string) => void): Promise<void>; // later calls send only changes
  } | null;
  fonts: {
    list(): Promise<FontFamily[]>; // system fonts (Tauri) or bundled + Local Font Access (web)
    load(face: FontFaceRef): Promise<Uint8Array>; // bytes handed to CanvasKit
  };
  clipboard: {
    read(): Promise<ClipboardPayload>; // BP nodes, SVG, PNG, plain text
    write(payload: ClipboardPayload): Promise<void>;
  };
}
```

| Capability          | Tauri (desktop)                                                                                                                              | Browser (web build)                                                                               |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Open / save         | Rust-side native dialogs + atomic-write commands on dialog-granted paths only (ADR 0013)                                                     | File System Access API; fallback to `<input type=file>` and download in Firefox/Safari (ADR 0014) |
| Autosave / recovery | `.bp` files in `app_local_data_dir()/recovery/`, one per window, owned through OS file locks, written by `recovery_*` commands (ADR 0021 9b) | IndexedDB, one copy per tab owned through Web Locks (ADR 0021)                                    |
| Recent files        | Empty until slice 9c-2: then paths in `app_local_data_dir()/recent.txt`, reopened through `recent_*` commands as new grants (ADR 0022 §8)    | IndexedDB `bp-recent` holding `FileSystemFileHandle`s; Chromium only (ADR 0022 §2)                |
| Closing the window  | Rust holds the close until the page answers, then offers to close after 5 s (ADR 0016)                                                       | `beforeunload`                                                                                    |
| Menus               | macOS: native menu bar (ADR 0018). Windows, Linux: hamburger menu in the page                                                                | Hamburger menu, rendered from the same spec (ADR 0017)                                            |
| Canvas context menu | In-app panels on every OS, rendered from the same spec (ADR 0019)                                                                            | The same                                                                                          |
| Fonts               | System font enumeration via Rust                                                                                                             | Bundled fonts, user-added font files, Local Font Access where available                           |
| Clipboard           | Tauri clipboard plugin (multiple formats)                                                                                                    | Async Clipboard API (format support varies)                                                       |

**Document session.** New, Open, Save, Save As, Revert, Close and Restore live in `packages/ui/src/document/session.ts`, a headless module that joins the editor (`commands`), the codec (`io`) and `platform.fs` ([ADR 0014](adr/0014-web-fs-document-session.md)). It owns the file handle, the resource bytes and the unsaved-changes decision. Its prompts are DOM dialogs in `ui`, so `Platform` has no dialogs member; `window.confirm` doesn't work in the desktop webview.

`runtime.ts` next to it creates the editor, the session, the dialog controller, the left panel's store and the canvas's view store (pan, zoom and canvas size; [canvas-navigation.md](ui/canvas-navigation.md)) once per app, and runs the file commands (`file.new`, `file.open`, …) for shortcuts and, later, menus: it shows failures and reports finished downloads ([ADR 0015](adr/0015-document-ui-wiring.md)). `App` connects it to the window: the document name and edited marker, the tab title, the shortcuts and `beforeunload`. All of these read the session's `edited`, never the editor's `dirty`. `readCommandState` (ADR 0017 §2) reads all of them; `hasContent`, for Zoom to Fit, is its first field that reads the document, so it stops at the first visible top-level object to stay cheap on every drag move. On desktop, closing the window runs `file.close`, and `file.close` closes the window once the document is safe; Rust copies the tab title to the window ([ADR 0016](adr/0016-window-close.md)).

Everything is local; neither implementation talks to a server. Security reviews every change to this package (#63).

Test builds of the web app may inject a **test platform** that replaces `fs` (in-memory files, scripted open/save results) and `clipboard`, because Playwright cannot drive native or browser file pickers. Real dialogs and disk I/O are covered by the tauri-driver smoke suite.

## Test hook: `window.__bpTest`

Test builds expose a small object so Playwright tests can assert on rendered output without sleeps (#62). The renderer slice ships these members (`packages/ui/src/canvas/test-hooks.ts`):

```ts
interface BpTestHooks {
  // The open document, through the real editor and session (ADR 0015, packages/ui/src/document/test-hooks.ts):
  document: {
    dispatch(type: string, args: unknown): void; // throws if refused
    json(): string;
    state(): { name: string; edited: boolean; canRevert: boolean; busy: string | null; hasHandle: boolean };
    recent(): string[]; // File > Open Recent's names, newest first (ADR 0022)
    run(id: FileCommandId): Promise<void>; // 'file.save', …; waits for prompts
  };
  loadDocument(json: string): void; // deserialize (validate + migrate), then draw the first page; bypasses the editor
  setViewport(viewport: { zoom: number; panX: number; panY: number }): void;
  whenIdle(): Promise<void>; // resolves once no frame is pending, so screenshot tests need no sleeps
  backendKind(): string; // 'webgl' | 'software', or '' while CanvasKit is loading
  loseContext(): Promise<void>; // loses and restores the WebGL context, resolves once recovered
  // Diagnostics for failures that only show in screenshots:
  backendNote(): string; // why software is in use, or ''
  readPixel(x: number, y: number): number[] | null; // the surface's own RGBA at a device pixel
  renderAndRead(x: number, y: number): number[] | null; // draws now, reads before the browser presents
}
```

A spec uses either `document` or `loadDocument`: the next change in the editor draws the editor's document again. The selection, tool, last-command and `docToScreen` members described in earlier drafts arrive with the slices that own that state (#6, #7); they are not shipped yet. `loadDocument` goes through `deserialize` and `document.dispatch` through the command bus, so tests cannot bypass validation.

**It exists only in `--mode e2e` builds** (`import.meta.env.MODE === 'e2e'`, loaded by a dynamic import that production builds drop; Playwright builds the web app with `vite build --mode e2e`).

Playwright specs get the hook's types, `open`, pixel probes, document-to-screen mapping, `drag` and fixture documents from `e2e/support/` (see CONTRIBUTING.md). `viewport()` is a read-only hook so the mapping uses the live pan and zoom.

**Release bundles must not contain the hook**; the release build (#4, #57) should fail if the string `__bpTest` appears in its output.

## Related issues

- #1 stack decision (this document and ADR 0001)
- #3 monorepo scaffold that creates these packages
- #5 document model / scene graph schema
- #6 command system, undo/redo, selection model
- #7 CanvasKit renderer: viewport, render loop, hit testing
- #8 native `.bp` file format and local Open/Save/Save As
- #55 performance budgets
- #58 web build (E2E target)
- #62 testing strategy and `window.__bpTest`
