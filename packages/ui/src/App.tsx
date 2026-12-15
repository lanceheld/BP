import type { Platform } from '@bp/platform';
import { CanvasView, type CanvasViewProps } from './canvas/CanvasView';
import { PlatformContext } from './platform/context';
import { Workspace } from './shell/Workspace';

export interface AppProps extends CanvasViewProps {
  /** Tauri or web services, injected by `apps/desktop` or `apps/web`. */
  platform: Platform;
}

/** Root of the BP interface: the workspace shell with the canvas in its canvas area. */
export function App({ platform, ...canvas }: AppProps) {
  return (
    <PlatformContext.Provider value={platform}>
      <Workspace>
        <CanvasView {...canvas} />
      </Workspace>
    </PlatformContext.Provider>
  );
}
