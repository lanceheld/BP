// What the app runs on (ADR 0015 §1, §3, §4): the editor, the document session, its dialogs and the file commands, the
// recovery copies (ADR 0021), and the left panel's state, which commands toggle (shell-layout.md section 11.8). No React,
// and nothing global is touched apart from reading the left panel's stored preference once: `App` adds the window
// listeners, and starts the recovery check.
import { CommandRegistry, coreCommands, createEditor, type Editor } from '@bp/commands';
import { BpFormatError, writeBp } from '@bp/io';
import { createDocument } from '@bp/model';
import { PlatformFsError, type ClaimedRecovery, type FileHandle, type Platform, type PlatformFs } from '@bp/platform';
import { createViewStore, type ViewStore } from '../canvas/viewStore';
import { newArtboardView } from '../canvas/zoom';
import { createHomeStore, type HomeStore } from '../home/homeStore';
import { createArtboardDocument, type ArtboardSpec } from '../home/presets';
import { createLeftPanelStore, type LeftPanelStore } from '../shell/leftPanelStore';
import { createDialogController, type DialogController } from './dialogs';
import { fileErrorMessage, workStateLine } from './file-errors';
import type { FileCommandId } from './file-shortcuts';
import { createWorkerReader } from './read-worker/worker-reader';
import { createRecentFiles, type RecentFiles } from './recent';
import { createRecoveryScheduler } from './recovery';
import { createDocumentSession, type DocumentSession, type SessionResult } from './session';
import { ERROR_RECENT_REMOVED, ERROR_TITLES, INTERNAL_ERROR, RECOVERY } from './strings';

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
  /** Whether the Home screen is showing. It closes when New or Open succeeds (docs/ui/home-screen.md section 2). */
  readonly home: HomeStore;
  /** For the "Downloaded a copy" message and the messages of `showMessage`. */
  readonly status: {
    getState(): StatusNotice | null;
    subscribe(listener: () => void): () => void;
  };
  /** Shows a short status message on the toast, in place of the one showing. */
  showMessage(message: string): void;
  readonly recovery: DocumentRecovery;
  /** Files opened or saved lately (ADR 0022 §5). `App` calls `start()`. */
  readonly recent: RecentFiles;
  /**
   * File > Open Recent (ADR 0022 §4): opens the entry `id` as File > Open opens a file, and shows its failure. Call it
   * from the click with no `await` before it (the browser's permission prompt needs the activation). Does nothing for
   * the current document's own entry, for an id not in the list, while a dialog is open or recovery blocks. Never
   * rejects.
   */
  openRecent(id: string): Promise<void>;
  /**
   * A tile or Create on the Home screen (docs/ui/home-screen.md section 7): File > New with one artboard of `spec`,
   * shown centered. Does nothing while Home is closed, a dialog is open or recovery blocks. Never rejects.
   */
  newArtboard(spec: ArtboardSpec): Promise<void>;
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

/** Failures after which an Open Recent entry is removed (docs/ui/open-recent.md section 5.1). */
const REMOVES_ENTRY: ReadonlySet<string> = new Set(['not_found', 'permission_denied', 'not_granted']);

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
  /** Whether the Home screen is open to begin with (default: no). */
  readonly showHome?: boolean;
}

export function createDocumentRuntime(
  platform: Platform,
  { leftPanel = createLeftPanelStore(), view = createViewStore(), showHome = false }: DocumentRuntimeOptions = {},
): DocumentRuntime {
  const home = createHomeStore(showHome);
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
  const codec = { read: createWorkerReader(), write: writeBp };
  const recent = createRecentFiles(platform.recent);
  const session = createDocumentSession({
    editor,
    fs,
    prompts: dialogs,
    codec,
    // A downloaded copy can't be reopened (open-recent.md section 1.1).
    onFile: (handle) => {
      if (!platform.fs.savesByDownload(handle)) {
        void recent.record(handle);
      } else {
        recent.follow(handle);
      }
    },
  });
  session.subscribe(() => recent.follow(session.getState().handle));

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
      if (error instanceof BpFormatError && error.code !== 'newer_version' && error.code !== 'read_aborted') {
        await claimed.remove();
        showMessage(RECOVERY.unreadable);
      } else {
        claimed.release(); // a newer version's copy, a read that was given up on, or a bug: not known damaged, so kept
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
      home.close();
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

  /**
   * Shows what a file command's result asks for (ADR 0015 §4). `command` is the command the user chose, or File > Open
   * for Open Recent; `note` may add a paragraph to the error dialog, and may act before it shows.
   */
  async function perform(
    command: FileCommandId,
    start: () => Promise<SessionResult>,
    note?: (error: PlatformFsError | BpFormatError) => string | undefined,
  ): Promise<void> {
    try {
      const result = await start(); // no `await` before it: a picker or prompt needs the user activation
      if (result.status === 'failed') {
        const { during, error } = result;
        // Never the error itself: consoles print its `cause` (#81).
        console.error(`Blank Page: ${during} failed.`, { code: error.code, detail: error.detail });
        const extra = during === 'open' ? note?.(error) : undefined;
        // Read now: a prompt can save twice, and the first save gives an untitled document its file.
        const { handle } = session.getState();
        dialogs.showError({
          title: ERROR_TITLES[during],
          message: fileErrorMessage(during, error.code),
          workState: workStateLine({
            during,
            command,
            hasHandle: handle !== null,
            byDownload: platform.fs.savesByDownload(command === 'file.saveAs' ? null : handle),
            platform: platform.kind,
          }),
          ...(extra !== undefined && { note: extra }),
        });
      } else if (result.status === 'done') {
        if (RESETS_VIEW.has(command)) {
          view.reset(); // another document: back to 100% (docs/ui/canvas-navigation.md section 1)
        }
        if (command === 'file.new' || command === 'file.open') {
          home.close(); // Close keeps Home as it is (docs/ui/home-screen.md section 2)
        }
        if (command === 'file.close') {
          await platform.window.close(); // on the web, the blank document stays
        }
      }
    } catch (error) {
      const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
      console.error(`Blank Page: ${command} failed unexpectedly.`, text.slice(0, MAX_LOGGED_STACK));
      if (dialogs.getState() === null) {
        dialogs.showError(INTERNAL_ERROR);
      }
    }
  }

  async function run(id: FileCommandId): Promise<void> {
    if (dialogs.getState() !== null || blocking()) {
      return;
    }
    await perform(id, () => COMMANDS[id](session));
  }

  /**
   * Centers the document just installed, at up to 100%. The canvas may have no size yet, when a tile is chosen before
   * CanvasKit has loaded: then as soon as it reports one, unless the document is another by then.
   */
  function showNewArtboard(): void {
    const installed = editor.getState().document;
    const apply = (): void => {
      const next = newArtboardView(view.getState(), installed);
      if (next !== null) {
        view.setViewport(next);
      }
    };
    if (view.getState().size !== null) {
      apply();
      return;
    }
    const stop = view.subscribe(() => {
      if (editor.getState().document !== installed) {
        stop();
      } else if (view.getState().size !== null) {
        stop();
        apply();
      }
    });
  }

  async function newArtboard(spec: ArtboardSpec): Promise<void> {
    if (!home.getState() || dialogs.getState() !== null || blocking()) {
      return;
    }
    let installed = false;
    await perform('file.new', async () => {
      const result = await session.newDocument(() => createArtboardDocument(spec));
      installed = result.status === 'done';
      return result;
    });
    if (installed) {
      showNewArtboard(); // after the reset that New performs
    }
  }

  async function openRecent(id: string): Promise<void> {
    if (dialogs.getState() !== null || blocking()) {
      return;
    }
    if (!recent.getEntries().some((entry) => entry.id === id)) {
      return;
    }
    // The current document's own entry only leaves Home (open-recent.md section 5, step 1; home-screen.md section 9).
    if (recent.currentId() === id) {
      home.close();
      return;
    }
    // A rejection of the permission request itself (no user activation on the web) is the app's failure, not the
    // file's: that `permission_denied` keeps the entry (ADR 0022 §4).
    let requestFailed = false;
    const pick = (): Promise<FileHandle | null> =>
      platform.recent.open(id).catch((error: unknown) => {
        requestFailed = true;
        throw error;
      });
    await perform(
      'file.open',
      () => session.open(pick),
      (error) => {
        const removes =
          error instanceof PlatformFsError &&
          REMOVES_ENTRY.has(error.code) &&
          !(requestFailed && error.code === 'permission_denied');
        if (!removes) {
          return undefined;
        }
        void recent.remove(id); // before the dialog shows (open-recent.md section 5.1)
        return ERROR_RECENT_REMOVED;
      },
    );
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
    home,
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
    recent,
    openRecent,
    newArtboard,
    run,
    closeRequested,
  };
}
