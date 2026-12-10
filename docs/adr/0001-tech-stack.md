# ADR 0001: Cross-platform tech stack

- **Status:** Accepted (pending merge)
- **Date:** 2026-12-10
- **Issue:** #1
- **Deciders:** System Architect persona; final approval by Lance on merge

## Context

BP is a feature-parity reimplementation of Adobe XD that saves to local disk only. It has to:

- run on macOS, Windows and Linux from one codebase, with native menus, file dialogs, font listing and file system access;
- render a vector design canvas consistently on every platform: fills, strokes, linear/radial/angular gradients, blend modes, background and object blur, drop shadows, boolean path operations and rich text;
- build a dense, XD-like UI chrome (toolbars, panels, inspector, dialogs) quickly and test it automatically;
- support patch-level undo/redo, autosave and dirty tracking for large documents;
- be testable end to end on all three desktop operating systems in CI (#62). Playwright cannot drive every native webview (macOS WKWebView has no WebDriver), so a browser build of the same UI is needed as the E2E target.

## Decision

| Concern         | Choice                                                                                                                                                                                                                                                                                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Desktop shell   | **Tauri 2** (Rust). Native menus, dialogs, fs, font enumeration; small installers.                                                                                                                                                                                                                           |
| UI chrome       | **React + TypeScript**, bundled with **Vite**. Panels, inspector, toolbars and dialogs are DOM components styled to match XD, with original assets (#2).                                                                                                                                                     |
| Canvas renderer | **Skia via CanvasKit** (WASM + WebGL2). Visually consistent output in every webview and in Node. Provides blend modes, gradients, blurs, shadows, PathOps (booleans) and the Paragraph API (text).                                                                                                           |
| State           | A plain, **JSON-serializable scene graph** held in a **Zustand** store. All mutations go through **Immer** producers; the resulting patches/inverse patches drive undo/redo, autosave and dirty tracking.                                                                                                    |
| Web build       | **The build is required** as the E2E target; only deployment is optional. The same frontend builds as a PWA (`apps/web`). Saving uses the File System Access API, so it remains local-disk only with no cloud storage. If deployed, static hosting (e.g. AWS Amplify Hosting or Cloudflare Pages) is enough. |
| Tests (#62)     | **Vitest** for unit tests; **golden-image render tests** with headless CanvasKit in Node; **Playwright** E2E against the web build (Chromium, WebKit, Firefox); **tauri-driver** native smoke tests (Windows, Linux) for menus, dialogs and disk I/O.                                                        |

Platform-specific code (Tauri vs browser) lives only in `packages/platform`. All other UI and engine code is shell-agnostic. Package layout, data flow and the render loop are described in [`docs/ARCHITECTURE.md`](../ARCHITECTURE.md).

## Consequences

**Positive**

- One TypeScript codebase for desktop and web; the E2E suite exercises the same UI code that ships in the desktop app.
- Visually consistent canvas across platforms, because rendering does not depend on each webview's 2D canvas or SVG engine. Golden images are generated only on pinned Linux CI with a CPU CanvasKit surface (#62), so GPU and driver differences do not enter the baselines.
- Small native installers and low idle memory compared with bundling Chromium.
- Patch-based state gives cheap undo/redo, incremental autosave and an exact dirty flag from a single mechanism.

**Negative / costs**

- Tauri uses the OS webview (WKWebView, WebView2, WebKitGTK). DOM/CSS behavior and WebGL performance vary between them; chrome must be tested on all three engines (Playwright's Chromium/WebKit/Firefox approximates this, tauri-driver covers Windows/Linux natively).
- Native-only behavior (menus, dialogs, file association) is outside the Playwright suite and relies on the smaller tauri-driver smoke suite; macOS native behavior has no automated driver and needs manual checks.
- CanvasKit is a large WASM download and must be initialized before the canvas can draw.
- Text layout is done by Skia's Paragraph API, not the browser, so fonts must be loaded into CanvasKit explicitly.
- The team needs some Rust for the Tauri side (kept thin: commands for fs, fonts and dialogs).

## Risks and mitigations

| Risk                                                                                                                                                         | Mitigation                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WebKitGTK WebGL2 performance or stability on Linux is poor                                                                                                   | Perf budgets and benchmarks in #55 run on Linux early. If unacceptable, switch the Linux (or all) desktop shell to Electron; the UI does not depend on Tauri outside `packages/platform`.                             |
| CanvasKit WASM size and startup time                                                                                                                         | Load it once, in parallel with the UI bundle; show the chrome immediately and the canvas when ready; cache it (service worker in the web build, bundled asset in Tauri). Startup time is part of the #55 budgets.     |
| Font access differs: Tauri can enumerate and read system fonts via Rust; browsers cannot without the Local Font Access API (Chromium-only, permission-gated) | `platform.fonts` interface with two implementations. The web build falls back to bundled fonts plus user-provided font files. Test runs always use bundled fonts for determinism (#62).                               |
| File System Access API is not available in Firefox or Safari                                                                                                 | Web build falls back to download (save) and file-input upload (open). Autosave in the web build uses the origin private file system (OPFS), falling back to IndexedDB; both are local. The desktop app is unaffected. |
| WebGL context loss (GPU reset, sleep, too many contexts)                                                                                                     | Renderer listens for context loss and recreates the CanvasKit surface and cached resources from the scene graph, which is the source of truth.                                                                        |
| Immer patch overhead on very large documents                                                                                                                 | Keep the scene graph normalized (flat node map keyed by id) so patches stay small; benchmark in #55.                                                                                                                  |

## Alternatives considered

- **Electron.** Ships its own Chromium, so rendering and DOM behavior are the most consistent across platforms, and Playwright can drive it directly. Rejected as the default because installers and memory use are roughly an order of magnitude larger. **It is the documented fallback** if WebKitGTK WebGL performance on Linux is not good enough. Switching is contained because the UI, renderer and model are shell-agnostic and all shell APIs go through `packages/platform`.
- **Flutter.** Strong cross-platform native toolkit, also Skia-based. Rejected: weaker ecosystem for the text, SVG and font handling a design tool needs, and no reuse of the UI for a browser build that Playwright can test.
- **Qt (C++/QML).** Mature native toolkit with good desktop integration. Rejected for the same reasons as Flutter (weaker text/SVG tooling for this use case, no web build to serve as the E2E target), plus licensing and build complexity.
- **Browser 2D canvas or SVG/DOM rendering instead of CanvasKit.** Rejected: output differs between webviews, missing features (angular gradients, background blur, path booleans) would need custom code, and it cannot run headless in Node for golden images.
