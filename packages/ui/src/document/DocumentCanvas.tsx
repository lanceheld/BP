import { useSyncExternalStore } from 'react';
import { CanvasView, type CanvasViewProps } from '../canvas/CanvasView';
import type { DocumentRuntime } from './runtime';

export interface DocumentCanvasProps extends Omit<CanvasViewProps, 'doc' | 'pageId' | 'selection'> {
  readonly runtime: DocumentRuntime;
}

/**
 * The canvas, drawing the editor's document and selection. It subscribes by itself, so a drag doesn't re-render the
 * workspace. The editor keeps its selection object while the selection doesn't change, so an edit renders once.
 */
export function DocumentCanvas({ runtime, ...canvas }: DocumentCanvasProps) {
  const { editor } = runtime;
  const getDocument = () => editor.getState().document;
  const doc = useSyncExternalStore(editor.subscribe, getDocument, getDocument);
  const getSelection = () => editor.getState().selection;
  const selection = useSyncExternalStore(editor.subscribe, getSelection, getSelection);
  return <CanvasView {...canvas} doc={doc} selection={selection.ids} />;
}
