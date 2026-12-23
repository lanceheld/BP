import { writeBp } from '@bp/io';
import { createDocument, createNode } from '@bp/model';
import { PlatformFsError, type FileHandle, type PlatformFs, type PlatformKind } from '@bp/platform';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BpFormatError } from '@bp/io';
import { createFakePlatform } from '../testing/fake-platform';
import { createMemoryRecent } from '../testing/memory-recent';
import { insertArtboard } from '../testing/insert-artboard';
import type { FileCommandId } from './file-shortcuts';
import { createDocumentRuntime } from './runtime';
import { ERROR_RECENT_REMOVED, WORK_STATE } from './strings';
import { documentHooks, registerDocumentRuntime } from './test-hooks';

const log = vi.spyOn(console, 'error');
beforeEach(() => {
  log.mockReset();
});
afterEach(() => {
  if (log.mock.calls.flat().some((arg) => arg instanceof Error)) {
    throw new Error('an error object was logged: consoles print its `cause`');
  }
});

const file = (name: string): FileHandle => Object.freeze({ name });
const diskFull = () => new PlatformFsError('no_space', 'full', 'ENOSPC', { cause: new Error('secret cause') });

function setup(overrides: Partial<PlatformFs> = {}, kind: PlatformKind = 'web') {
  const landing = file('Landing.bp');
  const fs = {
    openFile: vi.fn<PlatformFs['openFile']>(async () => landing),
    readFile: vi.fn<PlatformFs['readFile']>(async () => writeBp(createDocument(), new Map())),
    saveFile: vi.fn<PlatformFs['saveFile']>(async (handle) => handle ?? landing),
    savesByDownload: vi.fn<PlatformFs['savesByDownload']>(() => false),
  };
  const closeWindow = vi.fn<() => Promise<void>>(async () => {});
  const platform = createFakePlatform({ ...fs, ...overrides }, { close: closeWindow });
  const runtime = createDocumentRuntime({ ...platform, kind });
  const edit = () => insertArtboard(runtime.editor);
  const dialog = () => runtime.dialogs.getState();
  const answer = (value: Parameters<typeof runtime.dialogs.answer>[1]) =>
    runtime.dialogs.answer(dialog()?.id as number, value);
  return { runtime, fs, closeWindow, landing, edit, dialog, answer };
}

describe('run', () => {
  it.each<[FileCommandId, 'openFile' | 'saveFile']>([
    ['file.open', 'openFile'],
    ['file.save', 'saveFile'],
    ['file.saveAs', 'saveFile'],
  ])('%s calls the platform synchronously, while the user activation is valid', async (id, method) => {
    const { runtime, fs } = setup();

    const running = runtime.run(id);

    expect(fs[method]).toHaveBeenCalledOnce();
    await running;
    expect(runtime.dialogs.getState()).toBeNull();
    expect(runtime.session.getState()).toMatchObject({ name: 'Landing.bp', edited: false, busy: null });
  });

  it('asks before New and Close, and reverts after a confirmation', async () => {
    const { runtime, edit, dialog, answer } = setup();
    await runtime.run('file.open');
    edit();

    for (const [id, before] of [
      ['file.new', 'new'],
      ['file.close', 'close'],
    ] as const) {
      const running = runtime.run(id);
      expect(dialog()).toMatchObject({ kind: 'unsaved', before, name: 'Landing.bp' });
      answer('cancel');
      await running;
      expect(runtime.session.getState().edited).toBe(true);
    }

    const reverting = runtime.run('file.revert');
    expect(dialog()).toMatchObject({ kind: 'revert', name: 'Landing.bp' });
    answer('revert');
    await reverting;
    expect(runtime.session.getState().edited).toBe(false);

    edit();
    const closing = runtime.run('file.close');
    answer('discard');
    await closing;
    expect(runtime.session.getState()).toMatchObject({ name: 'Untitled', handle: null, edited: false });
    expect(log).not.toHaveBeenCalled();
  });

  it('shows nothing when cancelled or refused', async () => {
    let finish: (handle: FileHandle | null) => void = () => {};
    const { runtime } = setup({ openFile: () => new Promise((resolve) => (finish = resolve)) });

    await runtime.run('file.revert'); // nothing to revert
    const opening = runtime.run('file.open');
    await runtime.run('file.save'); // busy
    finish(null);
    await opening;

    expect(runtime.dialogs.getState()).toBeNull();
    expect(log).not.toHaveBeenCalled();
  });

  it('does nothing while a dialog is open', async () => {
    const { runtime, fs, edit, dialog, answer } = setup();
    edit();
    const closing = runtime.run('file.close');
    const request = dialog();

    await runtime.run('file.save');
    await runtime.run('file.open');

    expect(dialog()).toBe(request);
    expect(fs.saveFile).not.toHaveBeenCalled();
    expect(fs.openFile).not.toHaveBeenCalled();
    answer('cancel');
    await closing;
  });

  it('shows a failure and logs its code and detail, never the cause', async () => {
    const { runtime, dialog, answer } = setup({ openFile: () => Promise.reject(diskFull()) });

    await runtime.run('file.open');

    expect(dialog()).toMatchObject({
      kind: 'error',
      title: 'Can’t open the file',
      message: 'Something went wrong while opening the file. Try again, or choose another file.',
      workState: WORK_STATE.openFailed,
    });
    expect(log).toHaveBeenCalledExactlyOnceWith('Blank Page: open failed.', { code: 'no_space', detail: 'ENOSPC' });
    expect(JSON.stringify(log.mock.calls)).not.toContain('secret');
    answer('ok');
    expect(dialog()).toBeNull();
  });

  it.each<[string, FileCommandId, boolean, PlatformKind, string]>([
    ['Save to a file', 'file.save', true, 'web', WORK_STATE.notSavedFileIntact],
    ['Save As in the browser', 'file.saveAs', true, 'web', WORK_STATE.notSavedMaybeEmptied],
    ['Save of an untitled document', 'file.save', false, 'web', WORK_STATE.notSavedMaybeEmptied],
    ['Save As on the desktop', 'file.saveAs', true, 'tauri', WORK_STATE.notSaved],
  ])('%s says what state the work is in', async (_label, id, opened, kind, workState) => {
    const { runtime, fs, dialog } = setup({}, kind);
    if (opened) {
      await runtime.run('file.open');
    }
    fs.saveFile.mockRejectedValue(diskFull());

    await runtime.run(id);

    expect(dialog()).toMatchObject({ kind: 'error', title: 'Can’t save the file', workState });
  });

  it('a save that fails in the prompt is a save failure, and nothing is replaced', async () => {
    const { runtime, fs, edit, dialog, answer } = setup();
    edit();
    fs.saveFile.mockRejectedValue(diskFull());
    const before = runtime.editor.getState().document;

    const opening = runtime.run('file.open');
    await vi.waitFor(() => expect(dialog()).not.toBeNull());
    answer('save');
    await opening;

    expect(dialog()).toMatchObject({
      title: 'Can’t save the file',
      workState: WORK_STATE.notSavedInPromptMaybeEmptied,
    });
    expect(runtime.editor.getState().document).toBe(before);
  });

  it('a prompt that saved to a new file, then fails to save to it again, warns about no empty file', async () => {
    const { runtime, fs, landing, edit, dialog, answer } = setup();
    edit();
    fs.saveFile.mockImplementationOnce(async () => {
      insertArtboard(runtime.editor, 'b'); // during the save, so the prompt asks again
      return landing;
    });
    fs.saveFile.mockRejectedValueOnce(diskFull());

    const closing = runtime.run('file.close');
    answer('save');
    await vi.waitFor(() => expect(dialog()).toMatchObject({ kind: 'unsaved', name: 'Landing.bp' }));
    answer('save');
    await closing;

    expect(fs.saveFile).toHaveBeenLastCalledWith(landing, expect.anything(), expect.anything());
    expect(dialog()).toMatchObject({ title: 'Can’t save the file', workState: WORK_STATE.notSavedInPrompt });
  });

  it.each<FileCommandId>(['file.save', 'file.saveAs', 'file.close', 'file.open'])(
    'a bug in %s is logged by its stack, shown without claims about the file, and never rejects',
    async (id) => {
      const bug = new TypeError(`boom ${'x'.repeat(5000)}`, { cause: new Error('secret cause') });
      const { runtime, fs, edit, dialog, answer } = setup();
      fs.saveFile.mockRejectedValue(bug);
      fs.openFile.mockRejectedValue(bug);
      edit();

      const running = runtime.run(id);
      if (id === 'file.close') {
        answer('save');
      }
      await expect(running).resolves.toBeUndefined();

      expect(dialog()).toMatchObject({
        kind: 'error',
        title: 'Something went wrong',
        message: 'Blank Page ran into a problem and couldn’t finish. Try again.',
        workState:
          'If you have unsaved changes, they may not have been saved. If you can still see your work, use Save As to keep a copy before you continue.',
      });
      const [message, stack] = log.mock.calls[0] as [string, string];
      expect(message).toContain(id);
      expect(stack).toContain('TypeError: boom');
      expect(stack).toHaveLength(2000);
      expect(stack).not.toContain('secret');
      expect(runtime.session.getState().busy).toBeNull();
    },
  );
});

describe('closing the window', () => {
  it('follows a clean Close', async () => {
    const { runtime, closeWindow } = setup();
    await runtime.run('file.close');
    expect(closeWindow).toHaveBeenCalledOnce();
  });

  it.each(['discard', 'save'] as const)('follows Close answered with %s, once the document is safe', async (choice) => {
    const { runtime, fs, closeWindow, edit, answer } = setup();
    edit();
    closeWindow.mockImplementation(async () => {
      expect(runtime.session.getState()).toMatchObject({ edited: false, busy: null });
    });

    const closing = runtime.run('file.close');
    expect(closeWindow).not.toHaveBeenCalled();
    answer(choice);
    await closing;

    expect(fs.saveFile).toHaveBeenCalledTimes(choice === 'save' ? 1 : 0);
    expect(closeWindow).toHaveBeenCalledOnce();
    expect(runtime.dialogs.getState()).toBeNull();
  });

  it.each<[string, 'cancel' | 'save', PlatformFs['saveFile']]>([
    ['Cancel', 'cancel', async () => null],
    ['a cancelled Save As', 'save', async () => null],
    ['a failed save', 'save', () => Promise.reject(diskFull())],
    ['a bug', 'save', () => Promise.reject(new TypeError('boom'))],
  ])('never follows %s', async (_label, choice, saveFile) => {
    const { runtime, closeWindow, edit, answer } = setup({ saveFile });
    edit();
    const before = runtime.editor.getState().document;

    const closing = runtime.run('file.close');
    answer(choice);
    await closing;

    expect(closeWindow).not.toHaveBeenCalled();
    expect(runtime.editor.getState().document).toBe(before);
    expect(runtime.session.getState().edited).toBe(true);
  });

  it('never follows another command, or a Close refused while one runs', async () => {
    let finish: (handle: FileHandle | null) => void = () => {};
    const { runtime, closeWindow, edit, answer } = setup({
      openFile: () => new Promise((resolve) => (finish = resolve)),
    });
    const opening = runtime.run('file.open');
    await runtime.run('file.close'); // refused
    finish(file('Landing.bp'));
    await opening;
    edit();
    const reverting = runtime.run('file.revert');
    answer('revert');
    await reverting;
    for (const id of ['file.save', 'file.saveAs', 'file.new'] as const) {
      await runtime.run(id);
    }
    expect(runtime.session.getState()).toMatchObject({ name: 'Untitled', edited: false });
    expect(closeWindow).not.toHaveBeenCalled();
  });

  it('shows the internal error when the window cannot close', async () => {
    const { runtime, closeWindow, dialog } = setup();
    closeWindow.mockRejectedValue('no such window');
    await runtime.run('file.close');
    expect(dialog()).toMatchObject({ kind: 'error', title: 'Something went wrong' });
    expect(log).toHaveBeenCalledExactlyOnceWith('Blank Page: file.close failed unexpectedly.', 'no such window');
  });
});

describe('closeRequested', () => {
  /** Whether `promise` has settled, once every other promise that can has. */
  const settled = async (promise: Promise<void>): Promise<boolean> => {
    let done = false;
    void promise.then(() => (done = true));
    await new Promise((resolve) => setTimeout(resolve));
    return done;
  };

  it('closes a clean, idle window', async () => {
    const { runtime, closeWindow } = setup();
    await runtime.closeRequested();
    await vi.waitFor(() => expect(closeWindow).toHaveBeenCalledOnce());
    expect(runtime.dialogs.getState()).toBeNull();
  });

  it('resolves while the prompt shows; another request then adds nothing', async () => {
    const { runtime, closeWindow, edit, dialog, answer } = setup();
    edit();

    await runtime.closeRequested();
    const prompt = dialog();
    expect(prompt).toMatchObject({ kind: 'unsaved', before: 'close' });

    await runtime.closeRequested();
    expect(dialog()).toBe(prompt);

    answer('cancel');
    await vi.waitFor(() => expect(runtime.session.getState().busy).toBeNull());
    expect(dialog()).toBeNull();
    expect(closeWindow).not.toHaveBeenCalled();

    await runtime.closeRequested(); // asks again
    answer('discard');
    await vi.waitFor(() => expect(closeWindow).toHaveBeenCalledOnce());
  });

  it('dismisses the shortcuts window, then runs the normal Close flow', async () => {
    const { runtime, closeWindow, edit, dialog, answer } = setup();
    edit();
    runtime.dialogs.showShortcuts();

    await runtime.closeRequested();

    expect(dialog()).toMatchObject({ kind: 'unsaved', before: 'close' });
    answer('discard');
    await vi.waitFor(() => expect(closeWindow).toHaveBeenCalledOnce());
  });

  it('is ignored while an error dialog is open', async () => {
    const { runtime, closeWindow, dialog } = setup({ openFile: () => Promise.reject(diskFull()) });
    await runtime.run('file.open');
    const error = dialog();

    await runtime.closeRequested();

    expect(dialog()).toBe(error);
    expect(closeWindow).not.toHaveBeenCalled();
  });

  it.each([
    ['ends', null],
    ['fails', diskFull()],
  ])('during a save it stays pending until the save %s, and the window stays', async (_label, failure) => {
    let end = () => {};
    const { runtime, closeWindow, edit } = setup({
      saveFile: (handle) =>
        new Promise((resolve, reject) => (end = () => (failure ? reject(failure) : resolve(handle ?? file('a.bp'))))),
    });
    edit();
    const saving = runtime.run('file.save');

    const request = runtime.closeRequested();
    expect(await settled(request)).toBe(false);
    end();
    expect(await settled(request)).toBe(true);
    await saving;

    expect(closeWindow).not.toHaveBeenCalled();
  });
});

describe('status', () => {
  it('reports a finished download, once each, also of a save made from a prompt', async () => {
    const { runtime, edit, answer } = setup({ savesByDownload: () => true });
    const listener = vi.fn<() => void>();
    const stop = runtime.status.subscribe(listener);
    expect(runtime.status.getState()).toBeNull();

    await runtime.run('file.save');
    const first = runtime.status.getState();
    expect(first).toEqual({ id: 1, downloaded: 'Landing.bp' });
    expect(runtime.status.getState()).toBe(first);

    edit();
    const closing = runtime.run('file.close');
    answer('save');
    await closing;
    expect(runtime.status.getState()).toEqual({ id: 2, downloaded: 'Landing.bp' });
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    await runtime.run('file.save');
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('says nothing about a save in place, a cancelled one or a failed one', async () => {
    const inPlace = setup();
    await inPlace.runtime.run('file.save');
    expect(inPlace.runtime.status.getState()).toBeNull();

    const { runtime, fs, dialog } = setup({ savesByDownload: () => true });
    fs.saveFile.mockResolvedValueOnce(null);
    await runtime.run('file.save');
    expect(runtime.status.getState()).toBeNull();
    fs.saveFile.mockRejectedValueOnce(diskFull());
    await runtime.run('file.save');
    expect(runtime.status.getState()).toBeNull();
    expect(dialog()).toMatchObject({ workState: WORK_STATE.notSaved });
  });
});

describe('test hooks', () => {
  it('act on the registered runtime', async () => {
    expect(() => documentHooks()).toThrow(/not ready/);
    const { runtime } = setup();
    const unregister = registerDocumentRuntime(runtime);
    const hooks = documentHooks();

    expect(hooks.state()).toEqual({ name: 'Untitled', edited: false, canRevert: false, busy: null, hasHandle: false });
    const blank = hooks.json();
    const parentId = (JSON.parse(blank) as { pages: { id: string }[] }).pages[0]?.id;
    hooks.dispatch('node.insert', { parentId, node: { ...createNode('artboard'), id: 'a', name: 'Home' } });
    expect(hooks.json()).not.toBe(blank);
    expect(hooks.json()).toContain('"Home"');
    expect(hooks.selection()).toEqual(['a']);
    const before = hooks.json();
    const { undoLabel, dirty } = runtime.editor.getState();
    hooks.setSelection([]);
    expect(hooks.selection()).toEqual([]);
    hooks.setSelection(['a', 'missing']);
    expect(hooks.selection()).toEqual(['a']);
    expect(hooks.json()).toBe(before);
    expect(runtime.editor.getState()).toMatchObject({ undoLabel, dirty }); // selecting is not history
    hooks.dispatch('node.delete', { ids: ['a'] });
    expect(hooks.selection()).toEqual([]);
    hooks.dispatch('node.insert', { parentId, node: { ...createNode('artboard'), id: 'a', name: 'Home' } });
    expect(hooks.state().edited).toBe(true);
    expect(() => hooks.dispatch('node.rename', { id: 'nope', name: 'x' })).toThrow(/nope/);
    expect(() => hooks.dispatch('no.such', {})).toThrow(/unknown command/);

    await hooks.run('file.save');
    expect(hooks.state()).toMatchObject({ name: 'Landing.bp', edited: false, hasHandle: true });

    // A later registration wins; undoing the older one leaves it alone.
    const other = registerDocumentRuntime(setup().runtime);
    unregister();
    expect(documentHooks().state().name).toBe('Untitled');
    other();
    expect(() => documentHooks()).toThrow(/not ready/);
  });
});

describe('openRecent (ADR 0022 §4, docs/ui/open-recent.md section 5)', () => {
  /** A runtime whose recent list has Beta.bp (newest) and Alpha.bp, both readable. */
  async function recentSetup({ readFile }: { readFile?: PlatformFs['readFile'] } = {}) {
    const memory = createMemoryRecent();
    const alpha = file('Alpha.bp');
    const beta = file('Beta.bp');
    const alphaId = memory.seed(alpha);
    const betaId = memory.seed(beta);
    const boards = new Map<FileHandle, string>([
      [alpha, 'Alpha'],
      [beta, 'Beta'],
    ]);
    const fs = {
      openFile: vi.fn<PlatformFs['openFile']>(async () => null),
      readFile: vi.fn<PlatformFs['readFile']>(
        readFile ??
          (async (handle) => {
            const document = createDocument();
            const board = { ...createNode('artboard'), id: 'a', name: boards.get(handle) ?? '?' };
            document.nodes = { a: board };
            document.pages[0]?.children.push('a');
            return writeBp(document, new Map());
          }),
      ),
      saveFile: vi.fn<PlatformFs['saveFile']>(async (handle) => handle),
      savesByDownload: vi.fn<PlatformFs['savesByDownload']>(() => false),
    };
    const platform = createFakePlatform(fs, {}, null, undefined, memory.recent);
    const runtime = createDocumentRuntime(platform);
    runtime.recent.start();
    await vi.waitFor(() => expect(runtime.recent.getEntries()).toHaveLength(2));
    memory.calls.length = 0;
    const dialog = () => runtime.dialogs.getState();
    const answer = (value: Parameters<typeof runtime.dialogs.answer>[1]) =>
      runtime.dialogs.answer(dialog()?.id as number, value);
    const boardName = () => runtime.editor.getState().document.nodes.a?.name;
    const listed = () => runtime.recent.getEntries().map((entry) => entry.name);
    return { runtime, memory, fs, alpha, beta, alphaId, betaId, dialog, answer, boardName, listed };
  }

  it('opens the entry, asking the platform synchronously, resets the view and moves it to the top', async () => {
    const { runtime, memory, alpha, alphaId, boardName, listed } = await recentSetup();
    runtime.view.setViewport({ zoom: 2, panX: 10, panY: 5 });

    const opening = runtime.openRecent(alphaId);
    expect(memory.calls).toEqual([{ call: 'open', arg: alphaId }]);
    await opening;
    await vi.waitFor(() => expect(listed()).toEqual(['Alpha.bp', 'Beta.bp']));

    expect(boardName()).toBe('Alpha');
    expect(runtime.session.getState()).toMatchObject({ name: 'Alpha.bp', handle: alpha, edited: false });
    expect(runtime.view.getState().viewport).toEqual({ zoom: 1, panX: 0, panY: 0 });
    expect(runtime.recent.currentId()).toBe(alphaId);
    expect(runtime.dialogs.getState()).toBeNull();
  });

  it('a file opened with Open that the platform cannot record leaves every row openable (#205)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { runtime, memory, fs, beta, betaId, boardName } = await recentSetup();
    const odd = file('Odd.bp');
    fs.openFile.mockResolvedValueOnce(odd);
    memory.fail.add = new PlatformFsError('unsupported', "this file can't be kept in the recent files list");
    await runtime.run('file.open');
    await vi.waitFor(() => expect(memory.calls).toContainEqual({ call: 'add', arg: 'Odd.bp' }));
    expect(runtime.session.getState().handle).toBe(odd);
    expect(runtime.recent.currentId()).toBeNull(); // not Beta's, the first entry
    delete memory.fail.add;

    await runtime.openRecent(betaId);

    expect(fs.readFile).toHaveBeenLastCalledWith(beta);
    expect(boardName()).toBe('Beta');
  });

  it("does nothing for the current document's own entry, even when it is edited", async () => {
    const { runtime, memory, alphaId, dialog } = await recentSetup();
    await runtime.openRecent(alphaId);
    await vi.waitFor(() => expect(runtime.recent.currentId()).toBe(alphaId));
    expect(runtime.editor.dispatch('node.rename', { id: 'a', name: 'Edited' }).ok).toBe(true);
    memory.calls.length = 0;

    await runtime.openRecent(alphaId);

    expect(memory.calls).toEqual([]);
    expect(dialog()).toBeNull();
    expect(runtime.session.getState().edited).toBe(true);
  });

  it("only leaves Home for the current document's own entry", async () => {
    const { runtime, memory, alphaId } = await recentSetup();
    await runtime.openRecent(alphaId);
    await vi.waitFor(() => expect(runtime.recent.currentId()).toBe(alphaId));
    memory.calls.length = 0;
    runtime.home.show();

    await runtime.openRecent(alphaId);

    expect(runtime.home.getState()).toBe(false);
    expect(memory.calls).toEqual([]);
  });

  it('asks about unsaved changes after the permission, as File > Open does', async () => {
    const { runtime, betaId, dialog, answer, boardName } = await recentSetup();
    insertArtboard(runtime.editor);

    const opening = runtime.openRecent(betaId);
    await vi.waitFor(() => expect(dialog()).toMatchObject({ kind: 'unsaved', before: 'open' }));
    answer('cancel');
    await opening;
    expect(runtime.session.getState().edited).toBe(true);

    const again = runtime.openRecent(betaId);
    await vi.waitFor(() => expect(dialog()).toMatchObject({ kind: 'unsaved' }));
    answer('discard');
    await again;
    expect(boardName()).toBe('Beta');
  });

  it.each<[string, () => Error, boolean]>([
    ['not_found', () => new PlatformFsError('not_found', 'gone'), true],
    ['permission_denied', () => new PlatformFsError('permission_denied', 'no'), true],
    ['not_granted', () => new PlatformFsError('not_granted', 'no'), true],
    ['in_use', () => new PlatformFsError('in_use', 'busy'), false],
    ['io', () => new PlatformFsError('io', 'broken'), false],
    ['too_large', () => new PlatformFsError('too_large', 'big'), false],
    ['newer_version', () => new BpFormatError('newer_version', 'newer'), false],
    ['corrupt', () => new BpFormatError('corrupt', 'bad'), false],
  ])('a read that fails with %s: removed %s', async (_code, error, removed) => {
    const { runtime, alphaId, dialog, listed } = await recentSetup({
      readFile: () => Promise.reject(error()),
    });

    await runtime.openRecent(alphaId);

    expect(dialog()).toMatchObject({
      kind: 'error',
      title: 'Can’t open the file',
      workState: WORK_STATE.openFailed,
    });
    if (removed) {
      expect(dialog()).toMatchObject({ note: ERROR_RECENT_REMOVED });
      expect(listed()).toEqual(['Beta.bp']); // already when the dialog shows
    } else {
      expect(dialog()).not.toHaveProperty('note');
      expect(listed()).toEqual(['Beta.bp', 'Alpha.bp']);
    }
  });

  it('removes an entry the platform no longer knows (not_found from open)', async () => {
    const { runtime, memory, alphaId, dialog, listed } = await recentSetup();
    memory.opens.set(alphaId, () => Promise.reject(new PlatformFsError('not_found', 'gone')));

    await runtime.openRecent(alphaId);

    expect(dialog()).toMatchObject({ kind: 'error', note: ERROR_RECENT_REMOVED });
    expect(listed()).toEqual(['Beta.bp']);
  });

  it('keeps the entry when the permission request itself throws permission_denied (no user activation)', async () => {
    const { runtime, memory, alphaId, dialog, listed } = await recentSetup();
    memory.opens.set(alphaId, () => Promise.reject(new PlatformFsError('permission_denied', 'SecurityError')));

    await runtime.openRecent(alphaId);

    expect(dialog()).toMatchObject({ kind: 'error', title: 'Can’t open the file' });
    expect(dialog()).not.toHaveProperty('note');
    expect(listed()).toEqual(['Beta.bp', 'Alpha.bp']);
    expect(memory.calls.some((call) => call.call === 'remove')).toBe(false);
  });

  it('a declined prompt shows nothing and keeps the entry and the document', async () => {
    const { runtime, memory, alphaId, dialog, listed } = await recentSetup();
    insertArtboard(runtime.editor);
    memory.opens.set(alphaId, async () => null);

    await runtime.openRecent(alphaId);

    expect(dialog()).toBeNull();
    expect(listed()).toEqual(['Beta.bp', 'Alpha.bp']);
    expect(runtime.session.getState()).toMatchObject({ name: 'Untitled', edited: true });
  });

  it('is refused while a dialog is open, while busy, during the recovery check and for an id not in the list', async () => {
    const { runtime, memory, fs, alphaId, dialog } = await recentSetup();

    await runtime.openRecent('r999');
    expect(memory.calls).toEqual([]);

    runtime.dialogs.showShortcuts();
    await runtime.openRecent(alphaId);
    expect(memory.calls).toEqual([]);
    runtime.dialogs.answer(dialog()?.id as number, 'ok');

    let finish: (handle: FileHandle | null) => void = () => {};
    fs.openFile.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const opening = runtime.run('file.open');
    await runtime.openRecent(alphaId);
    expect(memory.calls).toEqual([]); // the session refused before calling pick
    finish(null);
    await opening;

    const blocked = createDocumentRuntime(
      createFakePlatform(
        {},
        {},
        null,
        { claim: () => new Promise(() => {}), write: async () => {}, clear: async () => {} },
        memory.recent,
      ),
    );
    blocked.recent.start();
    await vi.waitFor(() => expect(blocked.recent.getEntries()).toHaveLength(2));
    void blocked.recovery.start();
    memory.calls.length = 0;
    await blocked.openRecent(alphaId);
    expect(memory.calls).toEqual([]);
  });

  it('records Open, Save and Save As, but not a download', async () => {
    const memory = createMemoryRecent();
    const landing = file('Landing.bp');
    const copy = file('Copy.bp');
    const downloaded = file('Downloaded.bp');
    let byDownload = false;
    const platform = createFakePlatform(
      {
        openFile: async () => landing,
        readFile: async () => writeBp(createDocument(), new Map()),
        saveFile: async (handle) => handle ?? (byDownload ? downloaded : copy),
        savesByDownload: (handle) => byDownload || handle === downloaded,
      },
      {},
      null,
      undefined,
      memory.recent,
    );
    const runtime = createDocumentRuntime(platform);
    const listed = () => runtime.recent.getEntries().map((entry) => entry.name);

    await runtime.run('file.open');
    await vi.waitFor(() => expect(listed()).toEqual(['Landing.bp']));
    await runtime.run('file.saveAs');
    await vi.waitFor(() => expect(listed()).toEqual(['Copy.bp', 'Landing.bp']));
    await runtime.run('file.new');
    byDownload = true;
    await runtime.run('file.saveAs');
    await runtime.run('file.save');
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(listed()).toEqual(['Copy.bp', 'Landing.bp']);
    expect(memory.calls.filter((call) => call.call === 'add').map((call) => call.arg)).toEqual([
      'Landing.bp',
      'Copy.bp',
    ]);
  });
});

describe('newArtboard (docs/ui/home-screen.md section 7)', () => {
  const spec = { name: 'iPad – 1', width: 768, height: 1024 };

  it('does nothing while Home is closed or a dialog is open', async () => {
    const { runtime } = setup();
    const before = runtime.editor.getState().document;

    await runtime.newArtboard(spec);
    runtime.home.show();
    runtime.dialogs.showShortcuts();
    await runtime.newArtboard(spec);

    expect(runtime.editor.getState().document).toBe(before);
  });

  it('gives up on centering once the document is another', async () => {
    const { runtime } = setup();
    runtime.home.show();
    await runtime.newArtboard(spec);
    await runtime.run('file.new');

    runtime.view.setSize({ width: 500, height: 400 });

    expect(runtime.view.getState().viewport).toEqual({ zoom: 1, panX: 0, panY: 0 });
  });
});
