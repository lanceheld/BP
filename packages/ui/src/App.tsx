import type { Platform } from '@bp/platform';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { DocumentCanvas, type DocumentCanvasProps } from './document/DocumentCanvas';
import { DocumentDialogs } from './document/DocumentDialogs';
import { DownloadToast } from './document/DownloadToast';
import { runCommand } from './commands/app-commands';
import { listenForShortcuts, type KeyDispatch } from './commands/shortcut-listener';
import { connectCanvasNavigation } from './canvas/navigation';
import { HomeScreen } from './home/HomeScreen';
import type { CanvasHandle } from './canvas/CanvasView';
import { AppMenu } from './menus/AppMenu';
import { CanvasContextMenu } from './menus/CanvasContextMenu';
import { ZoomMenu } from './menus/ZoomMenu';
import { connectNativeMenu } from './menus/native-menu';
import { createDocumentRuntime } from './document/runtime';
import { windowTitle } from './document/window-title';
import { PlatformContext, usePlatform } from './platform/context';
import { currentOs, showHomeAtLaunch } from './shell/platform';
import { Workspace } from './shell/Workspace';

type CanvasProps = Omit<DocumentCanvasProps, 'runtime' | 'handleRef'>;

export interface AppProps extends CanvasProps {
  /** Tauri or web services, injected by `apps/desktop` or `apps/web`. */
  platform: Platform;
}

/** Root of the BP interface: the workspace shell with the open document in its canvas area. */
export function App({ platform, ...canvas }: AppProps) {
  return (
    <PlatformContext.Provider value={platform}>
      <DocumentApp {...canvas} />
    </PlatformContext.Provider>
  );
}

function DocumentApp(canvas: CanvasProps) {
  // Both for the app's whole life: a later `platform` is ignored, and the runtime's dispose() is final, so StrictMode's
  // effect cleanups must not call it (ADR 0015 §1).
  const firstPlatform = usePlatform();
  const [platform] = useState(firstPlatform);
  const [runtime] = useState(() => createDocumentRuntime(platform, { showHome: showHomeAtLaunch() }));
  const [os] = useState(currentOs);
  const { session } = runtime;
  const state = useSyncExternalStore(session.subscribe, session.getState, session.getState);
  const title = windowTitle(state, os);
  const homeOpen = useSyncExternalStore(runtime.home.subscribe, runtime.home.getState, runtime.home.getState);
  const recoveryPhase = useSyncExternalStore(
    runtime.recovery.subscribe,
    runtime.recovery.getPhase,
    runtime.recovery.getPhase,
  );

  // After the restore prompt the focus goes to the canvas (docs/ui/recovery-prompt.md section 4). The dialog can't move
  // it there itself: it closes while the workspace is still inert.
  const prompted = useRef(false);
  useEffect(
    () =>
      runtime.dialogs.subscribe(() => {
        prompted.current ||= runtime.dialogs.getState()?.kind === 'recover';
      }),
    [runtime],
  );
  useEffect(() => {
    if (recoveryPhase === 'ready' && prompted.current) {
      prompted.current = false;
      if (!runtime.home.getState()) {
        document.querySelector<HTMLElement>('main')?.focus();
      }
    }
  }, [recoveryPhase, runtime]);

  // Leaving Home, by any route, puts the focus on the canvas (docs/ui/home-screen.md sections 2 and 7). After the
  // commit, when the canvas area is no longer inert.
  const wasHome = useRef(homeOpen);
  useEffect(() => {
    if (wasHome.current && !homeOpen) {
      document.querySelector<HTMLElement>('main')?.focus();
    }
    wasHome.current = homeOpen;
  }, [homeOpen]);

  // The page may be going away: get the copy up to date while it still can (ADR 0021 §6).
  useEffect(() => {
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') {
        runtime.recovery.flush();
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', runtime.recovery.flush);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', runtime.recovery.flush);
    };
  }, [runtime]);

  useEffect(() => {
    document.title = title;
  }, [title]);

  // On macOS the platform's menu bar is the menu (ADR 0018). If it can't be shown, so that the app stays usable, the
  // hamburger menu takes over.
  const desktop = platform.kind === 'tauri';
  const { menuBar } = platform;
  const [barFailed, setBarFailed] = useState(false);
  const nativeBar = os === 'mac' && menuBar !== null && !barFailed;
  const showMenu = !nativeBar;

  useEffect(() => {
    if (!nativeBar) {
      return undefined;
    }
    return connectNativeMenu(runtime, menuBar, (error) => {
      console.error('Blank Page: the menu bar could not be shown.', error instanceof Error ? error.message : error);
      setBarFailed(true);
    });
  }, [nativeBar, menuBar, runtime]);
  // One ref per menu: a shared boolean would depend on the order of the two menus' callbacks (ADR 0019 §7).
  const appMenuOpen = useRef(false);
  const contextMenuOpen = useRef(false);
  const onMenuOpenChange = useCallback((open: boolean) => {
    appMenuOpen.current = open;
  }, []);
  const onContextMenuOpenChange = useCallback((open: boolean) => {
    contextMenuOpen.current = open;
  }, []);
  const zoomMenuOpen = useRef(false);
  const onZoomMenuOpenChange = useCallback((open: boolean) => {
    zoomMenuOpen.current = open;
  }, []);
  const isMenuOpen = useCallback(() => appMenuOpen.current || contextMenuOpen.current || zoomMenuOpen.current, []);
  const canvasHandle = useRef<CanvasHandle>(null);

  // Set in the `e2e` mode once the keymap hooks load (ADR 0020 §7).
  const recordKey = useRef<((dispatch: KeyDispatch) => void) | null>(null);

  useEffect(
    () =>
      listenForShortcuts(window, {
        os,
        run: (id) => runCommand(id, runtime),
        menuOpen: isMenuOpen,
        dialogOpen: () => runtime.dialogs.getState() !== null || runtime.recovery.blocking(),
        onDispatch: import.meta.env.MODE === 'e2e' ? (dispatch) => recordKey.current?.(dispatch) : undefined,
      }),
    [runtime, os, isMenuOpen],
  );

  // Pan and zoom with the pointer and Space (docs/ui/canvas-navigation.md section 5).
  useEffect(
    () =>
      connectCanvasNavigation(window, {
        view: runtime.view,
        blocked: () =>
          isMenuOpen() || runtime.home.getState() || runtime.dialogs.getState() !== null || runtime.recovery.blocking(),
      }),
    [runtime, isMenuOpen],
  );

  useEffect(() => platform.window.onCloseRequested(() => runtime.closeRequested()), [platform, runtime]);

  // Offers a recovery copy, then keeps this window's own up to date (ADR 0021 §6).
  useEffect(() => {
    void runtime.recovery.start();
  }, [runtime]);

  // The recent files list, read off the first paint; the menu shows No Recent Files until it arrives (ADR 0022 §5).
  useEffect(() => {
    runtime.recent.start();
  }, [runtime]);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      const { edited, busy } = session.getState();
      // Busy too: an interrupted Save As may leave an empty file.
      if (edited || busy !== null) {
        event.preventDefault();
        event.returnValue = true; // older browsers
        runtime.recovery.flush();
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [session, runtime]);

  useEffect(() => {
    if (import.meta.env.MODE !== 'e2e') {
      return undefined;
    }
    let unregister: (() => void) | undefined;
    let cancelled = false;
    void Promise.all([import('./document/test-hooks'), import('./commands/keymap-test-hooks')]).then(
      ([documentHooks, keymapHooks]) => {
        if (cancelled) {
          return;
        }
        const stopDocument = documentHooks.registerDocumentRuntime(runtime);
        const keymap = keymapHooks.registerKeymap(os);
        recordKey.current = keymap.record;
        unregister = () => {
          stopDocument();
          keymap.unregister();
          recordKey.current = null;
        };
      },
    );
    return () => {
      cancelled = true;
      unregister?.();
    };
  }, [runtime, os]);

  return (
    <>
      <Workspace
        documentName={state.name}
        edited={state.edited}
        inert={recoveryPhase === 'checking'}
        leftPanel={runtime.leftPanel}
        view={runtime.view}
        zoomMenu={<ZoomMenu runtime={runtime} os={os} desktop={desktop} onOpenChange={onZoomMenuOpenChange} />}
        menu={showMenu && <AppMenu runtime={runtime} os={os} desktop={desktop} onOpenChange={onMenuOpenChange} />}
        home={
          homeOpen && <HomeScreen runtime={runtime} os={os} ready={recoveryPhase === 'ready'} isMenuOpen={isMenuOpen} />
        }
      >
        <DocumentCanvas {...canvas} runtime={runtime} handleRef={canvasHandle} />
        <CanvasContextMenu
          runtime={runtime}
          os={os}
          desktop={desktop}
          canvas={canvasHandle}
          isMenuOpen={isMenuOpen}
          onOpenChange={onContextMenuOpenChange}
        />
      </Workspace>
      <DownloadToast runtime={runtime} />
      <DocumentDialogs runtime={runtime} />
    </>
  );
}
