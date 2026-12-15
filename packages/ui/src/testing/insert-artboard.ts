import type { Editor } from '@bp/commands';
import { createNode } from '@bp/model';

/** An edit for tests: adds an empty artboard to the first page. */
export function insertArtboard({ dispatch, getState }: Editor, id = 'a', name = 'Home'): void {
  const parentId = getState().document.pages[0]?.id as string;
  const result = dispatch('node.insert', { parentId, node: { ...createNode('artboard'), id, name } });
  if (!result.ok) {
    throw result.error;
  }
}
