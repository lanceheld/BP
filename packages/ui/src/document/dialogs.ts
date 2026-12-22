// The dialog the app is showing, and the promise behind it (ADR 0015 §2). No React, no DOM.
import type { SessionPrompts } from './session';

export type DialogAnswer = 'save' | 'discard' | 'cancel' | 'revert' | 'restore' | 'ok';

/** The recovery prompt's answers. */
export type RecoveryAnswer = 'restore' | 'discard';

export interface ErrorInfo {
  title: string;
  name?: string;
  message: string;
  workState: string;
  /** A third paragraph: an Open Recent entry was removed (docs/ui/open-recent.md section 5.1). */
  note?: string;
}

export type DialogRequest = { readonly id: number } & (
  | { readonly kind: 'unsaved'; readonly name: string; readonly before: 'new' | 'open' | 'close' }
  | { readonly kind: 'revert'; readonly name: string }
  | ({ readonly kind: 'error' } & Readonly<ErrorInfo>)
  /** The restore prompt (docs/ui/recovery-prompt.md). `openedAt` fixes its "{when}" text for as long as it shows. */
  | { readonly kind: 'recover'; readonly name: string | null; readonly savedAt: number; readonly openedAt: number }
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
  /** Every answer but 'discard' restores: Escape never throws the copy away. */
  recover(info: { name: string | null; savedAt: number }): Promise<RecoveryAnswer>;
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
    recover({ name, savedAt }) {
      assertFree();
      return new Promise((done) => {
        resolve = (answer) => done(answer === 'discard' ? 'discard' : 'restore');
        set(Object.freeze({ id: ++lastId, kind: 'recover', name, savedAt, openedAt: Date.now() }));
      });
    },
    showShortcuts() {
      assertFree();
      set(Object.freeze({ id: ++lastId, kind: 'shortcuts' }));
    },
  };
}
