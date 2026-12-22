import { serialize } from '@bp/model';
import { clampZoom, type Viewport } from '@bp/render';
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
  /** Throws while the recovery check runs with no prompt yet, so a spec that waits for it starts after the check. */
  state(): { name: string; edited: boolean; canRevert: boolean; busy: string | null; hasHandle: boolean };
  /** The recovery check and writes (ADR 0021 §6): wait for `writes` instead of sleeping. */
  recovery(): { phase: 'checking' | 'ready'; writes: number; lastError: string | null };
  /** Waits for prompts, so don't await it in `page.evaluate` when one will show. */
  run(id: FileCommandId): Promise<void>;
  /**
   * The view store's pan and zoom and the canvas size it last reported (docs/ui/canvas-navigation.md), which the zoom
   * commands start from; `width` and `height` are 0 before the canvas has a size.
   */
  view(): { zoom: number; panX: number; panY: number; width: number; height: number };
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
        if (runtime.recovery.blocking() && runtime.dialogs.getState() === null) {
          throw new Error('the document is not ready');
        }
        const { name, edited, canRevert, busy, handle } = session.getState();
        return { name, edited, canRevert, busy, hasHandle: handle !== null };
      },
      recovery: () => ({ phase: runtime.recovery.getPhase(), ...runtime.recovery.getStats() }),
      run: (id) => runtime.run(id),
      view() {
        const { viewport, size } = runtime.view.getState();
        return { ...viewport, width: size?.width ?? 0, height: size?.height ?? 0 };
      },
    },
  };
  return () => {
    if (current?.runtime === runtime) {
      current = null;
    }
  };
}

/**
 * The canvas hooks' `setViewport` calls this, so that the zoom commands start from the viewport a spec set. Does nothing
 * before `App` has registered its runtime (a render spec on a bare canvas), or for a viewport the store would change
 * (a zoom outside the range, a pan that isn't finite): the store would then draw its own viewport over the spec's.
 */
export function syncViewport(viewport: Viewport): void {
  const fits =
    clampZoom(viewport.zoom) === viewport.zoom && Number.isFinite(viewport.panX) && Number.isFinite(viewport.panY);
  if (fits) {
    current?.runtime.view.setViewport(viewport);
  }
}

/** Throws until `App` has registered its runtime. */
export function documentHooks(): BpTestDocumentHooks {
  if (current === null) {
    throw new Error('the document is not ready');
  }
  return current.hooks;
}
