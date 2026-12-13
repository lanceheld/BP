import { CanvasView, type CanvasViewProps } from './canvas/CanvasView';
import { Workspace } from './shell/Workspace';

/** Root of the BP interface: the workspace shell with the canvas in its canvas area. */
export function App(props: CanvasViewProps) {
  return (
    <Workspace>
      <CanvasView {...props} />
    </Workspace>
  );
}
