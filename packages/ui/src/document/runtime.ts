// What the app runs on (ADR 0015 §1, §3, §4): the editor, the document session, its dialogs and the file commands, the
// recovery copies (ADR 0021), and the left panel's state, which commands toggle (shell-layout.md section 11.8). No React,
// and nothing global is touched apart from reading the left panel's stored preference once: `App` adds the window
// listeners, and starts the recovery check.
import { CommandRegistry, coreCommands, createEditor, type Editor } from '@bp/commands';
import { BpFormatError, readBp, writeBp } from '@bp/io';
import { createDocument } from '@bp/model';
import { PlatformFsError, type ClaimedRecovery, type Platform, type PlatformFs } from '@bp/platform';
import { createViewStore, type ViewStore } from '../canvas/viewStore';
import { createLeftPanelStore, type LeftPanelStore } from '../shell/leftPanelStore';
import { createDialogController, type DialogController } from './dialogs';
import { fileErrorMessage, workStateLine } from './file-errors';
import type { FileCommandId } from './file-shortcuts';
import { createRecoveryScheduler } from './recovery';
import { createDocumentSession, type DocumentSession, type SessionResult } from './session';
import { ERROR_TITLES, INTERNAL_ERROR, RECOVERY } from './strings';

/** The last finished download. Its first one has id 1. */
export interface DownloadStatus {
  readonly id: number;
  /** The file's name, as it is. */
  readonly downloaded: string;
}

/** A message from a command, for the same toast (docs/ui/app-menu.md section 10). The first one has id 1. */
export interface MessageStatus {
  readonly id: number;
  readonly message: string;
}

/** What the toast shows: one slot, and the newer of the two kinds replaces the older. */
export type StatusNotice = DownloadStatus | MessageStatus;

/** `checking`: the recovery check or its prompt isn't done, and the document takes no edits. */
export type RecoveryPhase = 'checking' | 'ready';

export interface DocumentRecovery {
  getPhase(): RecoveryPhase;
  subscribe(listener: () => void): () => void;
  /** True from `start()` until the check has finished and its prompt is answered. */
  blocking(): boolean;
  /** Offers a copy left behind, then starts writing this window's own. Idempotent; never rejects. */
  start(): Promise<void>;
  /** The page may be going away: writes what isn't in the copy yet, without waiting. */
  flush(): void;
  /** Finished writes and the last failure's code, for tests. */
  getStats(): { writes: number; lastError: string | null };
}

export interface DocumentRuntime {
  readonly editor: Editor;
  readonly session: DocumentSession;
  readonly dialogs: DialogController;
  /** Which left panel is open and its width: a per-installation UI preference, not part of the document. */
  readonly leftPanel: LeftPanelStore;
  /** The canvas's pan and zoom and its size: per window, not saved (docs/ui/canvas-navigation.md). */
  readonly view: ViewStore;
  /** For the "Downloaded a copy" message and the messages of `showMessage`. */
  readonly status: {
    getState(): StatusNotice | null;
    subscribe(listener: () => void): () => void;
  };
  /** Shows a short status message on the toast, in place of the one showing. */
  showMessage(message: string): void;
  readonly recovery: DocumentRecovery;
  /** Runs a file command and shows its failure. Never rejects; does nothing while a dialog is open or recovery blocks. */
  run(id: FileCommandId): Promise<void>;
  /**
   * The user asked to close the window, which is the same as `run('file.close')`. Resolves when a dialog is showing or
   * nothing is running any more, so at the latest when the operation in progress ends. Never rejects (ADR 0016 §3).
   */
  closeRequested(): Promise<void>;
}

const MAX_LOGGED_STACK = 2000;
/** How long the start-up check waits for the store: an IndexedDB open or a lock request may never settle. */
export const RECOVERY_CHECK_TIMEOUT_MS = 3000;

/** The file commands that put another document in the window. Save, Save As and Revert keep the view. */
const RESETS_VIEW: ReadonlySet<FileCommandId> = new Set<FileCommandId>(['file.new', 'file.open', 'file.close']);

const COMMANDS: Readonly<Record<FileCommandId, (session: DocumentSession) => Promise<SessionResult>>> = {
  'file.new': (session) => session.newDocument(),
  'file.open': (session) => session.open(),
  'file.save': (session) => session.save(),
  'file.saveAs': (session) => session.saveAs(),
  'file.revert': (session) => session.revert(),
  'file.close': (session) => session.close(),
};

export interface DocumentRuntimeOptions {
  /** Default: one that reads and writes `localStorage` (shell-layout.md section 11.5). */
  readonly leftPanel?: LeftPanelStore;
  /** Default: a new one at 100% with no pan. */
  readonly view?: ViewStore;
}

export function createDocumentRuntime(
  platform: Platform,
  { leftPanel = createLeftPanelStore(), view = createViewStore() }: DocumentRuntimeOptions = {},
): DocumentRuntime {
  const registry = new CommandRegistry();
  registry.register(...coreCommands);
  const editor = createEditor({
    document: createDocument(),
    registry,
    validate: import.meta.env.DEV || import.meta.env.MODE === 'e2e' ? 'commit' : 'off',
  });
  const dialogs = createDialogController();

  // Each kind counts its own ids: the first download has a longer toast, whatever was shown before it.
  let downloads = 0;
  let messages = 0;
  let notice: StatusNotice | null = null;
  const statusListeners = new Set<() => void>();
  const notify = (next: StatusNotice): void => {
    notice = Object.freeze(next);
    for (const listener of [...statusListeners]) {
      listener();
    }
  };
  const onDownloaded = (name: string): void => notify({ id: ++downloads, downloaded: name });

  /** The platform's files, reporting every finished download, also of a save made from a prompt. */
  const fs: PlatformFs = {
    openFile: (options) => platform.fs.openFile(options),
    readFile: (handle) => platform.fs.readFile(handle),
    savesByDownload: (handle) => platform.fs.savesByDownload(handle),
    saveFile(handle, data, options) {
      const byDownload = platform.fs.savesByDownload(handle);
      const saving = platform.fs.saveFile(handle, data, options); // synchronously: it needs the user activation
      if (!byDownload) {
        return saving;
      }
      return saving.then((saved) => {
        if (saved !== null) {
          onDownloaded(saved.name);
        }
        return saved;
      });
    },
  };
  const codec = { read: readBp, write: writeBp };
  const session = createDocumentSession({ editor, fs, prompts: dialogs, codec });

  const showMessage = (message: string): void => notify({ id: ++messages, message });
  const scheduler = createRecoveryScheduler({
    editor,
    session,
    recovery: platform.recovery,
    codec,
    onFailure: () => showMessage(RECOVERY.writeFailed),
  });

  let phase: RecoveryPhase = 'checking';
  let check: Promise<void> | null = null;
  const phaseListeners = new Set<() => void>();
  const blocking = (): boolean => check !== null && phase === 'checking';

  /** Code and detail only: never the error, whose `cause` consoles print (#81). */
  const logRecovery = (message: string, error: unknown): void => {
    const known = error instanceof PlatformFsError || error instanceof BpFormatError;
    console.warn(message, {
      code: known ? error.code : 'unexpected',
      detail: known ? error.detail : error instanceof Error ? error.name : undefined,
    });
  };

  /** Asks about a claimed copy and does what the answer says (ADR 0021 §6). Decodes first. */
  async function offer(claimed: ClaimedRecovery): Promise<void> {
    const { bytes, name, savedAt } = claimed.copy;
    let file: Awaited<ReturnType<typeof codec.read>>;
    try {
      file = await codec.read(bytes);
    } catch (error) {
      logRecovery('Blank Page: the recovery copy could not be read.', error);
      if (error instanceof BpFormatError && error.code !== 'newer_version') {
        await claimed.remove();
        showMessage(RECOVERY.unreadable);
      } else {
        claimed.release(); // a newer version's copy, or a bug: not damaged, so kept
      }
      return;
    }
    if ((await dialogs.recover({ name, savedAt })) === 'discard') {
      await claimed.remove();
      return;
    }
    claimed.adopt();
    if ((await session.restore(file, name)).status === 'done') {
      view.reset();
    }
  }

  /** `claim()`, given up on after a while. A copy that turns up later is released, for the next launch. */
  async function claimInTime(): Promise<ClaimedRecovery | null> {
    const claim = platform.recovery.claim();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(resolve, RECOVERY_CHECK_TIMEOUT_MS, 'timeout');
    });
    try {
      const first = await Promise.race([claim, timeout]);
      if (first !== 'timeout') {
        return first;
      }
    } finally {
      clearTimeout(timer);
    }
    console.warn('Blank Page: the recovery check failed.', { code: 'timeout' });
    claim.then(
      (late) => late?.release(),
      (error: unknown) => logRecovery('Blank Page: the recovery check failed.', error),
    );
    return null;
  }

  async function checkForCopy(): Promise<void> {
    try {
      const claimed = await claimInTime();
      if (claimed !== null) {
        await offer(claimed);
      }
    } catch (error) {
      logRecovery('Blank Page: the recovery check failed.', error);
    }
    scheduler.start(); // only now: before the answer it could replace or delete the copy on offer
    phase = 'ready';
    for (const listener of [...phaseListeners]) {
      listener();
    }
  }

  const recovery: DocumentRecovery = {
    getPhase: () => phase,
    subscribe(listener) {
      phaseListeners.add(listener);
      return () => {
        phaseListeners.delete(listener);
      };
    },
    blocking,
    start() {
      if (check === null) {
        // `check` is set before anything can ask `blocking()`.
        check = Promise.resolve().then(checkForCopy);
      }
      return check;
    },
    flush: scheduler.flush,
    getStats: scheduler.getState,
  };

  async function run(id: FileCommandId): Promise<void> {
    if (dialogs.getState() !== null || blocking()) {
      return;
    }
    try {
      const result = await COMMANDS[id](session); // no `await` before it: a picker needs the user activation
      if (result.status === 'failed') {
        const { during, error } = result;
        // Never the error itself: consoles print its `cause` (#81).
        console.error(`Blank Page: ${during} failed.`, { code: error.code, detail: error.detail });
        // Read now: a prompt can save twice, and the first save gives an untitled document its file.
        const { handle } = session.getState();
        dialogs.showError({
          title: ERROR_TITLES[during],
          message: fileErrorMessage(during, error.code),
          workState: workStateLine({
            during,
            command: id,
            hasHandle: handle !== null,
            byDownload: platform.fs.savesByDownload(id === 'file.saveAs' ? null : handle),
            platform: platform.kind,
          }),
        });
      } else if (result.status === 'done') {
        if (RESETS_VIEW.has(id)) {
          view.reset(); // another document: back to 100% (docs/ui/canvas-navigation.md section 1)
        }
        if (id === 'file.close') {
          await platform.window.close(); // on the web, the blank document stays
        }
      }
    } catch (error) {
      const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
      console.error(`Blank Page: ${id} failed unexpectedly.`, text.slice(0, MAX_LOGGED_STACK));
      if (dialogs.getState() === null) {
        dialogs.showError(INTERNAL_ERROR);
      }
    }
  }

  function closeRequested(): Promise<void> {
    // The shortcuts window holds no decision: dismiss it, so that the close button doesn't look dead.
    const open = dialogs.getState();
    // The restore prompt, or the check before it: nothing here can be lost, and the copy is offered again. Closing at
    // once keeps the close button from looking dead.
    if (open?.kind === 'recover' || (open === null && blocking())) {
      return platform.window.close().catch((error: unknown) => {
        console.error('Blank Page: the window could not be closed.', error instanceof Error ? error.message : error);
      });
    }
    if (open?.kind === 'shortcuts') {
      dialogs.answer(open.id, 'ok');
    }
    void run('file.close'); // refused while something runs, ignored while a dialog is open
    return new Promise((resolve) => {
      const stops: (() => void)[] = [];
      const check = (): void => {
        if (dialogs.getState() !== null || session.getState().busy === null) {
          for (const stop of stops) {
            stop();
          }
          resolve();
        }
      };
      stops.push(dialogs.subscribe(check), session.subscribe(check));
      check();
    });
  }

  return {
    editor,
    session,
    dialogs,
    leftPanel,
    view,
    status: {
      getState: () => notice,
      subscribe(listener) {
        statusListeners.add(listener);
        return () => {
          statusListeners.delete(listener);
        };
      },
    },
    showMessage,
    recovery,
    run,
    closeRequested,
  };
}
