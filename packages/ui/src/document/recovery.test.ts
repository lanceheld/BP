// Snapshot scheduling (ADR 0021 §6), on fake timers, over the real editor and session.
import { CommandRegistry, coreCommands, createEditor } from '@bp/commands';
import { readBp, sha256Hex, writeBp } from '@bp/io';
import { createDocument, serialize, type BpDocument } from '@bp/model';
import { PlatformFsError, type FileHandle, type PlatformRecovery, type RecoveryCopy } from '@bp/platform';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { insertArtboard } from '../testing/insert-artboard';
import { createRecoveryScheduler } from './recovery';
import { createDocumentSession } from './session';

const warn = vi.spyOn(console, 'warn');

beforeEach(() => {
  vi.useFakeTimers();
  warn.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (warn.mock.calls.flat().some((arg) => arg instanceof Error)) {
    throw new Error('an error object was logged: consoles print its `cause`');
  }
});

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** The copy's "bytes" in these tests are the document's JSON, so a write is immediate. */
const jsonCodec = async (document: BpDocument) => new TextEncoder().encode(serialize(document));

interface SetupOptions {
  codec?: { write: typeof writeBp };
  document?: BpDocument;
  clock?: () => number;
}

function setup({ codec = { write: jsonCodec }, document = createDocument(), clock }: SetupOptions = {}) {
  const registry = new CommandRegistry();
  registry.register(...coreCommands);
  const editor = createEditor({ document, registry, validate: 'every' });
  const landing: FileHandle = Object.freeze({ name: 'Landing.bp' });
  const fs = {
    openFile: vi.fn<() => Promise<FileHandle | null>>(async () => landing),
    saveFile: vi.fn<(handle: FileHandle | null) => Promise<FileHandle | null>>(async (handle) => handle ?? landing),
    readFile: vi.fn<() => Promise<Uint8Array>>(async () => writeBp(createDocument(), new Map())),
    savesByDownload: () => false,
  };
  const prompts = {
    unsavedChanges: vi.fn<() => Promise<'discard'>>(async () => 'discard'),
    confirmRevert: vi.fn<() => Promise<boolean>>(async () => true),
  };
  const session = createDocumentSession({ editor, fs, prompts, codec: { read: readBp, write: jsonCodec } });
  const recovery = {
    claim: vi.fn<PlatformRecovery['claim']>(async () => null),
    write: vi.fn<PlatformRecovery['write']>(async () => {}),
    clear: vi.fn<PlatformRecovery['clear']>(async () => {}),
  };
  const onFailure = vi.fn<() => void>();
  const now = () => 1234;
  const scheduler = createRecoveryScheduler({ editor, session, recovery, codec, now, clock, onFailure });
  let boards = 0;
  const edit = () => insertArtboard(editor, `board-${++boards}`);
  const copy = (index = -1) => recovery.write.mock.calls.at(index)?.[0] as RecoveryCopy;
  const text = (index = -1) => new TextDecoder().decode(copy(index).bytes);
  return { editor, session, fs, recovery, scheduler, onFailure, edit, copy, text };
}

/** Advances the clock, and lets what it starts finish. */
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);
/** Past the debounce and the idle wait that follows it. */
const DEBOUNCED = 2001;

describe('snapshot scheduling', () => {
  it('writes nothing while the document is clean', async () => {
    const { scheduler, recovery } = setup();
    scheduler.start();
    await pass(60_000);
    scheduler.flush();
    expect(recovery.write).not.toHaveBeenCalled();
    expect(recovery.clear).not.toHaveBeenCalled();
  });

  it('writes nothing before start()', async () => {
    const { scheduler, recovery, edit } = setup();
    edit();
    scheduler.flush();
    await pass(60_000);
    expect(recovery.write).not.toHaveBeenCalled();
  });

  it('writes once, 2 s after an edit, with the name and the time', async () => {
    const { scheduler, recovery, edit, copy, editor, text } = setup();
    scheduler.start();
    edit();
    await pass(1999);
    expect(recovery.write).not.toHaveBeenCalled();
    await pass(2);
    expect(recovery.write).toHaveBeenCalledOnce();
    expect(copy()).toMatchObject({ name: null, savedAt: 1234 });
    expect(text()).toBe(serialize(editor.getState().document));
    expect(scheduler.getState()).toEqual({ writes: 1, lastError: null });

    await pass(60_000); // the same document isn't written twice
    scheduler.flush();
    expect(recovery.write).toHaveBeenCalledOnce();
  });

  it('starts the quiet time again with each change', async () => {
    const { scheduler, recovery, edit } = setup();
    scheduler.start();
    edit();
    await pass(1500);
    edit();
    await pass(1500);
    expect(recovery.write).not.toHaveBeenCalled();
    await pass(501);
    expect(recovery.write).toHaveBeenCalledOnce();
  });

  it('writes after 10 s of editing that never pauses', async () => {
    const { scheduler, recovery, edit } = setup();
    scheduler.start();
    for (let elapsed = 0; elapsed < 9500; elapsed += 500) {
      edit();
      await pass(500);
    }
    expect(recovery.write).not.toHaveBeenCalled();
    await pass(501);
    expect(recovery.write).toHaveBeenCalledOnce();
  });

  it('waits for an open gesture to end, also past the 10 s, and excludes it from a flush', async () => {
    const { scheduler, recovery, edit, editor, text } = setup();
    scheduler.start();
    edit();
    const committed = serialize(editor.getState().document);
    editor.beginGesture();
    edit();
    await pass(30_000);
    expect(recovery.write).not.toHaveBeenCalled();

    scheduler.flush();
    await pass(0);
    expect(text()).toBe(committed);

    editor.endGesture();
    await pass(DEBOUNCED);
    expect(recovery.write).toHaveBeenCalledTimes(2);
    expect(text()).toBe(serialize(editor.getState().document));
  });

  it('writes a due snapshot as soon as the gesture ends', async () => {
    const { scheduler, recovery, edit, editor } = setup();
    scheduler.start();
    edit();
    editor.beginGesture();
    await pass(15_000);
    editor.endGesture();
    await pass(1);
    expect(recovery.write).toHaveBeenCalledOnce();
  });

  it('writes in idle time where the browser has it', async () => {
    const idle: (() => void)[] = [];
    const request = vi.fn<(run: () => void, options: unknown) => number>((run) => idle.push(run));
    vi.stubGlobal('requestIdleCallback', request);
    vi.stubGlobal('cancelIdleCallback', vi.fn<() => void>());
    const { scheduler, recovery, edit } = setup();
    scheduler.start();
    edit();
    await pass(2000);
    expect(request).toHaveBeenCalledWith(expect.any(Function), { timeout: 1000 });
    expect(recovery.write).not.toHaveBeenCalled();
    idle[0]?.();
    await pass(0);
    expect(recovery.write).toHaveBeenCalledOnce();
  });

  it('writes the .bp file of the save point, with its resources', async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
    const id = await sha256Hex(bytes);
    const document = createDocument();
    document.resources = { [id]: { id, kind: 'image', mime: 'image/png', byteLength: bytes.length } };
    const resources = new Map([[id, bytes]]);
    const { scheduler, recovery, session, editor, edit, copy } = setup({ codec: { write: writeBp } });
    await session.restore({ document, resources, migratedFrom: null } as never, 'Art.bp');
    scheduler.start();
    edit();
    await pass(DEBOUNCED);
    vi.useRealTimers(); // the zip and hashes are real asynchronous work
    await vi.waitFor(() => expect(recovery.write).toHaveBeenCalled());

    const read = await readBp(copy().bytes);
    expect(serialize(read.document)).toBe(serialize(editor.getState().document));
    expect(read.resources).toEqual(resources);
    expect(copy().name).toBe('Art.bp');
  });

  it('writes again after a change that arrived during a write', async () => {
    const { scheduler, recovery, edit, editor, text } = setup();
    const slow = deferred();
    recovery.write.mockImplementationOnce(() => slow.promise);
    scheduler.start();
    edit();
    await pass(DEBOUNCED);
    edit();
    await pass(30_000);
    expect(recovery.write).toHaveBeenCalledOnce(); // one at a time

    slow.resolve();
    await pass(DEBOUNCED);
    expect(recovery.write).toHaveBeenCalledTimes(2);
    expect(text()).toBe(serialize(editor.getState().document));
  });

  it.each<[string, (t: ReturnType<typeof setup>) => Promise<unknown> | void]>([
    ['a save', ({ session }) => session.save()],
    ['New with Don’t save', ({ session }) => session.newDocument()],
    ['Open with Don’t save', ({ session }) => session.open()],
    ['Close with Don’t save', ({ session }) => session.close()],
    ['Undo back to the saved state', ({ editor }) => void editor.undo()],
  ])('deletes the copy after %s', async (_what, act) => {
    const t = setup();
    t.scheduler.start();
    t.edit();
    await pass(DEBOUNCED);
    expect(t.recovery.clear).not.toHaveBeenCalled();

    await act(t);
    await pass(60_000);

    expect(t.recovery.clear).toHaveBeenCalledOnce();
    expect(t.recovery.write).toHaveBeenCalledOnce();
  });

  it('deletes the copy after Revert', async () => {
    const t = setup();
    await t.session.open();
    t.scheduler.start();
    t.edit();
    await pass(DEBOUNCED);
    await t.session.revert();
    await pass(0);
    expect(t.recovery.clear).toHaveBeenCalledOnce();
  });

  it('writes nothing for a save that comes before the write is due', async () => {
    const { scheduler, recovery, edit, session } = setup();
    scheduler.start();
    edit();
    await session.save();
    await pass(60_000);
    expect(recovery.write).not.toHaveBeenCalled();
  });

  it('deletes after a write in flight, so that none is left', async () => {
    const { scheduler, recovery, edit, session } = setup();
    const slow = deferred();
    const calls: string[] = [];
    recovery.write.mockImplementation(async () => {
      await slow.promise;
      calls.push('write');
    });
    recovery.clear.mockImplementation(async () => void calls.push('clear'));
    scheduler.start();
    edit();
    await pass(DEBOUNCED);

    await session.save();
    expect(recovery.clear).not.toHaveBeenCalled();
    slow.resolve();
    await pass(60_000);

    expect(calls).toEqual(['write', 'clear']);
  });

  it('drops a snapshot still being made when the document is saved', async () => {
    const slow = deferred<Uint8Array>();
    const { scheduler, recovery, edit, session } = setup({ codec: { write: () => slow.promise } });
    scheduler.start();
    edit();
    await pass(DEBOUNCED);
    await session.save();
    slow.resolve(new Uint8Array(1));
    await pass(60_000);
    expect(recovery.write).not.toHaveBeenCalled();
    expect(recovery.clear).toHaveBeenCalledOnce();
  });

  it('keeps the copy of an edit made during a save, under the new name', async () => {
    const { scheduler, recovery, edit, session, fs, copy } = setup();
    const slow = deferred<FileHandle>();
    fs.saveFile.mockImplementationOnce(() => slow.promise);
    scheduler.start();
    edit();
    const saving = session.save();
    edit();
    slow.resolve(Object.freeze({ name: 'New.bp' }));
    await saving;
    await pass(DEBOUNCED);

    expect(recovery.clear).not.toHaveBeenCalled();
    expect(copy().name).toBe('New.bp');
  });

  it('leaves a copy from before start() alone while the document is clean', async () => {
    const { scheduler, recovery } = setup();
    scheduler.start();
    scheduler.start();
    await pass(60_000);
    expect(recovery.clear).not.toHaveBeenCalled();
  });

  it('retries a failed write after 10 s, not per edit, and reports only the first failure', async () => {
    const { scheduler, recovery, edit, onFailure } = setup();
    const full = new PlatformFsError('no_space', 'full', 'QuotaExceededError', { cause: new Error('secret') });
    recovery.write.mockRejectedValue(full);
    scheduler.start();
    edit();
    await pass(DEBOUNCED);
    expect(scheduler.getState()).toEqual({ writes: 0, lastError: 'no_space' });

    edit();
    await pass(5000);
    edit();
    scheduler.flush();
    await pass(4900);
    expect(recovery.write).toHaveBeenCalledOnce();
    await pass(200);
    expect(recovery.write).toHaveBeenCalledTimes(2);

    expect(onFailure).toHaveBeenCalledOnce();
    expect(warn.mock.calls).toEqual([
      ['Blank Page: recovery copy failed.', { code: 'no_space', detail: 'QuotaExceededError' }],
    ]);

    recovery.write.mockResolvedValue();
    await pass(10_000);
    expect(scheduler.getState()).toEqual({ writes: 1, lastError: null });
  });

  it('warns once per code, and survives a codec that fails', async () => {
    const write = vi.fn<typeof writeBp>().mockRejectedValue(new TypeError('document content'));
    const { scheduler, edit, recovery, onFailure } = setup({ codec: { write } });
    scheduler.start();
    edit();
    await pass(DEBOUNCED);
    await pass(10_001);
    expect(write).toHaveBeenCalledTimes(2);
    expect(recovery.write).not.toHaveBeenCalled();
    expect(onFailure).toHaveBeenCalledOnce();
    expect(warn.mock.calls).toEqual([
      ['Blank Page: recovery copy failed.', { code: 'unexpected', detail: 'TypeError' }],
    ]);
  });

  it('only warns when the copy cannot be deleted', async () => {
    const { scheduler, recovery, edit, session, onFailure } = setup();
    recovery.clear.mockRejectedValue(new PlatformFsError('io'));
    scheduler.start();
    edit();
    await session.save();
    await pass(0);
    expect(warn).toHaveBeenCalledOnce();
    expect(onFailure).not.toHaveBeenCalled();
  });

  it('flush() writes at once what is not in the copy yet', async () => {
    const { scheduler, recovery, edit } = setup();
    scheduler.start();
    edit();
    scheduler.flush();
    await pass(0);
    expect(recovery.write).toHaveBeenCalledOnce();
    await pass(60_000);
    expect(recovery.write).toHaveBeenCalledOnce();
  });
});

describe('schedule by measured cost', () => {
  /** A codec whose encode moves the injected clock forward by `cost` ms. */
  function costed(cost: number) {
    const timed = { cost, time: 0 };
    const write = vi.fn<typeof writeBp>(async (document) => {
      timed.time += timed.cost;
      return jsonCodec(document);
    });
    const t = setup({ codec: { write }, clock: () => timed.time });
    t.scheduler.start();
    return { ...t, timed, write };
  }

  /** The first write uses the defaults, and measures the cost. */
  async function measured(cost: number) {
    const t = costed(cost);
    t.edit();
    await pass(DEBOUNCED);
    expect(t.write).toHaveBeenCalledOnce();
    return t;
  }

  it.each([
    [50, 2000],
    [51, 2000], // 20 x 51 is under the floor
    [400, 8000],
    [5000, 30_000],
  ])('after a %d ms encode, writes after %d ms of quiet', async (cost, quiet) => {
    const t = await measured(cost);
    t.edit();
    await pass(quiet - 1);
    expect(t.write).toHaveBeenCalledOnce();
    await pass(2);
    expect(t.write).toHaveBeenCalledTimes(2);
  });

  it.each([
    [400, 40_000],
    [5000, 120_000],
  ])('after a %d ms encode, continuous editing is written at %d ms', async (cost, maxWait) => {
    const t = await measured(cost);
    for (let elapsed = 0; elapsed < maxWait - 500; elapsed += 500) {
      t.edit();
      await pass(500);
    }
    expect(t.write).toHaveBeenCalledOnce();
    await pass(501);
    expect(t.write).toHaveBeenCalledTimes(2);
  });

  it('returns to 2 s and 10 s once the cost drops', async () => {
    const t = await measured(400);
    t.timed.cost = 10;
    t.edit();
    await pass(8001);
    expect(t.write).toHaveBeenCalledTimes(2);

    t.edit();
    await pass(DEBOUNCED);
    expect(t.write).toHaveBeenCalledTimes(3);
    for (let elapsed = 0; elapsed < 10_000; elapsed += 500) {
      t.edit();
      await pass(500);
    }
    await pass(1);
    expect(t.write).toHaveBeenCalledTimes(4);
  });

  it('retries a failed write after at least the max wait', async () => {
    const t = costed(400);
    t.recovery.write.mockRejectedValueOnce(new PlatformFsError('io'));
    t.edit();
    await pass(DEBOUNCED);
    await pass(39_900);
    expect(t.recovery.write).toHaveBeenCalledOnce();
    await pass(200);
    expect(t.recovery.write).toHaveBeenCalledTimes(2);
  });

  it('flush() does not wait, whatever the cost', async () => {
    const t = await measured(5000);
    t.edit();
    t.scheduler.flush();
    await pass(0);
    expect(t.write).toHaveBeenCalledTimes(2);
  });
});
