import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_FILE_BYTES, PlatformFsError } from '../fs';
import type { RecoveryCopy } from '../recovery';
import type { Invoke } from './fs';
import { createTauriPlatform } from './index';
import { createTauriRecovery } from './recovery';

interface Call {
  readonly cmd: string;
  readonly args: unknown;
  readonly options: unknown;
}

const dto = { name: 'Landing.bp', savedAt: 5, byteLength: 3 };
const bytes = () => new Uint8Array([80, 75, 3]).buffer;

/** A mocked `invoke`: each command answers from `answers`, which may return a promise or throw. */
function mockInvoke(answers: Record<string, (args: unknown) => unknown> = {}) {
  const calls: Call[] = [];
  const invoke = (async (cmd: string, args?: unknown, options?: unknown) => {
    calls.push({ cmd, args, options });
    const answer = answers[cmd];
    return answer ? await answer(args) : null;
  }) as Invoke;
  return { calls, invoke, names: () => calls.map((call) => call.cmd) };
}

const withCopy = (claim: unknown = dto, read: () => unknown = bytes) =>
  mockInvoke({ recovery_claim: () => claim, recovery_claimed_read: read });

const copy = (name: string | null, savedAt = 7): RecoveryCopy => ({ bytes: new Uint8Array([1, 2]), name, savedAt });

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

afterEach(() => {
  vi.restoreAllMocks();
});

describe('desktop recovery', () => {
  it('gives null when there is no copy', async () => {
    const { invoke, names } = mockInvoke();

    await expect(createTauriRecovery(invoke).claim()).resolves.toBeNull();

    expect(names()).toEqual(['recovery_claim']);
  });

  it('gives a frozen claim with the bytes and the cleaned name', async () => {
    const { invoke, names } = withCopy({ ...dto, name: `Land${String.fromCodePoint(0x202e)}ing.bp` });

    const claimed = await createTauriRecovery(invoke).claim();

    expect(claimed?.copy).toEqual({ bytes: new Uint8Array([80, 75, 3]), name: 'Landing.bp', savedAt: 5 });
    expect(Object.isFrozen(claimed)).toBe(true);
    expect(Object.isFrozen(claimed?.copy)).toBe(true);
    expect(names()).toEqual(['recovery_claim', 'recovery_claimed_read']);
  });

  it.each(['adopt', 'remove', 'release'] as const)('%s settles the claim', async (action) => {
    const { invoke, calls } = withCopy();
    const claimed = await createTauriRecovery(invoke).claim();

    await claimed?.[action]();
    await settled();

    expect(calls.at(-1)).toMatchObject({ cmd: 'recovery_settle', args: { action } });
  });

  it('sends a slow adopt before the next write and clear', async () => {
    let finish = () => {};
    const { invoke, names } = mockInvoke({
      recovery_claim: () => dto,
      recovery_claimed_read: bytes,
      recovery_settle: () => new Promise<void>((resolve) => (finish = resolve)),
    });
    const recovery = createTauriRecovery(invoke);
    (await recovery.claim())?.adopt();

    const written = recovery.write(copy(null));
    const cleared = recovery.clear();
    await settled();
    expect(names().at(-1)).toBe('recovery_settle');
    finish();
    await Promise.all([written, cleared]);

    expect(names().slice(-3)).toEqual(['recovery_settle', 'recovery_write', 'recovery_clear']);
  });

  it('keeps the queue going after a failed call', async () => {
    let failures = 1;
    const { invoke } = mockInvoke({
      recovery_write: () => {
        if (failures-- > 0) {
          throw { code: 'no_space', message: 'Not enough disk space', detail: 'ENOSPC' };
        }
        return null;
      },
    });
    const recovery = createTauriRecovery(invoke);

    await expect(recovery.write(copy(null))).rejects.toMatchObject({ code: 'no_space', detail: 'ENOSPC' });
    await expect(recovery.write(copy(null))).resolves.toBeUndefined();
  });

  it('writes the raw bytes with the time and the percent-encoded, cleaned name', async () => {
    const { invoke, calls } = mockInvoke();
    const written = copy(`Café / 100%${String.fromCodePoint(0x202e)}${String.fromCharCode(0xd800)}.bp`, 7.9);

    await createTauriRecovery(invoke).write(written);

    expect(calls).toEqual([
      {
        cmd: 'recovery_write',
        args: written.bytes,
        options: {
          headers: { 'bp-recovery-saved-at': '7', 'bp-recovery-name': 'Caf%C3%A9%20%20100%25.bp' },
        },
      },
    ]);
    expect(calls[0]?.args).toBe(written.bytes);
  });

  it.each([null, '..'])('sends no name header for the name %j', async (name) => {
    const { invoke, calls } = mockInvoke();

    await createTauriRecovery(invoke).write(copy(name));

    expect(calls[0]?.options).toEqual({ headers: { 'bp-recovery-saved-at': '7' } });
  });

  it('refuses bytes over the file limit before invoke', async () => {
    const { invoke, calls } = mockInvoke();
    const huge = { byteLength: MAX_FILE_BYTES + 1 } as Uint8Array;

    await expect(createTauriRecovery(invoke).write({ ...copy(null), bytes: huge })).rejects.toMatchObject({
      code: 'too_large',
    });
    expect(calls).toEqual([]);
  });

  it('turns Rust errors into PlatformFsError with their code, and anything else into io', async () => {
    const { invoke } = mockInvoke({
      recovery_claim: () => {
        throw { code: 'not_found', message: 'File or folder not found' };
      },
      recovery_clear: () => {
        throw new Error('command not found');
      },
    });
    const recovery = createTauriRecovery(invoke);

    await expect(recovery.claim()).rejects.toBeInstanceOf(PlatformFsError);
    await expect(recovery.claim()).rejects.toMatchObject({ code: 'not_found' });
    await expect(recovery.clear()).rejects.toMatchObject({ code: 'io', detail: 'command not found' });
  });

  it('rejects remove when Rust fails, and only warns for adopt and release', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { invoke } = mockInvoke({
      recovery_claim: () => dto,
      recovery_claimed_read: bytes,
      recovery_settle: () => {
        throw { code: 'io', message: 'File operation failed', detail: 'broken' };
      },
    });
    const claimed = await createTauriRecovery(invoke).claim();

    expect(() => claimed?.adopt()).not.toThrow();
    expect(() => claimed?.release()).not.toThrow();
    await expect(claimed?.remove()).rejects.toMatchObject({ code: 'io' });
    await settled();

    expect(warn.mock.calls).toEqual(
      Array.from({ length: 2 }, () => ['Blank Page: recovery copy failed.', { code: 'io', detail: 'broken' }]),
    );
  });

  it.each<[string, unknown]>([
    ['not an object', 'copy'],
    ['a name that is not text', { ...dto, name: 5 }],
    ['a time no date holds', { ...dto, savedAt: 1e20 }],
    ['a time that is not a number', { ...dto, savedAt: '5' }],
    ['a length over the limit', { ...dto, byteLength: MAX_FILE_BYTES + 1 }],
    ['a length that is not a whole number', { ...dto, byteLength: 0.5 }],
  ])('removes a claim with %s and gives null', async (_what, claim) => {
    const { invoke, calls, names } = withCopy(claim);

    await expect(createTauriRecovery(invoke).claim()).resolves.toBeNull();

    expect(names()).toEqual(['recovery_claim', 'recovery_settle']);
    expect(calls[1]?.args).toEqual({ action: 'remove' });
  });

  it('removes a copy whose bytes are not the length it claimed', async () => {
    const { invoke, calls } = withCopy({ ...dto, byteLength: 4 });

    await expect(createTauriRecovery(invoke).claim()).resolves.toBeNull();

    expect(calls.at(-1)).toMatchObject({ cmd: 'recovery_settle', args: { action: 'remove' } });
  });

  it.each<[string, () => unknown]>([
    [
      'the read fails',
      () => {
        throw { code: 'io', message: 'File operation failed' };
      },
    ],
    ['the read gives no bytes', () => 'x'],
  ])('releases the claim and rejects when %s', async (_what, read) => {
    const { invoke, calls } = withCopy(dto, read);

    await expect(createTauriRecovery(invoke).claim()).rejects.toMatchObject({ code: 'io' });

    expect(calls.at(-1)).toMatchObject({ cmd: 'recovery_settle', args: { action: 'release' } });
  });

  it('is wired to the platform’s invoke', async () => {
    const { invoke, names } = mockInvoke();
    const platform = createTauriPlatform(invoke);
    expect(names()).toEqual([]);

    await platform.recovery.claim();

    expect(names()).toEqual(['recovery_claim']);
  });
});
