// What the app runs on (ADR 0015 §1, §3, §4): the editor, the document session, its dialogs and the file commands, and
// the left panel's state, which commands toggle (shell-layout.md section 11.8). No React, and nothing global is touched
// apart from reading the left panel's stored preference once: `App` adds the window listeners.
import { CommandRegistry, coreCommands, createEditor, type Editor } from '@bp/commands';
import { createDocument } from '@bp/model';
import type { Platform, PlatformFs } from '@bp/platform';
import { createViewStore, type ViewStore } from '../canvas/viewStore';
import { createLeftPanelStore, type LeftPanelStore } from '../shell/leftPanelStore';
import { createDialogController, type DialogController } from './dialogs';
import { fileErrorMessage, workStateLine } from './file-errors';
import type { FileCommandId } from './file-shortcuts';
import { createDocumentSession, type DocumentSession, type SessionResult } from './session';
import { ERROR_TITLES, INTERNAL_ERROR } from './strings';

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
  /** Runs a file command and shows its failure. Never rejects; does nothing while a dialog is open. */
  run(id: FileCommandId): Promise<void>;
  /**
   * The user asked to close the window, which is the same as `run('file.close')`. Resolves when a dialog is showing or
   * nothing is running any more, so at the latest when the operation in progress ends. Never rejects (ADR 0016 §3).
   */
  closeRequested(): Promise<void>;
}

const MAX_LOGGED_STACK = 2000;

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
  const session = createDocumentSession({ editor, fs, prompts: dialogs });

  async function run(id: FileCommandId): Promise<void> {
    if (dialogs.getState() !== null) {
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
    showMessage: (message) => notify({ id: ++messages, message }),
    run,
    closeRequested,
  };
}
