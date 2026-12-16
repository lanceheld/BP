/** The app's window (ADR 0016 §2). Adapters: `@bp/platform/tauri` and `@bp/platform/web`. */
export interface PlatformWindow {
  /**
   * The user asked to close the window; it stays open until `close()`. Resolve once the request is answered: a dialog
   * is showing, or nothing is running any more. While unresolved, the platform offers to close without saving.
   * One listener at a time, and a new one replaces it. Returns a function that removes it. Web: never called.
   */
  onCloseRequested(listener: () => Promise<void>): () => void;
  /** Closes the window without asking. Web: does nothing. */
  close(): Promise<void>;
}
