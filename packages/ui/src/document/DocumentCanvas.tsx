import { useSyncExternalStore } from 'react';
import { CanvasView, type CanvasViewProps } from '../canvas/CanvasView';
import type { DocumentRuntime } from './runtime';

export interface DocumentCanvasProps extends Omit<CanvasViewProps, 'doc' | 'pageId'> {
  readonly runtime: DocumentRuntime;
}

/** The canvas, drawing the editor's document. It subscribes by itself, so a drag doesn't re-render the workspace. */
export function DocumentCanvas({ runtime, ...canvas }: DocumentCanvasProps) {
  const { editor } = runtime;
  const getDocument = () => editor.getState().document;
  const doc = useSyncExternalStore(editor.subscribe, getDocument, getDocument);
  return <CanvasView {...canvas} doc={doc} />;
}
