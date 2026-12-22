// The dialog the app is showing, and the promise behind it (ADR 0015 §2). No React, no DOM.
import type { SessionPrompts } from './session';

export type DialogAnswer = 'save' | 'discard' | 'cancel' | 'revert' | 'ok';

export interface ErrorInfo {
  title: string;
  name?: string;
  message: string;
  workState: string;
}

export type DialogRequest = { readonly id: number } & (
  | { readonly kind: 'unsaved'; readonly name: string; readonly before: 'new' | 'open' | 'close' }
  | { readonly kind: 'revert'; readonly name: string }
  | ({ readonly kind: 'error' } & Readonly<ErrorInfo>)
  /** The Keyboard Shortcuts window: nothing to decide, so any answer only closes it. */
  | { readonly kind: 'shortcuts' }
);

export interface DialogController extends SessionPrompts {
  /** Frozen; the same object until the dialog changes (for `useSyncExternalStore`). */
  getState(): DialogRequest | null;
  subscribe(listener: () => void): () => void;
  /**
   * Closes the dialog and resolves its promise at once, so call it in the click handler: the browser allows a file
   * picker only shortly after the click. An id that isn't showing any more is ignored.
   */
  answer(id: number, answer: DialogAnswer): void;
  showError(error: ErrorInfo): void;
  /** Opens the Keyboard Shortcuts window (docs/ui/keyboard-shortcuts-window.md). */
  showShortcuts(): void;
}

export function createDialogController(): DialogController {
  let current: DialogRequest | null = null;
  let resolve: ((answer: DialogAnswer) => void) | null = null;
  let lastId = 0;
  const listeners = new Set<() => void>();

  function set(next: DialogRequest | null): void {
    current = next;
    for (const listener of [...listeners]) {
      listener();
    }
  }

  /** The session runs one operation at a time, so a second request is a bug. */
  function assertFree(): void {
    if (current !== null) {
      throw new Error(`a dialog is already open (${current.kind})`);
    }
  }

  return {
    getState: () => current,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    answer(id, answer) {
      if (current?.id !== id) {
        return;
      }
      const settle = resolve;
      resolve = null;
      set(null);
      settle?.(answer);
    },
    unsavedChanges({ name, before }) {
      assertFree();
      return new Promise((done) => {
        resolve = (answer) => done(answer === 'save' || answer === 'discard' ? answer : 'cancel');
        set(Object.freeze({ id: ++lastId, kind: 'unsaved', name, before }));
      });
    },
    confirmRevert({ name }) {
      assertFree();
      return new Promise((done) => {
        resolve = (answer) => done(answer === 'revert');
        set(Object.freeze({ id: ++lastId, kind: 'revert', name }));
      });
    },
    showError(error) {
      assertFree();
      set(Object.freeze({ ...error, id: ++lastId, kind: 'error' }));
    },
    showShortcuts() {
      assertFree();
      set(Object.freeze({ id: ++lastId, kind: 'shortcuts' }));
    },
  };
}
