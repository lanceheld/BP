import { CanvasView, type CanvasViewProps } from './canvas/CanvasView';

/** Root of the BP interface. For now it is only a full-viewport canvas. */
export function App(props: CanvasViewProps) {
  return <CanvasView {...props} />;
}
