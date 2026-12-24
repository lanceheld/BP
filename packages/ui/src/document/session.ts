// The document session (ADR 0014 §3, §4): joins the editor, the `.bp` codec and the platform's files. No React, no DOM.
import type { Editor } from '@bp/commands';
import { BpFormatError, FILE_EXTENSION, readBp, writeBp, type ReadBpResult } from '@bp/io';
import { createDocument as createEmptyDocument, type BpDocument, type ResourceId } from '@bp/model';
import { PlatformFsError, type FileHandle, type FileType, type PlatformFs } from '@bp/platform';

export type SessionOperation = 'new' | 'open' | 'save' | 'saveAs' | 'revert' | 'close' | 'restore';

export interface DocumentSessionState {
  /** The file's name, or a restored document's, or 'Untitled'. */
  readonly name: string;
  /** `name` without the fallback: null for a document that was never saved. */
  readonly fileName: string | null;
  /** `null` = never saved. */
  readonly handle: FileHandle | null;
  /**
   * Unsaved changes, a failed Save As that may have emptied the file (ADR 0014 §4), or a restored document that hasn't
   * been saved since (ADR 0021 §5).
   */
  readonly edited: boolean;
  readonly canRevert: boolean;
  readonly busy: SessionOperation | null;
  /** Bytes for `document.resources`. */
  readonly resources: ReadonlyMap<ResourceId, Uint8Array>;
}

/** Expected failures are results; a rejected operation is a bug. */
export type SessionResult =
  | { status: 'done' }
  | { status: 'cancelled' }
  | { status: 'refused'; reason: 'busy' | 'nothing_to_revert' }
  /** `during`: what failed, so a save inside Open's prompt is 'save'. */
  | { status: 'failed'; during: 'open' | 'save' | 'revert'; error: PlatformFsError | BpFormatError };

/**
 * The questions the session asks. Resolve directly in the button's click handler, not after a closing animation: a
 * picker may follow, and the browser allows it only shortly after the click (ADR 0014 §5).
 */
export interface SessionPrompts {
  unsavedChanges(info: { name: string; before: 'new' | 'open' | 'close' }): Promise<'save' | 'discard' | 'cancel'>;
  confirmRevert(info: { name: string }): Promise<boolean>;
}

export interface DocumentSession {
  /** Frozen; the same object until something changes (for `useSyncExternalStore`). */
  getState(): DocumentSessionState;
  subscribe(listener: () => void): () => void;
  /** `create` replaces the blank document, as for a Home screen preset. It is installed as New's: clean, no file. */
  newDocument(create?: () => BpDocument): Promise<SessionResult>;
  /**
   * `pick` replaces the Open dialog (default `fs.openFile`), for Open Recent (ADR 0022 §3). Same order: pick, approve,
   * read, install. `pick` is called synchronously: it may need the caller's user activation.
   */
  open(pick?: () => Promise<FileHandle | null>): Promise<SessionResult>;
  /** Save As when the document was never saved. */
  save(): Promise<SessionResult>;
  saveAs(): Promise<SessionResult>;
  revert(): Promise<SessionResult>;
  /** Installs a recovered document: no handle, `name` kept, edited until saved. Asks about unsaved changes first. */
  restore(file: ReadBpResult, name: string | null): Promise<SessionResult>;
  /** Leaves a blank document; the caller destroys the window after 'done'. */
  close(): Promise<SessionResult>;
  /** Stops listening to the editor. */
  dispose(): void;
}

export interface DocumentSessionDeps {
  /** Its document is the initial, untitled one. */
  editor: Editor;
  fs: PlatformFs;
  prompts: SessionPrompts;
  /** Default: `io`'s, on this thread. */
  /** `read` may detach `bytes` (the app's reads in a worker, #81): don't use them after the call. */
  codec?: { read: typeof readBp; write: typeof writeBp };
  /** Default: one empty page. */
  createDocument?: () => BpDocument;
  /**
   * The document is now tied to `handle`: after every install from a file (Open, Open Recent) and every successful
   * write (Save, Save As, a save from the unsaved-changes prompt), right after subscribers are told. Never after a
   * failure, a cancel, New, Close, Revert or Restore (ADR 0022 §3, open-recent.md section 1.1).
   */
  onFile?: (handle: FileHandle) => void;
}

const UNTITLED = 'Untitled';
const ACCEPT: readonly FileType[] = [{ description: 'Blank Page document', extensions: [FILE_EXTENSION.slice(1)] }];
const DONE: SessionResult = Object.freeze({ status: 'done' });
const CANCELLED: SessionResult = Object.freeze({ status: 'cancelled' });

/** An expected failure as a result. Anything else is a bug and is thrown again. */
function failed(during: 'open' | 'save' | 'revert', error: unknown): SessionResult {
  if (error instanceof PlatformFsError || error instanceof BpFormatError) {
    return { status: 'failed', during, error };
  }
  throw error;
}

export function createDocumentSession(deps: DocumentSessionDeps): DocumentSession {
  const { editor, fs, prompts, onFile } = deps;
  const codec = deps.codec ?? { read: readBp, write: writeBp };
  const createDocument = deps.createDocument ?? (() => createEmptyDocument());

  let handle: FileHandle | null = null;
  let resources: ReadonlyMap<ResourceId, Uint8Array> = new Map();
  let busy: SessionOperation | null = null;
  /**
   * A Save As failed since the last save or install. Chromium empties the chosen file before anything is written, and
   * it may be this document's own file, so the editor may hold the only copy. Counts as edited.
   */
  let saveAsFailed = false;
  /** A recovered document exists nowhere else until it is saved, so it counts as edited. */
  let restored = false;
  /** Its name, shown and suggested until it has a file. */
  let restoredName: string | null = null;
  let installing = false;
  const listeners = new Set<() => void>();

  let state = buildState();
  let notified = state;

  function isEdited(): boolean {
    return saveAsFailed || restored || editor.getState().dirty;
  }

  function fileName(): string | null {
    return handle?.name ?? restoredName;
  }

  function buildState(): DocumentSessionState {
    const edited = isEdited();
    return Object.freeze({
      name: fileName() ?? UNTITLED,
      fileName: fileName(),
      handle,
      edited,
      canRevert: handle !== null && edited,
      busy,
      resources,
    });
  }

  /** Derived on demand, so an editor listener never sees a stale state, whatever the order of subscription. */
  function getState(): DocumentSessionState {
    const changed =
      state.handle !== handle ||
      state.fileName !== fileName() ||
      state.resources !== resources ||
      state.busy !== busy ||
      state.edited !== isEdited();
    if (changed) {
      state = buildState();
    }
    return state;
  }

  /** Tells subscribers, if anything changed since they were last told. */
  function notify(): void {
    const current = getState();
    if (current === notified) {
      return;
    }
    notified = current;
    for (const listener of [...listeners]) {
      listener();
    }
  }

  const stopListening = editor.subscribe(() => {
    if (!installing) {
      notify();
    }
  });

  /** One operation at a time. `body` starts synchronously, so it can still use the caller's user activation. */
  async function run(operation: SessionOperation, body: () => Promise<SessionResult>): Promise<SessionResult> {
    if (busy !== null) {
      return { status: 'refused', reason: 'busy' };
    }
    busy = operation;
    try {
      notify();
      return await body();
    } finally {
      busy = null;
      notify();
    }
  }

  /** The only place that replaces the document. Everything that can fail happens before it. */
  function install(
    document: BpDocument,
    from: FileHandle | null,
    bytes: ReadonlyMap<ResourceId, Uint8Array>,
    recovered?: { name: string | null },
  ): void {
    // Before reset(): editor listeners run inside it and may read the resources.
    const previous = { document: editor.getState().document, handle, resources, saveAsFailed, restored, restoredName };
    handle = from;
    resources = bytes;
    saveAsFailed = false;
    restored = recovered !== undefined;
    restoredName = recovered?.name ?? null;
    installing = true;
    try {
      editor.reset(document);
    } catch (error) {
      // A bug. If the old document is still there, keep it tied to its own file; a listener may also have thrown
      // after the document was replaced.
      if (editor.getState().document === previous.document) {
        ({ handle, resources, saveAsFailed, restored, restoredName } = previous);
      }
      throw error;
    } finally {
      installing = false;
    }
    notify();
  }

  async function write(target: FileHandle | null): Promise<SessionResult> {
    // No `await` before saveFile: its picker or permission prompt needs the user activation.
    const point = editor.savePoint();
    const bytes = resources;
    let saved: FileHandle | null;
    try {
      saved = await fs.saveFile(target, () => codec.write(point.document, bytes), {
        suggestedName: fileName() ?? UNTITLED + FILE_EXTENSION,
        accept: ACCEPT,
      });
    } catch (error) {
      // Before telling failures from bugs: either may come after the picker emptied the file.
      saveAsFailed ||= target === null;
      return failed('save', error);
    }
    if (!saved) {
      return CANCELLED;
    }
    handle = saved;
    saveAsFailed = false;
    restored = false;
    restoredName = null;
    editor.markSaved(point); // not the current state: edits made during the save stay edited
    notify();
    onFile?.(saved);
    return DONE;
  }

  /** Asks about unsaved changes until the document may be replaced, or returns why it may not. */
  async function approve(
    before: 'new' | 'open' | 'close',
  ): Promise<{ document: BpDocument } | { document: null; result: SessionResult }> {
    editor.endGesture();
    while (isEdited()) {
      const answer = await prompts.unsavedChanges({ name: getState().name, before });
      if (answer === 'cancel') {
        return { document: null, result: CANCELLED };
      }
      if (answer === 'discard') {
        break;
      }
      const result = await write(handle);
      if (result.status !== 'done') {
        return { document: null, result };
      }
      editor.endGesture();
    }
    return { document: editor.getState().document };
  }

  async function replaceWithBlank(before: 'new' | 'close', create = createDocument): Promise<SessionResult> {
    const approval = await approve(before);
    if (approval.document === null) {
      return approval.result;
    }
    install(create(), null, new Map());
    return DONE;
  }

  async function restoreCopy(file: ReadBpResult, name: string | null): Promise<SessionResult> {
    const approval = await approve('open');
    if (approval.document === null) {
      return approval.result;
    }
    install(file.document, null, file.resources, { name });
    return DONE;
  }

  async function openPicked(pick: () => Promise<FileHandle | null>): Promise<SessionResult> {
    let picked: FileHandle | null;
    try {
      picked = await pick();
    } catch (error) {
      return failed('open', error);
    }
    if (!picked) {
      return CANCELLED;
    }
    for (;;) {
      const approval = await approve('open');
      if (approval.document === null) {
        return approval.result;
      }
      // After approval: its Save may have just written the picked file.
      let file: ReadBpResult;
      try {
        file = await codec.read(await fs.readFile(picked));
      } catch (error) {
        return failed('open', error);
      }
      if (editor.getState().document === approval.document) {
        install(file.document, picked, file.resources);
        onFile?.(picked);
        return DONE;
      }
      // Edited while loading: ask again.
    }
  }

  async function revertToSaved(): Promise<SessionResult> {
    const source = handle;
    if (source === null || !isEdited()) {
      return { status: 'refused', reason: 'nothing_to_revert' };
    }
    for (;;) {
      editor.endGesture();
      if (!(await prompts.confirmRevert({ name: source.name }))) {
        return CANCELLED;
      }
      const approved = editor.getState().document;
      let file: ReadBpResult;
      try {
        file = await codec.read(await fs.readFile(source));
      } catch (error) {
        return failed('revert', error);
      }
      if (editor.getState().document === approved) {
        install(file.document, source, file.resources);
        return DONE;
      }
    }
  }

  return {
    getState,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    newDocument: (create) => run('new', () => replaceWithBlank('new', create)),
    open: (pick = () => fs.openFile({ accept: ACCEPT })) => run('open', () => openPicked(pick)),
    save: () => run('save', () => write(handle)),
    saveAs: () => run('saveAs', () => write(null)),
    revert: () => run('revert', revertToSaved),
    close: () => run('close', () => replaceWithBlank('close')),
    restore: (file, name) => run('restore', () => restoreCopy(file, name)),
    dispose: stopListening,
  };
}
