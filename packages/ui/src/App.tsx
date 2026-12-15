import type { Platform } from '@bp/platform';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { DocumentCanvas, type DocumentCanvasProps } from './document/DocumentCanvas';
import { DocumentDialogs } from './document/DocumentDialogs';
import { DownloadToast } from './document/DownloadToast';
import { listenForFileShortcuts } from './document/file-shortcuts';
import { createDocumentRuntime } from './document/runtime';
import { windowTitle } from './document/window-title';
import { PlatformContext, usePlatform } from './platform/context';
import { currentOs } from './shell/platform';
import { Workspace } from './shell/Workspace';

type CanvasProps = Omit<DocumentCanvasProps, 'runtime'>;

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
  const [runtime] = useState(() => createDocumentRuntime(platform));
  const [os] = useState(currentOs);
  const { session } = runtime;
  const state = useSyncExternalStore(session.subscribe, session.getState, session.getState);
  const title = windowTitle(state, os);

  useEffect(() => {
    document.title = title;
  }, [title]);

  useEffect(() => listenForFileShortcuts(window, os, (id) => void runtime.run(id)), [runtime, os]);

  useEffect(() => platform.window.onCloseRequested(() => runtime.closeRequested()), [platform, runtime]);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      const { edited, busy } = session.getState();
      // Busy too: an interrupted Save As may leave an empty file.
      if (edited || busy !== null) {
        event.preventDefault();
        event.returnValue = true; // older browsers
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [session]);

  useEffect(() => {
    if (import.meta.env.MODE !== 'e2e') {
      return undefined;
    }
    let unregister: (() => void) | undefined;
    let cancelled = false;
    void import('./document/test-hooks').then((hooks) => {
      if (!cancelled) {
        unregister = hooks.registerDocumentRuntime(runtime);
      }
    });
    return () => {
      cancelled = true;
      unregister?.();
    };
  }, [runtime]);

  return (
    <>
      <Workspace documentName={state.name} edited={state.edited}>
        <DocumentCanvas {...canvas} runtime={runtime} />
      </Workspace>
      <DownloadToast runtime={runtime} />
      <DocumentDialogs runtime={runtime} />
    </>
  );
}
