import { CommandRegistry, coreCommands, createEditor, type Editor } from '@bp/commands';
import { BpFormatError, DEFAULT_LIMITS, readBp, sha256Hex, writeBp } from '@bp/io';
import { createDocument, createNode, SCHEMA_VERSION, type BpDocument, type ResourceId } from '@bp/model';
import { MAX_FILE_BYTES, PlatformFsError, type FileHandle, type PlatformFs, type SaveFileOptions } from '@bp/platform';
import { describe, expect, it, vi } from 'vitest';
import { createDocumentSession, type DocumentSession, type SessionPrompts, type SessionResult } from './session';

type Method = 'openFile' | 'saveFile' | 'readFile';
type UnsavedChanges = SessionPrompts['unsavedChanges'];

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** An in-memory disk whose calls wait, fail and pick what the test says. */
function scriptedFs() {
  const disk = new Map<FileHandle, Uint8Array>();
  const script = {
    disk,
    calls: [] as string[],
    saveOptions: [] as SaveFileOptions[],
    /** What the Open and Save As pickers return; null = cancel. */
    openPick: null as FileHandle | null,
    savePick: null as FileHandle | null,
    /** The next call of a method waits for this. */
    gates: {} as Partial<Record<Method, Promise<void>>>,
    /** Every call of a method rejects with this. */
    failures: {} as Partial<Record<Method, unknown>>,
    /** Saves fail with this after the target is chosen. Like Chromium, Save As has emptied the file by then. */
    writeFailure: undefined as unknown,
  };
  const step = async (method: Method) => {
    script.calls.push(method);
    const gate = script.gates[method];
    delete script.gates[method];
    await gate;
    if (method in script.failures) {
      throw script.failures[method];
    }
  };
  const fs: PlatformFs = {
    async openFile() {
      await step('openFile');
      return script.openPick;
    },
    async saveFile(handle, data, opts) {
      script.saveOptions.push(opts);
      await step('saveFile');
      const target = handle ?? script.savePick;
      if (target && script.writeFailure !== undefined) {
        if (!handle) {
          disk.set(target, new Uint8Array());
        }
        throw script.writeFailure;
      }
      if (target) {
        disk.set(target, typeof data === 'function' ? await data() : data);
      }
      return target;
    },
    async readFile(handle) {
      await step('readFile');
      return disk.get(handle) as Uint8Array;
    },
    savesByDownload: () => false,
  };
  return { fs, script };
}

const file = (name: string): FileHandle => Object.freeze({ name });

/** One page with one artboard 'a'. */
function boardDocument(name = 'Board'): BpDocument {
  const document = createDocument();
  const board = { ...createNode('artboard'), id: 'a', name };
  document.nodes = { a: board };
  document.pages[0]?.children.push('a');
  return document;
}

async function withImage(document: BpDocument) {
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const id = await sha256Hex(bytes);
  document.resources = { [id]: { id, kind: 'image', mime: 'image/png', byteLength: bytes.length } };
  return { document, resources: new Map<ResourceId, Uint8Array>([[id, bytes]]) };
}

const boardName = (document: BpDocument) => document.nodes.a?.name;

function setup() {
  const registry = new CommandRegistry();
  registry.register(...coreCommands);
  const editor = createEditor({ document: boardDocument(), registry, validate: 'every' });
  const { fs, script } = scriptedFs();
  const unsavedChanges = vi.fn<UnsavedChanges>().mockRejectedValue(new Error('unexpected prompt'));
  const confirmRevert = vi.fn<SessionPrompts['confirmRevert']>().mockRejectedValue(new Error('unexpected prompt'));
  const onFile = vi.fn<(handle: FileHandle) => void>();
  const session = createDocumentSession({ editor, fs, prompts: { unsavedChanges, confirmRevert }, onFile });
  const rename = (name: string) => {
    expect(editor.dispatch('node.rename', { id: 'a', name })).toEqual({ ok: true, recorded: true });
  };
  /** Puts a file on the disk for the Open picker. */
  const offer = async (name: string, document = boardDocument(name)) => {
    const handle = file(name);
    script.disk.set(handle, await writeBp(document, new Map()));
    script.openPick = handle;
    return handle;
  };
  /** Opens a file, so the session has a handle and the editor is clean. */
  const openFile = async (name = 'Landing.bp') => {
    const handle = await offer(name);
    expect(await session.open()).toEqual({ status: 'done' });
    script.calls.length = 0;
    return handle;
  };
  const saved = async (handle: FileHandle) => (await readBp(script.disk.get(handle) as Uint8Array)).document;
  return { editor, session, script, unsavedChanges, confirmRevert, onFile, rename, offer, openFile, saved };
}

/** Everything a failed or cancelled operation must leave alone. */
function snapshot(editor: Editor, session: DocumentSession) {
  const { document, canUndo, undoLabel, canRedo } = editor.getState();
  return { document, canUndo, undoLabel, canRedo, session: session.getState() };
}

function expectUnchanged(editor: Editor, session: DocumentSession, before: ReturnType<typeof snapshot>) {
  const now = snapshot(editor, session);
  expect(now.document).toBe(before.document);
  expect(now.session.resources).toBe(before.session.resources);
  expect(now.session.handle).toBe(before.session.handle);
  expect(now).toEqual(before);
}

const diskFull = () => new PlatformFsError('no_space', 'full');

describe('initial state', () => {
  it('is untitled, clean and idle', () => {
    const { session } = setup();
    const state = session.getState();

    expect(state).toEqual({
      name: 'Untitled',
      fileName: null,
      handle: null,
      edited: false,
      canRevert: false,
      busy: null,
      resources: new Map(),
    });
    expect(Object.isFrozen(state)).toBe(true);
  });

  it('platform and io agree on the largest file', () => {
    expect(MAX_FILE_BYTES).toBe(DEFAULT_LIMITS.maxFileBytes);
  });
});

describe('save', () => {
  it('Save, then Open, gives an equal document and resources', async () => {
    const { editor, session, script } = setup();
    const { document, resources } = await withImage(boardDocument('With image'));
    const source = file('Source.bp');
    script.disk.set(source, await writeBp(document, resources));
    script.openPick = source;
    await session.open();
    expect(session.getState().resources).toEqual(resources);

    const target = file('Copy.bp');
    script.savePick = target;
    expect(await session.saveAs()).toEqual({ status: 'done' });
    expect(session.getState()).toMatchObject({ name: 'Copy.bp', handle: target });
    await session.newDocument();
    expect(session.getState().resources.size).toBe(0);

    script.openPick = target;
    expect(await session.open()).toEqual({ status: 'done' });
    expect(editor.getState().document).toEqual(document);
    expect(session.getState()).toMatchObject({ name: 'Copy.bp', handle: target, edited: false });
    expect(session.getState().resources).toEqual(resources);
  });

  it('on an untitled document is Save As; the next Save reuses the handle', async () => {
    const { session, script, rename, saved } = setup();
    const target = file('Landing.bp');
    script.savePick = target;
    rename('one');

    expect(await session.save()).toEqual({ status: 'done' });
    expect(session.getState()).toMatchObject({ name: 'Landing.bp', handle: target, edited: false });

    script.savePick = null; // a second picker would cancel
    rename('two');
    expect(session.getState()).toMatchObject({ edited: true, canRevert: true });
    expect(await session.save()).toEqual({ status: 'done' });
    expect(boardName(await saved(target))).toBe('two');
    expect(script.saveOptions).toEqual([
      { suggestedName: 'Untitled.bp', accept: [{ description: 'Blank Page document', extensions: ['bp'] }] },
      { suggestedName: 'Landing.bp', accept: [{ description: 'Blank Page document', extensions: ['bp'] }] },
    ]);
  });

  it('calls saveFile synchronously, while the user activation is valid', async () => {
    const { session, script } = setup();

    const saving = session.save();

    expect(script.calls).toEqual(['saveFile']);
    expect(session.getState().busy).toBe('save');
    expect(await saving).toEqual({ status: 'cancelled' });
  });

  it('an edit during the save stays edited and is not in the file', async () => {
    const { editor, session, script, rename, openFile, saved } = setup();
    const handle = await openFile();
    rename('before');
    const gate = deferred();
    script.gates.saveFile = gate.promise;

    const saving = session.save();
    rename('during');
    gate.resolve();

    expect(await saving).toEqual({ status: 'done' });
    expect(session.getState().edited).toBe(true);
    expect(boardName(await saved(handle))).toBe('before');
    editor.undo();
    expect(session.getState().edited).toBe(false);
  });

  it('leaves an open gesture alone: not in the file, still edited, still one undo step', async () => {
    const { editor, session, rename, openFile, saved } = setup();
    const handle = await openFile();
    rename('committed');
    editor.beginGesture('Drag');
    rename('drag 1');

    expect(await session.save()).toEqual({ status: 'done' });

    expect(editor.getState().inGesture).toBe(true);
    expect(session.getState().edited).toBe(true);
    expect(boardName(await saved(handle))).toBe('committed');
    rename('drag 2');
    editor.endGesture();
    expect(editor.getState().undoLabel).toBe('Drag');
    expect(session.getState().edited).toBe(true);
    editor.undo();
    expect(boardName(editor.getState().document)).toBe('committed');
    expect(session.getState().edited).toBe(false);
  });

  it('a failure or a cancelled Save As changes nothing', async () => {
    const { editor, session, script, rename, openFile } = setup();
    await openFile();
    rename('edited');
    const before = snapshot(editor, session);

    expect(await session.saveAs()).toEqual({ status: 'cancelled' });
    expectUnchanged(editor, session, before);

    const error = diskFull();
    script.failures.saveFile = error;
    expect(await session.save()).toEqual({ status: 'failed', during: 'save', error });
    expectUnchanged(editor, session, before);
  });

  it('a document the codec refuses to write is a failure', async () => {
    const { editor, session, script } = setup();
    const { document } = await withImage(boardDocument());
    editor.reset(document); // its image has no bytes in the session
    script.savePick = file('x.bp');

    const result = await session.save();

    expect(result).toMatchObject({ status: 'failed', during: 'save', error: { code: 'missing_resource' } });
    expect((result as { error: unknown }).error).toBeInstanceOf(BpFormatError);
    expect(session.getState()).toMatchObject({ handle: null, edited: true }); // the target may have been emptied
  });
});

describe('a failed Save As', () => {
  /** A clean document whose own file was emptied by a failed Save As. */
  async function emptied(failure: unknown = diskFull()) {
    const all = setup();
    const handle = await all.openFile();
    all.script.savePick = handle;
    all.script.writeFailure = failure;
    const result = await all.session.saveAs().catch((error: unknown) => error);
    all.script.writeFailure = undefined;
    all.script.calls.length = 0;
    expect(all.script.disk.get(handle)).toHaveLength(0);
    expect(all.editor.getState().dirty).toBe(false); // only the session knows
    return { ...all, handle, result };
  }

  it('counts as edited, with one notification when the operation ends', async () => {
    const { session, script, openFile } = setup();
    const handle = await openFile();
    script.savePick = handle;
    script.writeFailure = diskFull();
    const seen: string[] = [];
    session.subscribe(() => {
      const { busy, edited } = session.getState();
      seen.push(`${busy} ${edited}`);
    });

    expect(await session.saveAs()).toMatchObject({ status: 'failed', during: 'save' });

    expect(seen).toEqual(['saveAs false', 'null true']);
    const state = session.getState();
    expect(state).toMatchObject({ handle, edited: true, canRevert: true });
    expect(session.getState()).toBe(state);
  });

  it('counts as edited after a bug, too', async () => {
    const bug = new TypeError('bug');
    const { session, result } = await emptied(bug);

    expect(result).toBe(bug);
    expect(session.getState().edited).toBe(true);
  });

  it.each(['new', 'open', 'close'] as const)('makes %s prompt; cancel keeps the document', async (before) => {
    const { editor, session, unsavedChanges, offer } = await emptied();
    await offer('Other.bp');
    unsavedChanges.mockResolvedValueOnce('cancel');
    const state = snapshot(editor, session);

    const run = { new: session.newDocument, open: session.open, close: session.close }[before];
    expect(await run()).toEqual({ status: 'cancelled' });

    expect(unsavedChanges).toHaveBeenCalledExactlyOnceWith({ name: 'Landing.bp', before });
    expectUnchanged(editor, session, state);
  });

  it("the prompt's save writes the document back, and asks no more", async () => {
    const { session, unsavedChanges, saved, handle } = await emptied();
    unsavedChanges.mockResolvedValueOnce('save');

    expect(await session.close()).toEqual({ status: 'done' });

    expect(unsavedChanges).toHaveBeenCalledOnce();
    expect(boardName(await saved(handle))).toBe('Landing.bp');
    expect(session.getState()).toMatchObject({ handle: null, edited: false });
  });

  it('discard asks once, and the new document is not edited', async () => {
    const { session, unsavedChanges } = await emptied();
    unsavedChanges.mockResolvedValueOnce('discard');

    expect(await session.newDocument()).toEqual({ status: 'done' });

    expect(unsavedChanges).toHaveBeenCalledOnce();
    expect(session.getState().edited).toBe(false);
  });

  it('an edit while Open loads still prompts again after a discard', async () => {
    const { editor, session, script, unsavedChanges, rename, offer } = await emptied();
    await offer('Other.bp');
    const gate = deferred();
    script.gates.readFile = gate.promise;
    unsavedChanges.mockResolvedValueOnce('discard').mockResolvedValueOnce('cancel');

    const opening = session.open();
    await vi.waitFor(() => expect(script.calls).toContain('readFile'));
    rename('during');
    gate.resolve();

    expect(await opening).toEqual({ status: 'cancelled' });
    expect(boardName(editor.getState().document)).toBe('during');
  });

  it('a failed Open after it keeps it edited', async () => {
    const { session, script, unsavedChanges, offer } = await emptied();
    await offer('Other.bp');
    script.failures.readFile = new PlatformFsError('io');
    unsavedChanges.mockResolvedValueOnce('discard');

    expect((await session.open()).status).toBe('failed');
    expect(session.getState().edited).toBe(true);
  });

  it('stays edited after a cancelled save, and is clean after a successful one', async () => {
    const { session, script, saved, handle } = await emptied();
    script.savePick = null;
    expect((await session.saveAs()).status).toBe('cancelled');
    expect(session.getState().edited).toBe(true);

    expect(await session.save()).toEqual({ status: 'done' });
    expect(session.getState()).toMatchObject({ edited: false, canRevert: false });
    expect(boardName(await saved(handle))).toBe('Landing.bp');
  });

  it('Revert fails on the emptied file and keeps the document; on an intact file it works', async () => {
    const { editor, session, script, confirmRevert, handle } = await emptied();
    confirmRevert.mockResolvedValue(true);
    const before = snapshot(editor, session);
    expect(await session.revert()).toMatchObject({ status: 'failed', error: { code: 'not_a_bp_file' } });
    expectUnchanged(editor, session, before);

    script.disk.set(handle, await writeBp(boardDocument('Intact'), new Map()));
    expect(await session.revert()).toEqual({ status: 'done' });
    expect(boardName(editor.getState().document)).toBe('Intact');
    expect(session.getState().edited).toBe(false);
  });

  it('survives a failed Save to the same file', async () => {
    const { session, script } = await emptied();
    script.writeFailure = diskFull();

    expect(await session.save()).toMatchObject({ status: 'failed', during: 'save' });

    expect(session.getState().edited).toBe(true);
  });

  it('does not happen on cancel, or when saving to the existing file fails', async () => {
    const { session, script, openFile } = setup();
    await openFile();

    expect((await session.saveAs()).status).toBe('cancelled');
    expect(session.getState().edited).toBe(false);
    script.writeFailure = diskFull(); // that write is atomic
    expect((await session.save()).status).toBe('failed');
    expect(session.getState().edited).toBe(false);
  });
});

type Replacing = 'new' | 'open' | 'close';

describe.each<Replacing>(['new', 'open', 'close'])('unsaved changes before %s', (before) => {
  const run = (session: DocumentSession): Promise<SessionResult> =>
    ({ new: session.newDocument, open: session.open, close: session.close })[before]();

  /** An edited document with a handle, and another file for the Open picker. */
  async function edited() {
    const all = setup();
    const handle = await all.openFile();
    const other = await all.offer('Other.bp');
    all.rename('edited');
    const expectReplaced = () => {
      const { document, canUndo } = all.editor.getState();
      expect(canUndo).toBe(false);
      expect(boardName(document)).toBe(before === 'open' ? 'Other.bp' : undefined);
      expect(document.pages).toHaveLength(1);
      expect(all.session.getState()).toMatchObject({
        name: before === 'open' ? 'Other.bp' : 'Untitled',
        handle: before === 'open' ? other : null,
        edited: false,
        busy: null,
      });
    };
    return { ...all, handle, expectReplaced };
  }

  it('a clean document is replaced without a prompt', async () => {
    const { editor, session, unsavedChanges, expectReplaced } = await edited();
    editor.undo();

    expect(await run(session)).toEqual({ status: 'done' });

    expect(unsavedChanges).not.toHaveBeenCalled();
    expectReplaced();
  });

  it('save writes the file first', async () => {
    const { session, unsavedChanges, expectReplaced, saved, handle } = await edited();
    unsavedChanges.mockResolvedValueOnce('save');

    expect(await run(session)).toEqual({ status: 'done' });

    expect(unsavedChanges).toHaveBeenCalledExactlyOnceWith({ name: 'Landing.bp', before });
    expect(boardName(await saved(handle))).toBe('edited');
    expectReplaced();
  });

  it('discard replaces without saving', async () => {
    const { session, script, unsavedChanges, expectReplaced } = await edited();
    unsavedChanges.mockResolvedValueOnce('discard');

    expect(await run(session)).toEqual({ status: 'done' });

    expect(script.calls).not.toContain('saveFile');
    expectReplaced();
  });

  it('cancel changes nothing', async () => {
    const { editor, session, script, unsavedChanges } = await edited();
    unsavedChanges.mockResolvedValueOnce('cancel');
    const state = snapshot(editor, session);

    expect(await run(session)).toEqual({ status: 'cancelled' });

    expectUnchanged(editor, session, state);
    expect(script.calls).not.toContain('readFile');
  });

  it('save with the Save As cancelled changes nothing', async () => {
    const { editor, session, script, unsavedChanges, rename, offer } = setup();
    await offer('Other.bp');
    rename('edited'); // untitled
    unsavedChanges.mockResolvedValueOnce('save');
    const state = snapshot(editor, session);

    expect(await run(session)).toEqual({ status: 'cancelled' });

    expect(script.calls).toContain('saveFile');
    expect(unsavedChanges).toHaveBeenCalledExactlyOnceWith({ name: 'Untitled', before });
    expectUnchanged(editor, session, state);
  });

  it('a failing save changes nothing and is reported as a save', async () => {
    const { editor, session, script, unsavedChanges } = await edited();
    unsavedChanges.mockResolvedValueOnce('save');
    const error = diskFull();
    script.failures.saveFile = error;
    const state = snapshot(editor, session);

    expect(await run(session)).toEqual({ status: 'failed', during: 'save', error });

    expectUnchanged(editor, session, state);
  });

  it("an edit made during the prompt's save prompts again", async () => {
    const { editor, session, script, unsavedChanges, rename, expectReplaced } = await edited();
    const saving = deferred();
    const gate = deferred();
    script.gates.saveFile = gate.promise;
    unsavedChanges.mockImplementationOnce(async () => {
      saving.resolve();
      return 'save';
    });
    const second = deferred<'discard'>();
    unsavedChanges.mockReturnValueOnce(second.promise);

    const running = run(session);
    await saving.promise;
    await vi.waitFor(() => expect(script.calls).toContain('saveFile'));
    rename('during');
    gate.resolve();
    await vi.waitFor(() => expect(unsavedChanges).toHaveBeenCalledTimes(2));
    expect(boardName(editor.getState().document)).toBe('during');
    second.resolve('discard');

    expect(await running).toEqual({ status: 'done' });
    expectReplaced();
  });

  it("a gesture begun during the prompt's save is committed and saved by the next one", async () => {
    const { editor, session, script, unsavedChanges, rename, expectReplaced, saved, handle } = await edited();
    const gate = deferred();
    script.gates.saveFile = gate.promise;
    // The third answer only ends the operation if the gesture were never committed.
    unsavedChanges.mockResolvedValueOnce('save').mockResolvedValueOnce('save').mockResolvedValueOnce('cancel');

    const running = run(session);
    await vi.waitFor(() => expect(script.calls).toContain('saveFile'));
    editor.beginGesture('Drag');
    rename('dragged');
    gate.resolve();

    expect(await running).toEqual({ status: 'done' });
    expect(unsavedChanges).toHaveBeenCalledTimes(2);
    expect(boardName(await saved(handle))).toBe('dragged');
    expectReplaced();
  });

  it('commits an open gesture before asking', async () => {
    const { editor, session, unsavedChanges } = await edited();
    editor.undo();
    editor.beginGesture('Drag');
    editor.dispatch('node.rename', { id: 'a', name: 'dragged' });
    unsavedChanges.mockResolvedValueOnce('cancel');

    expect(await run(session)).toEqual({ status: 'cancelled' });

    expect(editor.getState()).toMatchObject({ inGesture: false, undoLabel: 'Drag' });
    expect(boardName(editor.getState().document)).toBe('dragged');
  });
});

describe('open', () => {
  it('asks for the file before asking about unsaved changes, and reads it after', async () => {
    const { session, script, unsavedChanges, rename, offer } = setup();
    rename('edited');
    await offer('Other.bp');
    unsavedChanges.mockImplementationOnce(async () => {
      script.calls.push('prompt');
      return 'discard';
    });

    await session.open();

    expect(script.calls).toEqual(['openFile', 'prompt', 'readFile']);
  });

  it('a cancelled picker costs no prompt and changes nothing', async () => {
    const { editor, session, unsavedChanges, rename } = setup();
    rename('edited');
    const before = snapshot(editor, session);

    expect(await session.open()).toEqual({ status: 'cancelled' });

    expect(unsavedChanges).not.toHaveBeenCalled();
    expectUnchanged(editor, session, before);
  });

  it('an edit made while loading prompts again and is not lost', async () => {
    const { editor, session, script, unsavedChanges, rename, openFile, offer } = setup();
    await openFile();
    await offer('Other.bp');
    const gate = deferred();
    script.gates.readFile = gate.promise;
    unsavedChanges.mockResolvedValueOnce('cancel');

    const opening = session.open();
    await vi.waitFor(() => expect(script.calls).toContain('readFile'));
    rename('during');
    gate.resolve();

    expect(await opening).toEqual({ status: 'cancelled' });
    expect(unsavedChanges).toHaveBeenCalledOnce();
    expect(boardName(editor.getState().document)).toBe('during');
    expect(session.getState()).toMatchObject({ name: 'Landing.bp', edited: true });
  });

  it('an edit made while loading can be discarded: the file is read again and opens', async () => {
    const { editor, session, script, unsavedChanges, rename, offer } = setup();
    await offer('Other.bp');
    const gate = deferred();
    script.gates.readFile = gate.promise;
    unsavedChanges.mockResolvedValueOnce('discard');

    const opening = session.open();
    await vi.waitFor(() => expect(script.calls).toContain('readFile'));
    rename('during');
    gate.resolve();

    expect(await opening).toEqual({ status: 'done' });
    expect(script.calls).toEqual(['openFile', 'readFile', 'readFile']);
    expect(boardName(editor.getState().document)).toBe('Other.bp');
  });

  it.each(['pick', 'read', 'parse', 'newer schema'] as const)('failing at %s changes nothing', async (at) => {
    const { editor, session, script, unsavedChanges, rename, openFile, offer } = setup();
    await openFile();
    rename('edited');
    editor.dispatch('node.rename', { id: 'a', name: 'again' });
    editor.undo(); // something to redo, too
    unsavedChanges.mockResolvedValue('discard');
    const other = await offer('Other.bp');
    const failure = new PlatformFsError('io', at);
    if (at === 'pick') {
      script.failures.openFile = failure;
    } else if (at === 'read') {
      script.failures.readFile = failure;
    } else if (at === 'parse') {
      script.disk.set(other, new Uint8Array([1, 2, 3]));
    } else {
      const newer = { ...boardDocument(), schemaVersion: SCHEMA_VERSION + 1 } as unknown as BpDocument;
      script.disk.set(other, await writeBp(newer, new Map()));
    }
    const before = snapshot(editor, session);

    const result = await session.open();

    const code = { pick: 'io', read: 'io', parse: 'not_a_bp_file', 'newer schema': 'newer_version' }[at];
    expect(result).toMatchObject({ status: 'failed', during: 'open', error: { code } });
    expectUnchanged(editor, session, before);
  });

  it('opening the current file after choosing Save loads the new contents', async () => {
    const { editor, session, unsavedChanges, rename, openFile } = setup();
    const handle = await openFile(); // still what the picker returns
    rename('new contents');
    unsavedChanges.mockResolvedValueOnce('save');

    expect(await session.open()).toEqual({ status: 'done' });

    expect(boardName(editor.getState().document)).toBe('new contents');
    expect(session.getState()).toMatchObject({ handle, edited: false });
  });
});

describe('revert', () => {
  it('is refused when untitled or clean', async () => {
    const { session, rename } = setup();
    const refused = { status: 'refused', reason: 'nothing_to_revert' };
    rename('edited');
    expect(session.getState().canRevert).toBe(false);
    expect(await session.revert()).toEqual(refused);

    const clean = setup();
    await clean.openFile();
    expect(clean.session.getState().canRevert).toBe(false);
    expect(await clean.session.revert()).toEqual(refused);
  });

  it('goes back to the file and clears the undo history', async () => {
    const { editor, session, confirmRevert, rename, openFile } = setup();
    const handle = await openFile();
    rename('edited');
    confirmRevert.mockResolvedValueOnce(true);

    expect(await session.revert()).toEqual({ status: 'done' });

    expect(confirmRevert).toHaveBeenCalledExactlyOnceWith({ name: 'Landing.bp' });
    expect(boardName(editor.getState().document)).toBe('Landing.bp');
    expect(editor.getState()).toMatchObject({ canUndo: false, canRedo: false });
    expect(session.getState()).toMatchObject({ handle, edited: false });
  });

  it('declining or failing to read changes nothing', async () => {
    const { editor, session, script, confirmRevert, rename, openFile } = setup();
    await openFile();
    rename('edited');
    const before = snapshot(editor, session);

    confirmRevert.mockResolvedValueOnce(false);
    expect(await session.revert()).toEqual({ status: 'cancelled' });
    expect(script.calls).toEqual([]);
    expectUnchanged(editor, session, before);

    confirmRevert.mockResolvedValueOnce(true);
    const error = new PlatformFsError('not_found');
    script.failures.readFile = error;
    expect(await session.revert()).toEqual({ status: 'failed', during: 'revert', error });
    expectUnchanged(editor, session, before);
  });

  it('commits an open gesture before asking', async () => {
    const { editor, session, confirmRevert, rename, openFile } = setup();
    await openFile();
    editor.beginGesture('Drag');
    rename('drag 1');
    rename('drag 2');
    confirmRevert.mockResolvedValueOnce(false);

    expect(await session.revert()).toEqual({ status: 'cancelled' });

    expect(editor.getState()).toMatchObject({ inGesture: false, undoLabel: 'Drag' });
    expect(boardName(editor.getState().document)).toBe('drag 2');
    editor.undo();
    expect(editor.getState().canUndo).toBe(false);
  });

  it('asks again after an edit made while loading', async () => {
    const { editor, session, script, confirmRevert, rename, openFile } = setup();
    await openFile();
    rename('edited');
    const gate = deferred();
    script.gates.readFile = gate.promise;
    confirmRevert.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    const reverting = session.revert();
    await vi.waitFor(() => expect(script.calls).toContain('readFile'));
    rename('during');
    gate.resolve();

    expect(await reverting).toEqual({ status: 'cancelled' });
    expect(confirmRevert).toHaveBeenCalledTimes(2);
    expect(boardName(editor.getState().document)).toBe('during');
  });
});

describe('busy', () => {
  const operations = (session: DocumentSession) => [
    session.newDocument,
    session.open,
    session.save,
    session.saveAs,
    session.revert,
    session.close,
  ];

  it('refuses every operation while one runs', async () => {
    const { session, script } = setup();
    const gate = deferred();
    script.gates.saveFile = gate.promise;

    const saving = session.save();
    for (const operation of operations(session)) {
      expect(await operation()).toEqual({ status: 'refused', reason: 'busy' });
    }
    expect(session.getState().busy).toBe('save');
    expect(script.calls).toEqual(['saveFile']);
    gate.resolve();

    await saving;
    expect(session.getState().busy).toBeNull();
  });

  it('is cleared after done, cancelled and failed', async () => {
    const { session, script, rename } = setup();
    expect((await session.save()).status).toBe('cancelled');
    expect(session.getState().busy).toBeNull();
    script.savePick = file('x.bp');
    expect((await session.save()).status).toBe('done');
    expect(session.getState().busy).toBeNull();
    script.failures.saveFile = diskFull();
    rename('edited');
    expect((await session.save()).status).toBe('failed');
    expect(session.getState().busy).toBeNull();
  });

  it('a bug rejects with the same error, and busy is cleared', async () => {
    const bug = new TypeError('bug');
    const { editor, session, script, unsavedChanges, rename } = setup();
    rename('edited');
    const before = snapshot(editor, session);

    script.failures.saveFile = bug;
    await expect(session.save()).rejects.toBe(bug);
    script.failures.openFile = bug;
    await expect(session.open()).rejects.toBe(bug);
    unsavedChanges.mockRejectedValue(bug);
    await expect(session.close()).rejects.toBe(bug);

    expect(session.getState().busy).toBeNull();
    expectUnchanged(editor, session, before);
  });

  it('a subscriber that throws does not leave the session busy', async () => {
    const { session, script } = setup();
    const bug = new Error('bad subscriber');
    const off = session.subscribe(() => {
      off();
      throw bug;
    });

    await expect(session.save()).rejects.toBe(bug);

    expect(script.calls).toEqual([]);
    expect(session.getState().busy).toBeNull();
  });
});

describe('state and notifications', () => {
  it('keeps the same state until something changes, and says nothing about a second edit', () => {
    const { editor, session, rename } = setup();
    const listener = vi.fn<() => void>();
    session.subscribe(listener);
    const clean = session.getState();
    expect(session.getState()).toBe(clean);

    rename('one');
    const edited = session.getState();
    expect(edited).not.toBe(clean);
    expect(edited.edited).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    rename('two');
    editor.setSelection({ ids: ['a'] });
    expect(session.getState()).toBe(edited);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('notifies once per install, and an editor listener inside reset() sees the new resources', async () => {
    const { editor, session, script } = setup();
    const { document, resources } = await withImage(boardDocument());
    const handle = file('Image.bp');
    script.disk.set(handle, await writeBp(document, resources));
    script.openPick = handle;
    const events: string[] = [];
    const seen: unknown[] = [];
    editor.subscribe((_, change) => {
      events.push(`editor ${change.source}`);
      seen.push(session.getState());
    });
    session.subscribe(() => {
      const { name, busy } = session.getState();
      events.push(`session ${name} ${busy}`);
    });

    await session.open();

    expect(events).toEqual([
      'session Untitled open',
      'editor reset',
      'session Image.bp open', // the install
      'session Image.bp null',
    ]);
    expect(seen).toEqual([expect.objectContaining({ name: 'Image.bp', handle, edited: false, resources })]);
  });

  it('keeps the old document tied to its file when reset() throws before replacing it', async () => {
    const { editor, session, rename, offer, openFile, unsavedChanges } = setup();
    await openFile();
    await offer('Other.bp');
    rename('edited');
    unsavedChanges.mockResolvedValueOnce('discard');
    const before = snapshot(editor, session);
    const bug = new Error('reset failed');
    const reset = vi.spyOn(editor, 'reset').mockImplementation(() => {
      throw bug;
    });

    await expect(session.open()).rejects.toBe(bug);

    expect(reset).toHaveBeenCalledOnce();
    expectUnchanged(editor, session, before);
  });

  it('keeps the new file when an editor listener throws after the document was replaced', async () => {
    const { editor, session, offer, openFile } = setup();
    await openFile();
    const other = await offer('Other.bp');
    const bug = new Error('bad listener');
    editor.subscribe(() => {
      throw bug;
    });

    await expect(session.open()).rejects.toBe(bug);

    expect(boardName(editor.getState().document)).toBe('Other.bp');
    expect(session.getState()).toMatchObject({ handle: other, edited: false, busy: null });
  });

  it('unsubscribe and dispose stop notifications', () => {
    const { session, rename, editor } = setup();
    const first = vi.fn<() => void>();
    const second = vi.fn<() => void>();
    const off = session.subscribe(first);
    session.subscribe(second);
    off();
    rename('one');
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);

    session.dispose();
    editor.undo();
    expect(second).toHaveBeenCalledTimes(1);
  });

  it('uses the injected codec and document factory', async () => {
    const registry = new CommandRegistry();
    const { fs, script } = scriptedFs();
    const blank = boardDocument('Factory');
    const write = vi.fn<typeof writeBp>().mockResolvedValue(new Uint8Array([9]));
    const read = vi.fn<typeof readBp>(readBp);
    const editor = createEditor({ document: boardDocument(), registry });
    const prompts = { unsavedChanges: vi.fn<UnsavedChanges>(), confirmRevert: async () => true };
    const session = createDocumentSession({
      editor,
      fs,
      prompts,
      codec: { read, write },
      createDocument: () => blank,
    });
    const target = file('x.bp');
    script.savePick = target;
    script.openPick = target;

    await session.save();
    expect(script.disk.get(target)).toEqual(new Uint8Array([9]));
    expect(await session.open()).toMatchObject({ status: 'failed', error: { code: 'not_a_bp_file' } });
    expect(read).toHaveBeenCalledExactlyOnceWith(new Uint8Array([9]));
    await session.newDocument();
    expect(editor.getState().document).toBe(blank);
  });
});

describe('restore', () => {
  const recovered = () => ({ document: boardDocument('Recovered'), resources: new Map(), migratedFrom: null }) as never;

  it('installs the document with its name, no file, and edited until saved', async () => {
    const { session, editor, script, rename } = setup();
    const notified: string[] = [];
    session.subscribe(() => notified.push(session.getState().name));

    await expect(session.restore(recovered(), 'Landing.bp')).resolves.toEqual({ status: 'done' });

    expect(boardName(editor.getState().document)).toBe('Recovered');
    expect(editor.getState().dirty).toBe(false);
    expect(session.getState()).toMatchObject({
      name: 'Landing.bp',
      fileName: 'Landing.bp',
      handle: null,
      edited: true,
      canRevert: false,
    });
    expect(notified.at(-1)).toBe('Landing.bp');

    rename('Changed');
    editor.undo();
    expect(session.getState().edited).toBe(true);

    script.savePick = file('Saved.bp');
    await session.save();
    expect(script.saveOptions[0]?.suggestedName).toBe('Landing.bp');
    expect(session.getState()).toMatchObject({ name: 'Saved.bp', edited: false });
  });

  it('keeps a never-saved copy untitled, and suggests Untitled.bp', async () => {
    const { session, script } = setup();
    await session.restore(recovered(), null);
    expect(session.getState()).toMatchObject({ name: 'Untitled', fileName: null, edited: true });
    await session.save(); // cancelled in the picker
    expect(script.saveOptions[0]?.suggestedName).toBe('Untitled.bp');
    expect(session.getState().edited).toBe(true);
  });

  it('asks before replacing unsaved changes, and keeps them on Cancel', async () => {
    const { session, editor, unsavedChanges, rename } = setup();
    rename('Mine');
    unsavedChanges.mockResolvedValueOnce('cancel');

    await expect(session.restore(recovered(), 'Landing.bp')).resolves.toEqual({ status: 'cancelled' });

    expect(unsavedChanges).toHaveBeenCalledWith({ name: 'Untitled', before: 'open' });
    expect(boardName(editor.getState().document)).toBe('Mine');
  });

  it.each<[string, (s: DocumentSession) => Promise<SessionResult>]>([
    ['New', (s) => s.newDocument()],
    ['Open', (s) => s.open()],
    ['Close', (s) => s.close()],
  ])('%s with Don’t save ends the restored state', async (_what, operation) => {
    const { session, unsavedChanges, offer } = setup();
    await offer('Other');
    await session.restore(recovered(), 'Landing.bp');
    unsavedChanges.mockResolvedValueOnce('discard');

    await operation(session);

    expect(unsavedChanges).toHaveBeenCalledWith(expect.objectContaining({ name: 'Landing.bp' }));
    expect(session.getState().edited).toBe(false);
    expect(session.getState().name).not.toBe('Landing.bp');
  });

  it('stays restored when a save fails', async () => {
    const { session, script } = setup();
    await session.restore(recovered(), 'Landing.bp');
    script.savePick = file('Saved.bp');
    script.writeFailure = new PlatformFsError('no_space');

    await expect(session.save()).resolves.toMatchObject({ status: 'failed' });

    expect(session.getState()).toMatchObject({ name: 'Landing.bp', edited: true });
  });
});

describe('open from a given handle (Open Recent, ADR 0022 §3)', () => {
  it('calls pick synchronously instead of the Open dialog, then opens the file', async () => {
    const { session, script, editor } = setup();
    const handle = file('Recent.bp');
    script.disk.set(handle, await writeBp(boardDocument('Recent'), new Map()));
    const pick = vi.fn(async () => handle);

    const opening = session.open(pick);
    expect(pick).toHaveBeenCalledTimes(1); // before any await: it may need the user activation

    await expect(opening).resolves.toEqual({ status: 'done' });
    expect(script.calls).toEqual(['readFile']);
    expect(boardName(editor.getState().document)).toBe('Recent');
    expect(session.getState().handle).toBe(handle);
  });

  it('null is cancelled, with no prompt', async () => {
    const { session, editor, unsavedChanges, rename } = setup();
    rename('edited');
    const before = snapshot(editor, session);

    await expect(session.open(async () => null)).resolves.toEqual({ status: 'cancelled' });

    expect(unsavedChanges).not.toHaveBeenCalled();
    expectUnchanged(editor, session, before);
  });

  it('a rejection is a failed open', async () => {
    const { session, editor } = setup();
    const before = snapshot(editor, session);
    const error = new PlatformFsError('permission_denied', 'no');

    await expect(session.open(() => Promise.reject(error))).resolves.toEqual({
      status: 'failed',
      during: 'open',
      error,
    });

    expectUnchanged(editor, session, before);
  });

  it('with unsaved changes: pick, then the prompt, then the read', async () => {
    const { session, script, unsavedChanges, rename } = setup();
    rename('edited');
    const handle = file('Recent.bp');
    script.disk.set(handle, await writeBp(boardDocument('Recent'), new Map()));
    unsavedChanges.mockImplementationOnce(async () => {
      script.calls.push('prompt');
      return 'discard';
    });

    await session.open(async () => {
      script.calls.push('pick');
      return handle;
    });

    expect(script.calls).toEqual(['pick', 'prompt', 'readFile']);
    expect(unsavedChanges).toHaveBeenCalledWith({ name: 'Untitled', before: 'open' });
  });
});

describe('onFile (ADR 0022 §3, open-recent.md section 1.1)', () => {
  it('is called after Open, Save and Save As, with the file, after subscribers are told', async () => {
    const { session, script, onFile, rename, openFile } = setup();
    const told: string[] = [];
    session.subscribe(() => told.push(session.getState().name));
    onFile.mockImplementation((handle) => told.push(`onFile ${handle.name}`));

    const landing = await openFile('Landing.bp');
    expect(onFile).toHaveBeenLastCalledWith(landing);
    expect(told.indexOf('onFile Landing.bp')).toBeGreaterThan(told.indexOf('Landing.bp'));

    rename('edited');
    await session.save();
    expect(onFile).toHaveBeenLastCalledWith(landing);

    script.savePick = file('Copy.bp');
    await session.saveAs();
    expect(onFile).toHaveBeenLastCalledWith(script.savePick);
    expect(onFile).toHaveBeenCalledTimes(3);
  });

  it('is called for a save from the unsaved-changes prompt, then for the opened file', async () => {
    const { session, onFile, unsavedChanges, rename, openFile, offer } = setup();
    const landing = await openFile('Landing.bp');
    onFile.mockClear();
    rename('edited');
    const other = await offer('Other.bp');
    unsavedChanges.mockResolvedValueOnce('save');

    await session.open();

    expect(onFile.mock.calls).toEqual([[landing], [other]]);
  });

  it('is never called after a failure, a cancel, New, Close, Revert or Restore', async () => {
    const { session, script, onFile, unsavedChanges, confirmRevert, rename, openFile, offer } = setup();
    await openFile('Landing.bp');
    onFile.mockClear();

    // Failures and cancels.
    script.failures.readFile = diskFull();
    await offer('Other.bp');
    expect((await session.open()).status).toBe('failed');
    delete script.failures.readFile;
    script.openPick = null;
    expect((await session.open()).status).toBe('cancelled');
    rename('edited');
    script.failures.saveFile = diskFull();
    expect((await session.save()).status).toBe('failed');
    delete script.failures.saveFile;
    script.savePick = null;
    expect((await session.saveAs()).status).toBe('cancelled');

    // Revert, New, Close, Restore.
    confirmRevert.mockResolvedValue(true);
    expect((await session.revert()).status).toBe('done');
    rename('edited again');
    unsavedChanges.mockResolvedValue('discard');
    expect((await session.close()).status).toBe('done');
    const recovered = { document: boardDocument('Recovered'), resources: new Map(), migratedFrom: null } as never;
    expect((await session.restore(recovered, 'Landing.bp')).status).toBe('done');
    expect((await session.newDocument()).status).toBe('done');

    expect(onFile).not.toHaveBeenCalled();
  });
});
