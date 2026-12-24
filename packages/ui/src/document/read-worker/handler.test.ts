// @vitest-environment node
import { readBp, writeBp } from '@bp/io';
import * as io from '@bp/io';
import { createDocument } from '@bp/model';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleRead } from './handler';
import { sampleFile } from '../../testing/bp-file';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('handleRead', () => {
  it('replies with what readBp gives, and lists every resource buffer once', async () => {
    const { bytes } = await sampleFile();

    const { reply, transfer } = await handleRead({ bytes });

    if (!reply.ok) {
      throw new Error(reply.error.code);
    }
    expect(reply.result).toStrictEqual(await readBp(bytes));
    const buffers = [...reply.result.resources.values()].map((data) => data.buffer);
    expect(transfer).toHaveLength(new Set(buffers).size);
    expect(new Set(transfer)).toEqual(new Set(buffers));
  });

  it('lists a buffer that resources share only once', async () => {
    const shared = new Uint8Array(8);
    const result = await readBp(await writeBp(createDocument(), new Map()));
    result.resources.set('a', shared.subarray(0, 4));
    result.resources.set('b', shared.subarray(4));
    vi.spyOn(io, 'readBp').mockResolvedValue(result);

    const { reply, transfer } = await handleRead({ bytes: new Uint8Array() });

    expect(transfer).toEqual([shared.buffer]);
    expect(() => structuredClone(reply, { transfer })).not.toThrow();
  });

  it('replies to a damaged file with the code and detail only', async () => {
    const { bytes } = await sampleFile();

    const { reply, transfer } = await handleRead({ bytes: bytes.slice(0, bytes.length - 30) });

    expect(transfer).toEqual([]);
    expect(reply).toStrictEqual({ ok: false, error: { code: expect.any(String), detail: expect.any(Object) } });
    expect(JSON.stringify(reply)).not.toMatch(/"(cause|stack|message)"/);
  });

  it('reports anything else thrown as corrupt, without what it carried', async () => {
    vi.spyOn(io, 'readBp').mockRejectedValue(new TypeError('secret'));

    const { reply } = await handleRead({ bytes: new Uint8Array() });

    expect(reply).toStrictEqual({ ok: false, error: { code: 'corrupt', detail: {} } });
  });
});

describe('read.worker', () => {
  it('answers a message with the reply and its transfer list', async () => {
    const scope = {
      onmessage: null as ((event: { data: unknown }) => void) | null,
      postMessage: vi.fn<(message: unknown, transfer: unknown[]) => void>(),
    };
    vi.stubGlobal('self', scope);
    await import('./read.worker');

    scope.onmessage!({ data: { bytes: new Uint8Array([1, 2, 3]) } });

    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith({ ok: false, error: { code: 'not_a_bp_file', detail: {} } }, []),
    );
    vi.unstubAllGlobals();
  });
});
