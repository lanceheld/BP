import type { InvokeArgs, InvokeOptions } from '@tauri-apps/api/core';
import { describe, expect, it, vi } from 'vitest';
import { PlatformFsError, type FileHandle, type SaveFileOptions } from '../fs';
import { createTauriFs, GRANT_HEADER, type Invoke } from './fs';
import fixture from '../fs-error-codes.json';
import { createTauriPlatform } from './index';

type Handler = (cmd: string, args?: InvokeArgs, options?: InvokeOptions) => unknown;

/** An injected `invoke` whose results come from `handler`; a thrown value becomes a rejection. */
function mockInvoke(handler: Handler) {
  const spy = vi.fn<Handler>(handler);
  const invoke = ((cmd: string, args?: InvokeArgs, options?: InvokeOptions) =>
    Promise.resolve().then(() => spy(cmd, args, options))) as Invoke;
  return { invoke, spy, commands: () => spy.mock.calls.map(([cmd]) => cmd) };
}

const BP = [{ description: 'Blank Page document', extensions: ['bp'] }] as const;
const SAVE: SaveFileOptions = { suggestedName: 'Untitled.bp', accept: BP };
const GRANT = { id: 7, name: 'Landing.bp', path: '/home/u/Landing.bp' };

async function rejection(promise: Promise<unknown>): Promise<PlatformFsError> {
  const error: unknown = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PlatformFsError);
  return error as PlatformFsError;
}

describe('createTauriFs', () => {
  it('open: cancel resolves null', async () => {
    const { invoke, spy } = mockInvoke(() => null);
    const fs = createTauriFs(invoke);

    await expect(fs.openFile({ accept: BP })).resolves.toBeNull();
    expect(spy).toHaveBeenCalledExactlyOnceWith(
      'fs_open_dialog',
      { accept: [{ description: 'Blank Page document', extensions: ['bp'] }] },
      undefined,
    );
  });

  it('Save As: cancel resolves null and writes nothing', async () => {
    const { invoke, commands } = mockInvoke(() => null);
    const fs = createTauriFs(invoke);

    await expect(fs.saveFile(null, new Uint8Array([1]), SAVE)).resolves.toBeNull();
    expect(commands()).toEqual(['fs_save_dialog']);
  });

  it('Save As: dialog, then a raw-body write with the grant header; saving the handle again skips the dialog', async () => {
    const { invoke, spy, commands } = mockInvoke((cmd) => (cmd === 'fs_save_dialog' ? GRANT : null));
    const fs = createTauriFs(invoke);
    const data = new Uint8Array([0x50, 0x4b, 3, 4]);

    const handle = await fs.saveFile(null, data, SAVE);

    expect(handle).toEqual({ name: 'Landing.bp', path: '/home/u/Landing.bp' });
    expect(Object.isFrozen(handle)).toBe(true);
    expect(spy.mock.calls[0]).toEqual([
      'fs_save_dialog',
      { suggestedName: 'Untitled.bp', accept: [{ description: 'Blank Page document', extensions: ['bp'] }] },
      undefined,
    ]);
    const [cmd, body, options] = spy.mock.calls[1] ?? [];
    expect(cmd).toBe('fs_write');
    expect(body).toBe(data);
    expect(options).toEqual({ headers: { [GRANT_HEADER]: '7' } });

    const second = new Uint8Array([9]);
    await expect(fs.saveFile(handle, second, SAVE)).resolves.toBe(handle);
    expect(commands()).toEqual(['fs_save_dialog', 'fs_write', 'fs_write']);
    expect(spy.mock.calls[2]).toEqual(['fs_write', second, { headers: { 'bp-grant-id': '7' } }]);
  });

  it('open then read: the ArrayBuffer response becomes a Uint8Array', async () => {
    const bytes = new Uint8Array([1, 2, 3, 250]);
    const { invoke, spy } = mockInvoke((cmd) =>
      cmd === 'fs_open_dialog' ? { ...GRANT, id: 3 } : bytes.slice().buffer,
    );
    const fs = createTauriFs(invoke);

    const handle = await fs.openFile({ accept: BP });
    const read = await fs.readFile(handle as FileHandle);

    expect(read).toBeInstanceOf(Uint8Array);
    expect([...read]).toEqual([1, 2, 3, 250]);
    expect(spy).toHaveBeenLastCalledWith('fs_read', { id: 3 }, undefined);
  });

  it.each([
    ['a Uint8Array view', new Uint8Array([0, 1, 2, 3]).subarray(1, 3)],
    ['a number array', [1, 2]],
  ])('read also accepts %s', async (_label, response) => {
    const { invoke } = mockInvoke((cmd) => (cmd === 'fs_open_dialog' ? GRANT : response));
    const fs = createTauriFs(invoke);
    const handle = (await fs.openFile({ accept: BP })) as FileHandle;

    expect([...(await fs.readFile(handle))]).toEqual([1, 2]);
  });

  it('read rejects io when the response holds no bytes', async () => {
    const { invoke } = mockInvoke((cmd) => (cmd === 'fs_open_dialog' ? GRANT : 'nope'));
    const fs = createTauriFs(invoke);
    const handle = (await fs.openFile({ accept: BP })) as FileHandle;

    expect((await rejection(fs.readFile(handle))).code).toBe('io');
  });

  it("rebuilds PlatformFsError from Rust's { code, message, detail }", async () => {
    const rust = { code: 'no_space', message: 'Not enough disk space', detail: 'ENOSPC' };
    const { invoke } = mockInvoke((cmd) => {
      if (cmd === 'fs_save_dialog') {
        return GRANT;
      }
      throw rust;
    });
    const fs = createTauriFs(invoke);

    const error = await rejection(fs.saveFile(null, new Uint8Array([1]), SAVE));
    expect(error.code).toBe('no_space');
    expect(error.message).toBe('Not enough disk space');
    expect(error.detail).toBe('ENOSPC');
    expect(error.cause).toBe(rust);
  });

  it('a Rust error without a message falls back to the code', async () => {
    const { invoke } = mockInvoke(() => {
      throw { code: 'in_use' };
    });

    const error = await rejection(createTauriFs(invoke).openFile({ accept: BP }));

    expect(error.code).toBe('in_use');
    expect(error.message).toBe('in_use');
    expect(error.detail).toBeUndefined();
  });

  it('a failed write during Save As rejects and gives no handle', async () => {
    const { invoke, commands } = mockInvoke((cmd) => {
      if (cmd === 'fs_save_dialog') {
        return GRANT;
      }
      throw { code: 'permission_denied', message: 'Permission denied' };
    });
    const fs = createTauriFs(invoke);

    const error = await rejection(fs.saveFile(null, new Uint8Array([1]), SAVE));

    expect(error.code).toBe('permission_denied');
    expect(error.detail).toBeUndefined();
    expect(commands()).toEqual(['fs_save_dialog', 'fs_write']);
  });

  it.each([
    ['an ACL string', 'fs_write not allowed by ACL', 'fs_write not allowed by ACL'],
    ['an Error', new Error('boom'), 'boom'],
    ['an unknown code', { code: 'exploded', message: 'x' }, '[object Object]'],
  ])('any other rejection (%s) becomes io with a detail', async (_label, thrown, detail) => {
    const { invoke } = mockInvoke(() => {
      throw thrown;
    });
    const fs = createTauriFs(invoke);

    const error = await rejection(fs.openFile({ accept: BP }));

    expect(error.code).toBe('io');
    expect(error.message).toBe('fs_open_dialog failed');
    expect(error.detail).toBe(detail);
    expect(error.cause).toBe(thrown);
  });

  it('a foreign handle is not_granted without calling invoke', async () => {
    const { invoke, spy } = mockInvoke(() => null);
    const fs = createTauriFs(invoke);
    const foreign: FileHandle = Object.freeze({ name: 'Landing.bp', path: '/home/u/Landing.bp' });

    expect((await rejection(fs.readFile(foreign))).code).toBe('not_granted');
    expect((await rejection(fs.saveFile(foreign, new Uint8Array([1]), SAVE))).code).toBe('not_granted');
    expect(spy).not.toHaveBeenCalled();
  });

  it('never saves by download', async () => {
    const fs = createTauriFs(mockInvoke(() => GRANT).invoke);

    expect(fs.savesByDownload(null)).toBe(false);
    expect(fs.savesByDownload(await fs.openFile({ accept: BP }))).toBe(false);
  });

  it('handles are shared by adapters in one module, so a recreated platform keeps them', async () => {
    const first = mockInvoke(() => GRANT);
    const handle = (await createTauriFs(first.invoke).openFile({ accept: BP })) as FileHandle;
    const second = mockInvoke(() => null);

    await createTauriFs(second.invoke).saveFile(handle, new Uint8Array([1]), SAVE);

    expect(second.spy).toHaveBeenCalledWith('fs_write', new Uint8Array([1]), { headers: { 'bp-grant-id': '7' } });
  });
});

describe('createTauriFs: lazy save data', () => {
  it('Save As cancel never calls the data function', async () => {
    const { invoke, commands } = mockInvoke(() => null);
    const data = vi.fn<() => Promise<Uint8Array>>(async () => new Uint8Array([1]));

    await expect(createTauriFs(invoke).saveFile(null, data, SAVE)).resolves.toBeNull();

    expect(data).not.toHaveBeenCalled();
    expect(commands()).toEqual(['fs_save_dialog']);
  });

  it('calls the data function only after the dialog, and writes what it returns', async () => {
    const events: string[] = [];
    const { invoke } = mockInvoke((cmd) => {
      events.push(cmd);
      return cmd === 'fs_save_dialog' ? GRANT : null;
    });
    const bytes = new Uint8Array([7, 8]);
    const data = vi.fn<() => Promise<Uint8Array>>(async () => {
      events.push('data()');
      return bytes;
    });
    const fs = createTauriFs(invoke);

    const handle = await fs.saveFile(null, data, SAVE);
    await fs.saveFile(handle, data, SAVE);

    expect(events).toEqual(['fs_save_dialog', 'data()', 'fs_write', 'data()', 'fs_write']);
  });

  it('a rejecting data function rejects saveFile with its own error and writes nothing', async () => {
    const { invoke, commands } = mockInvoke((cmd) => (cmd.endsWith('_dialog') ? GRANT : null));
    const fs = createTauriFs(invoke);
    const failure = new Error('serialize failed');
    const data = () => Promise.reject(failure);

    await expect(fs.saveFile(null, data, SAVE)).rejects.toBe(failure);
    expect(commands()).toEqual(['fs_save_dialog']);

    const handle = (await fs.openFile({ accept: BP })) as FileHandle;
    await expect(fs.saveFile(handle, data, SAVE)).rejects.toBe(failure);
    expect(commands()).toEqual(['fs_save_dialog', 'fs_open_dialog']);
  });

  it('a foreign handle is rejected before the data function runs', async () => {
    const { invoke } = mockInvoke(() => null);
    const data = vi.fn<() => Promise<Uint8Array>>(async () => new Uint8Array());

    const error = await rejection(createTauriFs(invoke).saveFile({ name: 'x.bp' }, data, SAVE));

    expect(error.code).toBe('not_granted');
    expect(data).not.toHaveBeenCalled();
  });
});

describe('createTauriFs: every error code survives the IPC rebuild', () => {
  it.each(fixture.shared.concat(fixture.tsOnly as string[]))('%s', async (code) => {
    const { invoke } = mockInvoke(() => {
      throw { code, message: `msg ${code}`, detail: `detail ${code}` };
    });

    const error = await rejection(createTauriFs(invoke).openFile({ accept: BP }));

    expect(error.code).toBe(code);
    expect(error.message).toBe(`msg ${code}`);
    expect(error.detail).toBe(`detail ${code}`);
  });

  it.each([
    ['a string', 'boom', 'boom'],
    ['a number', 42, '42'],
    ['null', null, 'null'],
    ['undefined', undefined, 'undefined'],
    ['an Error', new TypeError('bad'), 'bad'],
  ])('a non-object rejection (%s) is wrapped as io, never thrown raw', async (_label, thrown, detail) => {
    const { invoke } = mockInvoke(() => {
      throw thrown;
    });

    const error = await rejection(createTauriFs(invoke).readFile((await openAny()) as FileHandle));

    expect(error.code).toBe('io');
    expect(error.detail).toBe(detail);
  });
});

/** A handle from a separate adapter instance (handles are shared within the module). */
async function openAny(): Promise<FileHandle | null> {
  return createTauriFs(mockInvoke(() => GRANT).invoke).openFile({ accept: BP });
}

describe('createTauriPlatform', () => {
  it('is the tauri kind with the Tauri fs', async () => {
    const { invoke, spy } = mockInvoke(() => null);
    const platform = createTauriPlatform(invoke);

    expect(platform.kind).toBe('tauri');
    await expect(platform.fs.openFile({ accept: BP })).resolves.toBeNull();
    expect(spy).toHaveBeenCalledOnce();
  });
});
