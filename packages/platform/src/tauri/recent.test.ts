import { describe, expect, it } from 'vitest';
import type { FileHandle } from '../fs';
import { createTauriFs, type Invoke } from './fs';
import { createTauriPlatform } from './index';
import { createTauriRecent } from './recent';

interface Call {
  readonly cmd: string;
  readonly args: unknown;
}

/** A mocked `invoke`: each command answers from `answers`, which may throw. */
function mockInvoke(answers: Record<string, (args: unknown) => unknown> = {}) {
  const calls: Call[] = [];
  const invoke = (async (cmd: string, args?: unknown) => {
    calls.push({ cmd, args });
    const answer = answers[cmd];
    return answer ? await answer(args) : null;
  }) as Invoke;
  return { calls, invoke };
}

const entry = (id: string, name = `${id}.bp`, openedAt = 5) => ({
  id,
  name,
  location: '/Users/me/Documents',
  openedAt,
});

const RLO = String.fromCodePoint(0x202e);

describe('desktop recent files', () => {
  it('is supported and wired into the platform with the same invoke', async () => {
    const { invoke, calls } = mockInvoke({ recent_list: () => [entry('a-1')] });
    const { recent } = createTauriPlatform(invoke);

    expect(recent.supported).toBe(true);
    await expect(recent.list()).resolves.toEqual([entry('a-1')]);
    expect(calls).toEqual([{ cmd: 'recent_list', args: undefined }]);
  });

  it('gives a frozen list of frozen entries, in the order Rust gave', async () => {
    const { invoke } = mockInvoke({ recent_list: () => [entry('b-2', 'B.bp', 9), entry('a-1', 'A.bp', 5)] });

    const list = await createTauriRecent(invoke).list();

    expect(list.map((e) => e.name)).toEqual(['B.bp', 'A.bp']);
    expect(list[0]).toEqual({ id: 'b-2', name: 'B.bp', location: '/Users/me/Documents', openedAt: 9 });
    expect(Object.isFrozen(list)).toBe(true);
    expect(Object.isFrozen(list[0])).toBe(true);
  });

  it('drops hostile entries and cleans names', async () => {
    const { invoke } = mockInvoke({
      recent_list: () => [
        entry('ok-1', `Land${RLO}ing.bp`), // bidi override: cleaned
        entry('long-1', `${'a'.repeat(10_000)}.bp`), // 10 kB name: dropped
        entry('bad id'), // not the id pattern: dropped
        entry('../x'),
        entry('a'.repeat(65)),
        { ...entry('nan-1'), openedAt: Number.NaN },
        { ...entry('inf-1'), openedAt: Number.POSITIVE_INFINITY },
        { ...entry('date-1'), openedAt: 8.64e15 + 1 }, // past what a Date holds
        { ...entry('time-1'), openedAt: '5' },
        { ...entry('loc-1'), location: 7 },
        { ...entry('loc-2'), location: '/'.repeat(4097) },
        { id: 'missing-1', name: 'M.bp', openedAt: 5 }, // no location
        { ...entry('name-1'), name: null },
        entry('ok-1', 'Duplicate.bp'), // a second ok-1: dropped
        null,
        'ok-2',
        entry('blank-1', `${RLO}.bp`), // nothing visible left
      ],
    });

    const list = await createTauriRecent(invoke).list();

    expect(list).toEqual([
      { id: 'ok-1', name: 'Landing.bp', location: '/Users/me/Documents', openedAt: 5 },
      { id: 'blank-1', name: 'Untitled.bp', location: '/Users/me/Documents', openedAt: 5 },
    ]);
  });

  it('rejects io when Rust returns no list', async () => {
    const { invoke } = mockInvoke({ recent_list: () => ({ entries: [] }) });

    await expect(createTauriRecent(invoke).list()).rejects.toMatchObject({ code: 'io' });
  });

  it('rebuilds errors from Rust', async () => {
    const { invoke } = mockInvoke({
      recent_list: () => {
        throw { code: 'permission_denied', message: 'Permission denied', detail: 'EACCES' };
      },
    });

    await expect(createTauriRecent(invoke).list()).rejects.toMatchObject({
      code: 'permission_denied',
      detail: 'EACCES',
    });
  });

  it('adds a handle by its grant id, never by path', async () => {
    const { invoke, calls } = mockInvoke({
      fs_open_dialog: () => ({ id: 7, name: 'A.bp', path: '/Users/me/A.bp' }),
      recent_add: () => [entry('a-1', 'A.bp')],
    });
    const fs = createTauriFs(invoke);
    const handle = (await fs.openFile({ accept: [] })) as FileHandle;

    const list = await createTauriRecent(invoke).add(handle);

    expect(list.map((e) => e.id)).toEqual(['a-1']);
    expect(calls.at(-1)).toEqual({ cmd: 'recent_add', args: { grantId: 7 } });
  });

  it('rejects unsupported when Rust cannot record the file, so no other entry looks like it (#205)', async () => {
    const { invoke } = mockInvoke({
      fs_open_dialog: () => ({ id: 8, name: 'Odd.bp', path: '/Users/me/Odd.bp' }),
      recent_add: () => {
        throw { code: 'unsupported', message: 'Not supported', detail: "this file can't be kept" };
      },
    });
    const handle = (await createTauriFs(invoke).openFile({ accept: [] })) as FileHandle;

    await expect(createTauriRecent(invoke).add(handle)).rejects.toMatchObject({ code: 'unsupported' });
  });

  it('ignores a handle it did not make, and gives the current list', async () => {
    const { invoke, calls } = mockInvoke({ recent_list: () => [entry('a-1')] });

    const list = await createTauriRecent(invoke).add({ name: 'A.bp', path: '/tmp/A.bp' });

    expect(list.map((e) => e.id)).toEqual(['a-1']);
    expect(calls.map((c) => c.cmd)).toEqual(['recent_list']);
  });

  it('opens an entry as a new grant that fs reads and writes', async () => {
    const { invoke, calls } = mockInvoke({
      recent_open: () => ({ id: 12, name: 'A.bp', path: '/Users/me/A.bp' }),
      fs_read: () => new Uint8Array([1, 2]).buffer,
    });
    const fs = createTauriFs(invoke);

    const handle = (await createTauriRecent(invoke).open('a-1')) as FileHandle;

    expect(handle).toEqual({ name: 'A.bp', path: '/Users/me/A.bp' });
    await expect(fs.readFile(handle)).resolves.toEqual(new Uint8Array([1, 2]));
    await fs.saveFile(handle, new Uint8Array([3]), { suggestedName: 'A.bp', accept: [] });
    expect(calls.map((c) => [c.cmd, c.args])).toEqual([
      ['recent_open', { id: 'a-1' }],
      ['fs_read', { id: 12 }],
      ['fs_write', new Uint8Array([3])],
    ]);
  });

  it('refuses a malformed id without calling Rust, and passes on Rust’s not_found', async () => {
    const { invoke, calls } = mockInvoke({
      recent_open: () => {
        throw { code: 'not_found', message: 'File or folder not found' };
      },
    });
    const recent = createTauriRecent(invoke);

    for (const id of ['', 'a b', '../recent.txt', 'a'.repeat(65)]) {
      await expect(recent.open(id)).rejects.toMatchObject({ code: 'not_found' });
    }
    expect(calls).toEqual([]);
    await expect(recent.open('gone-1')).rejects.toMatchObject({ code: 'not_found' });
  });

  it('rejects io when recent_open returns something that is not a grant', async () => {
    for (const answer of [null, { id: '12', name: 'A.bp', path: '/A.bp' }, { id: 1.5, name: 'A.bp', path: '/A.bp' }]) {
      const { invoke } = mockInvoke({ recent_open: () => answer });
      await expect(createTauriRecent(invoke).open('a-1')).rejects.toMatchObject({ code: 'io' });
    }
  });

  it('removes and clears through Rust', async () => {
    const { invoke, calls } = mockInvoke({ recent_remove: () => [entry('b-2')] });
    const recent = createTauriRecent(invoke);

    await expect(recent.remove('a-1')).resolves.toEqual([entry('b-2')]);
    await expect(recent.clear()).resolves.toBeUndefined();
    expect(calls).toEqual([
      { cmd: 'recent_remove', args: { id: 'a-1' } },
      { cmd: 'recent_clear', args: undefined },
    ]);
  });
});
