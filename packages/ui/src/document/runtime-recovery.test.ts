// @vitest-environment jsdom
// Recovery detection (ADR 0021 §6): the runtime over an in-memory store with the web adapter's ownership rules.
import { writeBp } from '@bp/io';
import { createDocument, createNode, serialize } from '@bp/model';
import { PlatformFsError, type FileHandle, type PlatformFs, type PlatformRecovery } from '@bp/platform';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isEnabled, readCommandState } from '../commands/app-commands';
import { createFakePlatform } from '../testing/fake-platform';
import { insertArtboard } from '../testing/insert-artboard';
import { createRecoveryStore } from '../testing/memory-recovery';
import { createDocumentRuntime, type DocumentRuntime } from './runtime';
import { RECOVERY } from './strings';

const warn = vi.spyOn(console, 'warn');
beforeEach(() => {
  warn.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  if (warn.mock.calls.flat().some((arg) => arg instanceof Error)) {
    throw new Error('an error object was logged: consoles print its `cause`');
  }
});

function savedDocument() {
  const document = createDocument();
  document.nodes = { a: { ...createNode('artboard'), id: 'a', name: 'Recovered' } };
  document.pages[0]?.children.push('a');
  return document;
}

async function copyOf(name: string | null = 'Landing.bp') {
  return { bytes: await writeBp(savedDocument(), new Map()), name, savedAt: 5000 };
}

function setup(store = createRecoveryStore(), overrides: Partial<PlatformRecovery> = {}) {
  const tab = store.window();
  const recovery = {
    claim: vi.fn<PlatformRecovery['claim']>(overrides.claim ?? tab.recovery.claim),
    write: vi.fn<PlatformRecovery['write']>(tab.recovery.write),
    clear: vi.fn<PlatformRecovery['clear']>(tab.recovery.clear),
  };
  const saveFile = vi.fn<PlatformFs['saveFile']>(async (): Promise<FileHandle | null> => null);
  const close = vi.fn<() => Promise<void>>(async () => {});
  const platform = createFakePlatform({ saveFile }, { close }, null, recovery);
  const runtime = createDocumentRuntime(platform);
  return { store, tab, runtime, recovery, saveFile, close };
}

const prompt = (runtime: DocumentRuntime) =>
  vi.waitFor(() => {
    const request = runtime.dialogs.getState();
    expect(request?.kind).toBe('recover');
    return request as Extract<typeof request, { kind: 'recover' }>;
  });

const pristine = (runtime: DocumentRuntime) => {
  expect(runtime.session.getState()).toMatchObject({ name: 'Untitled', edited: false });
  expect(runtime.editor.getState().document.nodes).toEqual({});
};

describe('recovery at launch', () => {
  it('never touches the store until started', async () => {
    const { recovery, runtime } = setup();
    insertArtboard(runtime.editor);
    runtime.recovery.flush();
    await Promise.resolve();
    expect(recovery.claim).not.toHaveBeenCalled();
    expect(recovery.write).not.toHaveBeenCalled();
    expect(recovery.clear).not.toHaveBeenCalled();
    expect(runtime.recovery.getPhase()).toBe('checking');
    expect(runtime.recovery.blocking()).toBe(false);
  });

  it('shows nothing without a copy, and claims once however often it starts', async () => {
    const { runtime, recovery } = setup();
    const phases: string[] = [];
    runtime.recovery.subscribe(() => phases.push(runtime.recovery.getPhase()));

    const first = runtime.recovery.start();
    expect(runtime.recovery.blocking()).toBe(true);
    await Promise.all([first, runtime.recovery.start()]);

    expect(recovery.claim).toHaveBeenCalledOnce();
    expect(runtime.dialogs.getState()).toBeNull();
    expect(runtime.recovery.getPhase()).toBe('ready');
    expect(runtime.recovery.blocking()).toBe(false);
    expect(phases).toEqual(['ready']);
    pristine(runtime);
  });

  it('asks with the name and time, takes no commands, and writes or deletes nothing meanwhile', async () => {
    const store = createRecoveryStore();
    store.leave(await copyOf());
    const { runtime, recovery, saveFile } = setup(store);
    void runtime.recovery.start();

    await expect(prompt(runtime)).resolves.toMatchObject({ name: 'Landing.bp', savedAt: 5000 });
    await runtime.run('file.save');
    runtime.recovery.flush();

    expect(saveFile).not.toHaveBeenCalled();
    expect(isEnabled('view.zoom100', readCommandState(runtime))).toBe(false);
    expect(recovery.write).not.toHaveBeenCalled();
    expect(recovery.clear).not.toHaveBeenCalled();
    expect(store.copies()).toHaveLength(1);
  });

  it.each(['restore', 'cancel'] as const)('%s installs the copy, edited, without a file', async (answer) => {
    // 'cancel' is what Escape and a dismissal come to for any dialog: it restores here.
    const store = createRecoveryStore();
    store.leave(await copyOf());
    const { runtime, saveFile } = setup(store);
    runtime.view.setViewport({ zoom: 2, panX: 10, panY: 10 });
    const started = runtime.recovery.start();

    runtime.dialogs.answer((await prompt(runtime)).id, answer);
    await started;

    expect(serialize(runtime.editor.getState().document)).toContain('Recovered');
    expect(runtime.editor.getState().canUndo).toBe(false);
    expect(runtime.session.getState()).toMatchObject({
      name: 'Landing.bp',
      handle: null,
      edited: true,
      canRevert: false,
    });
    expect(runtime.view.getState().viewport).toEqual({ zoom: 1, panX: 0, panY: 0 });
    expect(store.copies()).toHaveLength(1);

    await runtime.run('file.save');
    expect(saveFile).toHaveBeenCalledWith(
      null,
      expect.any(Function),
      expect.objectContaining({ suggestedName: 'Landing.bp' }),
    );
  });

  it('writes the restored copy over the one it came from, and a save deletes it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const store = createRecoveryStore();
    store.leave(await copyOf());
    const { runtime, saveFile } = setup(store);
    saveFile.mockResolvedValue(Object.freeze({ name: 'Landing.bp' }));
    const started = runtime.recovery.start();
    await vi.waitFor(() => expect(runtime.dialogs.getState()).not.toBeNull());
    runtime.dialogs.answer(runtime.dialogs.getState()?.id as number, 'restore');
    await started;

    await vi.advanceTimersByTimeAsync(2001);
    await vi.waitFor(() => expect(runtime.recovery.getStats().writes).toBe(1));
    expect(store.copies()).toHaveLength(1);
    expect(store.copies()[0]?.savedAt).not.toBe(5000);

    await runtime.run('file.save');
    await vi.waitFor(() => expect(store.copies()).toEqual([]));
  });

  it('discard deletes the copy and keeps the blank document', async () => {
    const store = createRecoveryStore();
    store.leave(await copyOf());
    const { runtime } = setup(store);
    const started = runtime.recovery.start();

    runtime.dialogs.answer((await prompt(runtime)).id, 'discard');
    await started;

    expect(store.copies()).toEqual([]);
    expect(runtime.recovery.getPhase()).toBe('ready');
    pristine(runtime);
  });

  it('removes a damaged copy, says so, and shows no dialog', async () => {
    const store = createRecoveryStore();
    store.leave({ bytes: new Uint8Array([1, 2, 3]), name: 'Landing.bp', savedAt: 1 });
    const { runtime } = setup(store);
    const dialogs = vi.fn<() => void>();
    runtime.dialogs.subscribe(dialogs);

    await runtime.recovery.start();

    expect(dialogs).not.toHaveBeenCalled();
    expect(store.copies()).toEqual([]);
    expect(runtime.status.getState()).toMatchObject({ message: RECOVERY.unreadable });
    expect(warn).toHaveBeenCalledWith('Blank Page: the recovery copy could not be read.', {
      code: 'not_a_bp_file',
      detail: {},
    });
    pristine(runtime);
  });

  it('keeps a copy made by a newer version, and shows nothing', async () => {
    const io = await import('@bp/io');
    const read = vi.spyOn(io, 'readBp').mockRejectedValue(new io.BpFormatError('newer_version'));
    const store = createRecoveryStore();
    store.leave(await copyOf());
    const { runtime, tab } = setup(store);

    await runtime.recovery.start();
    read.mockRestore();

    expect(runtime.dialogs.getState()).toBeNull();
    expect(runtime.status.getState()).toBeNull();
    expect(store.copies()).toHaveLength(1);
    // Released: another tab can claim it while this one is still open.
    await expect(store.window().recovery.claim()).resolves.not.toBeNull();
    tab.close();
    pristine(runtime);
  });

  it.each(['timeout', 'worker_error'] as const)(
    'keeps a copy whose read was given up on (%s), and shows nothing',
    async (aborted) => {
      const io = await import('@bp/io');
      const failure = new io.BpFormatError('read_aborted', undefined, { aborted });
      const read = vi.spyOn(io, 'readBp').mockRejectedValue(failure);
      const store = createRecoveryStore();
      store.leave(await copyOf());
      const { runtime, tab } = setup(store);

      await runtime.recovery.start();
      read.mockRestore();

      expect(runtime.dialogs.getState()).toBeNull();
      expect(runtime.status.getState()).toBeNull();
      expect(store.copies()).toHaveLength(1);
      await expect(store.window().recovery.claim()).resolves.not.toBeNull(); // released
      tab.close();
      pristine(runtime);
    },
  );

  it('shows and deletes nothing when the store cannot be read', async () => {
    const store = createRecoveryStore();
    store.leave(await copyOf());
    const { runtime, recovery } = setup(store, {
      claim: () => Promise.reject(new PlatformFsError('io', 'broken', 'UnknownError')),
    });

    await runtime.recovery.start();

    expect(runtime.recovery.getPhase()).toBe('ready');
    expect(runtime.dialogs.getState()).toBeNull();
    expect(recovery.clear).not.toHaveBeenCalled();
    expect(store.copies()).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith('Blank Page: the recovery check failed.', { code: 'io', detail: 'UnknownError' });
  });

  it('gives up on a claim that never settles after 3 s, with no dialog, and starts writing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { runtime, recovery } = setup(undefined, { claim: () => new Promise(() => {}) });
    const started = runtime.recovery.start();

    await vi.advanceTimersByTimeAsync(2999);
    expect(runtime.recovery.getPhase()).toBe('checking');
    await vi.advanceTimersByTimeAsync(1);
    await started;

    expect(runtime.recovery.getPhase()).toBe('ready');
    expect(runtime.dialogs.getState()).toBeNull();
    expect(warn).toHaveBeenCalledWith('Blank Page: the recovery check failed.', { code: 'timeout' });
    insertArtboard(runtime.editor);
    await vi.advanceTimersByTimeAsync(2001);
    await vi.waitFor(() => expect(recovery.write).toHaveBeenCalled());
  });

  it('releases a claim that resolves after the timeout, without adopting or removing it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const claimed = {
      copy: await copyOf(),
      adopt: vi.fn<() => void>(),
      remove: vi.fn<() => Promise<void>>(async () => {}),
      release: vi.fn<() => void>(),
    };
    let resolve!: (value: typeof claimed) => void;
    const { runtime } = setup(undefined, { claim: () => new Promise((r) => (resolve = r)) });
    const started = runtime.recovery.start();
    await vi.advanceTimersByTimeAsync(3000);
    await started;

    resolve(claimed);
    await vi.advanceTimersByTimeAsync(0);

    expect(claimed.release).toHaveBeenCalledOnce();
    expect(claimed.adopt).not.toHaveBeenCalled();
    expect(claimed.remove).not.toHaveBeenCalled();
    expect(runtime.dialogs.getState()).toBeNull();
    pristine(runtime);
  });

  it('logs a claim that fails after the timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let reject!: (error: unknown) => void;
    const { runtime } = setup(undefined, { claim: () => new Promise((_, r) => (reject = r)) });
    const started = runtime.recovery.start();
    await vi.advanceTimersByTimeAsync(3000);
    await started;

    reject(new PlatformFsError('io', 'broken', 'late'));
    await vi.advanceTimersByTimeAsync(0);

    expect(warn).toHaveBeenLastCalledWith('Blank Page: the recovery check failed.', { code: 'io', detail: 'late' });
  });

  it('keeps a copy that our own decoder trips over', async () => {
    const io = await import('@bp/io');
    const read = vi.spyOn(io, 'readBp').mockRejectedValue(new TypeError('a bug'));
    const store = createRecoveryStore();
    store.leave(await copyOf());
    const { runtime } = setup(store);

    await runtime.recovery.start();
    read.mockRestore();

    expect(runtime.recovery.getPhase()).toBe('ready');
    expect(runtime.status.getState()).toBeNull();
    expect(store.copies()).toHaveLength(1);
    await expect(store.window().recovery.claim()).resolves.not.toBeNull();
  });

  it('is ready, and writing, when the copy cannot be removed', async () => {
    const claimed = {
      copy: await copyOf(),
      adopt: () => {},
      remove: () => Promise.reject(new PlatformFsError('io')),
      release: () => {},
    };
    const { runtime } = setup(undefined, { claim: async () => claimed });
    const started = runtime.recovery.start();

    runtime.dialogs.answer((await prompt(runtime)).id, 'discard');
    await started;

    expect(runtime.recovery.getPhase()).toBe('ready');
    pristine(runtime);
  });

  it('closes the window at once while the prompt shows, and keeps the copy', async () => {
    const store = createRecoveryStore();
    store.leave(await copyOf());
    const { runtime, close } = setup(store);
    void runtime.recovery.start();
    await prompt(runtime);

    await runtime.closeRequested();

    expect(close).toHaveBeenCalledOnce();
    expect(store.copies()).toHaveLength(1);
  });

  it('closes at once while still checking, also if closing fails', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { runtime, close } = setup(undefined, { claim: () => new Promise(() => {}) });
    close.mockRejectedValue(new Error('no window'));
    void runtime.recovery.start();

    await runtime.closeRequested();

    expect(close).toHaveBeenCalledOnce();
    expect(error).toHaveBeenCalledWith('Blank Page: the window could not be closed.', 'no window');
    error.mockRestore();
  });

  it('shows one toast when copies cannot be written', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { runtime, recovery } = setup();
    recovery.write.mockRejectedValue(new PlatformFsError('no_space'));
    await runtime.recovery.start();

    insertArtboard(runtime.editor);
    await vi.advanceTimersByTimeAsync(2001);
    await vi.waitFor(() => expect(runtime.recovery.getStats().lastError).toBe('no_space'));
    const toast = runtime.status.getState();
    expect(toast).toMatchObject({ message: RECOVERY.writeFailed });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(runtime.status.getState()).toBe(toast);
    expect(runtime.dialogs.getState()).toBeNull();
  });
});
