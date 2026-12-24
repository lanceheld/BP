// @vitest-environment node
import * as io from '@bp/io';
import { BP_ERROR_MESSAGES, BpFormatError, readBp, writeBp, type BpFormatErrorCode } from '@bp/io';
import { createDocument } from '@bp/model';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { handleRead } from './handler';
import type { ReadReply, ReadRequest } from './protocol';
import { sampleFile } from '../../testing/bp-file';
import { createWorkerReader, READ_TIMEOUT_MS, type ReadWorker } from './worker-reader';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A worker that runs the real handler, with `structuredClone` as the boundary each way. */
class FakeWorker implements ReadWorker {
  onmessage: ReadWorker['onmessage'] = null;
  onerror: ReadWorker['onerror'] = null;
  onmessageerror: ReadWorker['onmessageerror'] = null;
  terminate = vi.fn<() => void>();
  request: ReadRequest | null = null;

  constructor(private readonly answers = true) {}

  postMessage(message: ReadRequest, transfer: ArrayBuffer[]): void {
    this.request = structuredClone(message, { transfer });
    if (this.answers) {
      void handleRead(this.request).then(({ reply, transfer: back }) => this.send(reply, back));
    }
  }

  send(reply: ReadReply, transfer: ArrayBuffer[] = []): void {
    this.onmessage?.({ data: structuredClone(reply, { transfer }) } as MessageEvent<ReadReply>);
  }
}

function setup(worker = new FakeWorker()) {
  return { worker, read: createWorkerReader({ createWorker: () => worker }) };
}

const failure = async (promise: Promise<unknown>): Promise<BpFormatError> => {
  const error = await promise.then(
    () => {
      throw new Error('resolved');
    },
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(BpFormatError);
  return error as BpFormatError;
};

describe('a read in a worker', () => {
  it('gives the document, manifest and resources as readBp does, and ends the worker', async () => {
    const { bytes, resources } = await sampleFile();
    const expected = await readBp(bytes.slice());
    const { worker, read } = setup();

    const result = await read(bytes);

    expect(result).toStrictEqual(expected);
    expect([...result.resources.keys()]).toEqual([...resources.keys()].sort());
    for (const [id, data] of result.resources) {
      expect(data).toEqual(resources.get(id));
    }
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('carries migratedFrom and the options', async () => {
    const result = { ...(await readBp(await writeBp(createDocument(), new Map()))), migratedFrom: 0 };
    const spy = vi.spyOn(io, 'readBp').mockResolvedValue(result);
    const { read } = setup();

    const got = await read(new Uint8Array(4), { limits: { maxEntries: 1 } });

    expect(got.migratedFrom).toBe(0);
    expect(spy).toHaveBeenCalledWith(expect.any(Uint8Array), { limits: { maxEntries: 1 } });
  });

  it.each<[BpFormatErrorCode, BpFormatError['detail']]>([
    ['not_a_bp_file', {}],
    ['newer_version', { versionOf: 'schema', found: 9, supported: 1 }],
    ['too_large', { limit: 'maxFileBytes', actual: 2, max: 1 }],
    [
      'invalid_document',
      { entry: 'document.json', loadError: { kind: 'schema', issues: [{ path: 'pages', message: 'bad' }] } as never },
    ],
  ])('rebuilds a %s error without its cause', async (code, detail) => {
    vi.spyOn(io, 'readBp').mockRejectedValue(new BpFormatError(code, 'custom', detail, { cause: new Error('x') }));
    const { worker, read } = setup();

    const error = await failure(read(new Uint8Array(4)));

    expect(error.code).toBe(code);
    expect(error.detail).toStrictEqual(detail);
    expect(error.message).toBe(BP_ERROR_MESSAGES[code]);
    expect(error.cause).toBeUndefined();
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });
});

describe('the time limit', () => {
  it('gives up after 30 s without blocking, ends the worker once and ignores a late reply', async () => {
    vi.useFakeTimers();
    const { worker, read } = setup(new FakeWorker(false));
    const settled = vi.fn<() => void>();
    const reading = read(new Uint8Array(4));
    const result = failure(reading);
    void result.then(settled);
    const late = worker.onmessage!;

    let ran = false;
    queueMicrotask(() => {
      ran = true;
    });
    await vi.advanceTimersByTimeAsync(29_900);
    expect(ran).toBe(true);
    expect(settled).not.toHaveBeenCalled();
    expect(worker.terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);

    const error = await result;
    expect(READ_TIMEOUT_MS).toBe(30_000);
    expect(error.code).toBe('read_aborted');
    expect(error.detail).toEqual({ aborted: 'timeout', actual: 30_000, max: 30_000 });
    expect(worker.onmessage).toBeNull();
    expect(() => late({ data: { ok: false, error: { code: 'corrupt', detail: {} } } } as never)).not.toThrow();
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('uses the timers and limit it is given', async () => {
    const worker = new FakeWorker(false);
    let fire: (() => void) | undefined;
    const clearTimeout = vi.fn<(id: unknown) => void>();
    const read = createWorkerReader({
      createWorker: () => worker,
      timeoutMs: 5,
      timers: {
        setTimeout: (callback) => {
          fire = callback;
          return 7;
        },
        clearTimeout,
      },
    });
    const result = failure(read(new Uint8Array(4)));

    fire!();

    expect((await result).detail).toEqual({ aborted: 'timeout', actual: 5, max: 5 });
    expect(clearTimeout).toHaveBeenCalledWith(7);
  });
});

describe('a worker that fails', () => {
  it.each(['onerror', 'onmessageerror'] as const)('%s gives read_aborted and ends it', async (handler) => {
    const { worker, read } = setup(new FakeWorker(false));
    const result = failure(read(new Uint8Array(4)));
    const preventDefault = vi.fn<() => void>();

    worker[handler]!({ preventDefault } as never);

    const error = await result;
    expect(error.code).toBe('read_aborted');
    expect(error.detail).toEqual({ aborted: 'worker_error' });
    expect(preventDefault).toHaveBeenCalledTimes(handler === 'onerror' ? 1 : 0);
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it('a message that cannot be posted gives read_aborted and ends it', async () => {
    const { worker, read } = setup();
    vi.spyOn(worker, 'postMessage').mockImplementation(() => {
      throw new DOMException('no', 'DataCloneError');
    });

    const error = await failure(read(new Uint8Array(4)));

    expect(error.detail).toEqual({ aborted: 'worker_error' });
    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });
});

describe('the input', () => {
  it('a whole buffer is transferred', async () => {
    const { bytes } = await sampleFile();
    const input = new Uint8Array(bytes);
    const { read } = setup();

    await read(input);

    expect(input.byteLength).toBe(0);
  });

  it.each([
    ['starts past the start of its buffer', 3, 0],
    ['ends before the end of its buffer', 0, 3],
  ])('a view that %s is copied, and the caller keeps its data', async (_what, before, after) => {
    const { bytes } = await sampleFile();
    const around = new Uint8Array(before + bytes.length + after);
    around.set(bytes, before);
    const input = around.subarray(before, before + bytes.length);
    const { read } = setup();

    await read(input);

    expect(input).toEqual(new Uint8Array(bytes));
    expect(around.byteLength).toBeGreaterThan(input.byteLength);
  });
});

describe('without a worker', () => {
  it('reads on the calling thread where there is no Worker', async () => {
    vi.stubGlobal('Worker', undefined);
    const warn = vi.spyOn(console, 'warn');
    const { bytes } = await sampleFile();

    await expect(createWorkerReader()(bytes)).resolves.toStrictEqual(await readBp(bytes));

    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it('reads on the calling thread when the constructor throws, and warns once without the error', async () => {
    vi.stubGlobal(
      'Worker',
      class {
        constructor() {
          throw new Error('blocked');
        }
      },
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { bytes } = await sampleFile();
    const read = createWorkerReader();

    await expect(read(bytes)).resolves.toStrictEqual(await readBp(bytes));
    await read(bytes);

    expect(warn.mock.calls).toEqual([['Blank Page: read worker unavailable', { code: 'worker_unavailable' }]]);
  });

  it('starts a module worker where there are workers', async () => {
    const started = vi.fn<(url: URL, options: unknown) => void>();
    vi.stubGlobal(
      'Worker',
      class extends FakeWorker {
        constructor(url: URL, options: unknown) {
          super();
          started(url, options);
        }
      },
    );
    const { bytes } = await sampleFile();

    await createWorkerReader()(bytes);

    expect(started).toHaveBeenCalledWith(expect.any(URL), { type: 'module' });
    expect(String(started.mock.calls[0]![0])).toMatch(/read\.worker\.ts$/);
  });
});
