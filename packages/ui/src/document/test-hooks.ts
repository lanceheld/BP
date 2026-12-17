import { serialize } from '@bp/model';
import type { FileCommandId } from './file-shortcuts';
import type { DocumentRuntime } from './runtime';

/** `window.__bpTest.document`: the real editor and session (ADR 0015 §6). Only built into the `e2e` mode. */
export interface BpTestDocumentHooks {
  /** Runs a command in the editor; throws if it is refused. */
  dispatch(type: string, args: unknown): void;
  /** The editor's document as canonical JSON. */
  json(): string;
  /** The ids of the selected nodes. */
  selection(): string[];
  /**
   * Selects these ids at the top level (focused group cleared), as `editor.setSelection` does: never an edit or an Undo
   * entry. Ids not on the page are dropped. For a selection no gesture can make yet, such as two objects (#18).
   */
  setSelection(ids: string[]): void;
  state(): { name: string; edited: boolean; canRevert: boolean; busy: string | null; hasHandle: boolean };
  /** Waits for prompts, so don't await it in `page.evaluate` when one will show. */
  run(id: FileCommandId): Promise<void>;
}

let current: { runtime: DocumentRuntime; hooks: BpTestDocumentHooks } | null = null;

/** Makes `runtime` the one the hooks act on. Returns a function that undoes it. */
export function registerDocumentRuntime(runtime: DocumentRuntime): () => void {
  const { editor, session } = runtime;
  current = {
    runtime,
    hooks: {
      dispatch(type, args) {
        const result = editor.dispatchCommand({ type, args });
        if (!result.ok) {
          throw result.error;
        }
      },
      json: () => serialize(editor.getState().document),
      selection: () => [...editor.getState().selection.ids],
      setSelection: (ids) => editor.setSelection({ ids: [...ids], focusedGroupId: null }),
      state() {
        const { name, edited, canRevert, busy, handle } = session.getState();
        return { name, edited, canRevert, busy, hasHandle: handle !== null };
      },
      run: (id) => runtime.run(id),
    },
  };
  return () => {
    if (current?.runtime === runtime) {
      current = null;
    }
  };
}

/** Throws until `App` has registered its runtime. */
export function documentHooks(): BpTestDocumentHooks {
  if (current === null) {
    throw new Error('the document is not ready');
  }
  return current.hooks;
}
