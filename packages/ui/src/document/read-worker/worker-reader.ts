// `readBp` in a Web Worker with a time limit (#81), so that a hostile or very large file can't freeze the UI or keep an
// operation waiting forever. One worker per read, ended on every way out: ending it is what stops a runaway read.
import { BP_ERROR_MESSAGES, BpFormatError, readBp, type BpFormatErrorDetail, type ReadBpResult } from '@bp/io';
import { fromWire, type ReadReply, type ReadRequest } from './protocol';

/** Ten times #55's budget for opening a 20k-layer file. */
export const READ_TIMEOUT_MS = 30_000;

/** What is used of a `Worker`. */
export interface ReadWorker {
  onmessage: ((event: MessageEvent<ReadReply>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage(message: ReadRequest, transfer: ArrayBuffer[]): void;
  terminate(): void;
}

export interface WorkerReaderOptions {
  readonly createWorker?: () => ReadWorker;
  readonly timeoutMs?: number;
  readonly timers?: {
    setTimeout(callback: () => void, ms: number): unknown;
    clearTimeout(id: unknown): void;
  };
}

// Vite finds the worker by this exact expression, so keep it in one piece.
const startWorker = (): ReadWorker => new Worker(new URL('./read.worker.ts', import.meta.url), { type: 'module' });

const globalTimers: NonNullable<WorkerReaderOptions['timers']> = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

const aborted = (detail: BpFormatErrorDetail): BpFormatError =>
  new BpFormatError('read_aborted', BP_ERROR_MESSAGES.read_aborted, detail);

/**
 * A `readBp` that runs in a worker. It may detach `bytes`: don't use them afterwards. Where there are no workers (Node,
 * jsdom), or one can't be constructed, it reads on the calling thread. A worker that fails later is not retried there:
 * that would drop the protection just when a file has crashed it.
 */
export function createWorkerReader({
  createWorker,
  timeoutMs = READ_TIMEOUT_MS,
  timers = globalTimers,
}: WorkerReaderOptions = {}): typeof readBp {
  let warned = false;

  return async (bytes, options) => {
    if (createWorker === undefined && typeof Worker === 'undefined') {
      return readBp(bytes, options);
    }
    let worker: ReadWorker;
    try {
      worker = (createWorker ?? startWorker)();
    } catch {
      if (!warned) {
        warned = true;
        console.warn('Blank Page: read worker unavailable', { code: 'worker_unavailable' });
      }
      return readBp(bytes, options);
    }

    // Transferred, not copied: a file can be 1 GiB. A view of part of a buffer is copied, so that data the caller
    // didn't hand over is never detached. (Not `slice()`, which is a view on a Node `Buffer`.)
    const whole = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength;
    const sent = whole ? bytes : new Uint8Array(bytes);

    let timer: unknown;
    try {
      return await new Promise<ReadBpResult>((resolve, reject) => {
        const failed = (): void => reject(aborted({ aborted: 'worker_error' }));
        worker.onmessage = ({ data }) => {
          if (data.ok) {
            resolve(data.result);
          } else {
            reject(fromWire(data.error));
          }
        };
        worker.onerror = (event) => {
          event.preventDefault(); // handled here: not an error of the page
          failed();
        };
        worker.onmessageerror = failed;
        timer = timers.setTimeout(
          () => reject(aborted({ aborted: 'timeout', actual: timeoutMs, max: timeoutMs })),
          timeoutMs,
        );
        try {
          worker.postMessage(options === undefined ? { bytes: sent } : { bytes: sent, options }, [
            sent.buffer as ArrayBuffer,
          ]);
        } catch {
          failed();
        }
      });
    } finally {
      timers.clearTimeout(timer);
      worker.onmessage = null; // a reply already on its way is ignored
      worker.terminate();
    }
  };
}
