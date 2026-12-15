// What the app runs on (ADR 0015 §1, §3, §4): the editor, the document session, its dialogs and the file commands.
// No React, and nothing global is touched: `App` adds the window listeners.
import { CommandRegistry, coreCommands, createEditor, type Editor } from '@bp/commands';
import { createDocument } from '@bp/model';
import type { Platform, PlatformFs } from '@bp/platform';
import { createDialogController, type DialogController } from './dialogs';
import { fileErrorMessage, workStateLine, type FileOperation } from './file-errors';
import type { FileCommandId } from './file-shortcuts';
import { createDocumentSession, type DocumentSession, type SessionResult } from './session';
import { ERROR_TITLES } from './strings';

/** The last finished download. Its first one has id 1. */
export interface DownloadStatus {
  readonly id: number;
  /** The file's name, as it is. */
  readonly downloaded: string;
}

export interface DocumentRuntime {
  readonly editor: Editor;
  readonly session: DocumentSession;
  readonly dialogs: DialogController;
  /** For the "Downloaded a copy" message. */
  readonly status: {
    getState(): DownloadStatus | null;
    subscribe(listener: () => void): () => void;
  };
  /** Runs a file command and shows its failure. Never rejects; does nothing while a dialog is open. */
  run(id: FileCommandId): Promise<void>;
}

const MAX_LOGGED_STACK = 2000;

const COMMANDS: Readonly<Record<FileCommandId, (session: DocumentSession) => Promise<SessionResult>>> = {
  'file.new': (session) => session.newDocument(),
  'file.open': (session) => session.open(),
  'file.save': (session) => session.save(),
  'file.saveAs': (session) => session.saveAs(),
  'file.revert': (session) => session.revert(),
  'file.close': (session) => session.close(),
};

/** What to call a command that hit a bug. New and Close touch a file only to save it. */
const BUG_DURING: Readonly<Record<FileCommandId, FileOperation>> = {
  'file.new': 'save',
  'file.open': 'open',
  'file.save': 'save',
  'file.saveAs': 'save',
  'file.revert': 'revert',
  'file.close': 'save',
};

export function createDocumentRuntime(platform: Platform): DocumentRuntime {
  const registry = new CommandRegistry();
  registry.register(...coreCommands);
  const editor = createEditor({
    document: createDocument(),
    registry,
    validate: import.meta.env.DEV || import.meta.env.MODE === 'e2e' ? 'commit' : 'off',
  });
  const dialogs = createDialogController();

  let download: DownloadStatus | null = null;
  const statusListeners = new Set<() => void>();
  const onDownloaded = (name: string): void => {
    download = Object.freeze({ id: (download?.id ?? 0) + 1, downloaded: name });
    for (const listener of [...statusListeners]) {
      listener();
    }
  };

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
    const { handle } = session.getState();
    const showFailure = (during: FileOperation, code: Parameters<typeof fileErrorMessage>[1], isBug = false) =>
      dialogs.showError({
        title: ERROR_TITLES[during],
        message: fileErrorMessage(during, code),
        workState: workStateLine({
          during,
          command: id,
          hadHandle: handle !== null,
          // After a bug nothing is known about the file, so the line that claims nothing about it.
          byDownload: isBug || platform.fs.savesByDownload(id === 'file.saveAs' ? null : handle),
          platform: platform.kind,
        }),
      });

    try {
      const result = await COMMANDS[id](session); // no `await` before it: a picker needs the user activation
      if (result.status === 'failed') {
        const { during, error } = result;
        // Never the error itself: consoles print its `cause` (#81).
        console.error(`Blank Page: ${during} failed.`, { code: error.code, detail: error.detail });
        showFailure(during, error.code);
      }
    } catch (error) {
      const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
      console.error(`Blank Page: ${id} failed unexpectedly.`, text.slice(0, MAX_LOGGED_STACK));
      if (dialogs.getState() === null) {
        showFailure(BUG_DURING[id], 'io', true);
      }
    }
  }

  return {
    editor,
    session,
    dialogs,
    status: {
      getState: () => download,
      subscribe(listener) {
        statusListeners.add(listener);
        return () => {
          statusListeners.delete(listener);
        };
      },
    },
    run,
  };
}
