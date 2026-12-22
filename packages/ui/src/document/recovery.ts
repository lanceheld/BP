// When recovery copies are written and deleted (ADR 0021 §6). No React, no DOM apart from the global timers.
import type { Editor } from '@bp/commands';
import { BpFormatError, type writeBp } from '@bp/io';
import type { BpDocument } from '@bp/model';
import { PlatformFsError, type PlatformRecovery } from '@bp/platform';
import type { DocumentSession } from './session';

/** Quiet time after the last document change. */
export const RECOVERY_DEBOUNCE_MS = 2000;
/** The longest delay after the first change that isn't in the copy, so continuous editing is saved too. */
export const RECOVERY_MAX_WAIT_MS = 10_000;
/** After a failed write, how long before the next try. */
export const RECOVERY_RETRY_MS = 10_000;
/** How long a due write waits for the browser to be idle. */
export const RECOVERY_IDLE_TIMEOUT_MS = 1000;

export interface RecoverySchedulerDeps {
  editor: Editor;
  session: DocumentSession;
  recovery: PlatformRecovery;
  codec: { write: typeof writeBp };
  /** Default: `Date.now`. */
  now?: () => number;
  /** Called for the first failed write only. */
  onFailure?: () => void;
}

export interface RecoveryScheduler {
  /** Starts listening. Until then nothing is written or deleted. Idempotent. */
  start(): void;
  /** The page may be going away: writes now what isn't in the copy yet, best effort. */
  flush(): void;
  /** `writes` counts finished writes; `lastError` is the code of the last one, if it failed. */
  getState(): { writes: number; lastError: string | null };
}

interface Snapshot {
  readonly document: BpDocument;
  readonly name: string | null;
}

const same = (a: Snapshot | null, b: Snapshot): boolean => a !== null && a.document === b.document && a.name === b.name;

type Timer = ReturnType<typeof setTimeout> | undefined;

export function createRecoveryScheduler(deps: RecoverySchedulerDeps): RecoveryScheduler {
  const { editor, session, recovery, codec, onFailure } = deps;
  const now = deps.now ?? Date.now;

  let started = false;
  let wasEdited = false;
  /** What the copy holds. */
  let written: Snapshot | null = null;
  /** What the debounce timer was last restarted for. */
  let armed: Snapshot | null = null;
  /** A write is due, and waits for an idle moment or the end of a gesture. */
  let due = false;
  /** One write or delete at a time, so that a slow write can't bring back a deleted copy. */
  let working = false;
  let clearPending = false;
  /** Counts deletes: a write that began before one is dropped. */
  let generation = 0;
  let debounce: Timer;
  let maxWait: Timer;
  let retry: Timer;
  let cancelIdle: (() => void) | undefined;

  let writes = 0;
  let lastError: string | null = null;
  let failureReported = false;
  const warned = new Set<string>();

  /** What should be in the copy. The save point excludes an open gesture. */
  const current = (): Snapshot => ({ document: editor.savePoint().document, name: session.getState().fileName });

  function warn(error: unknown): string {
    // Never the error itself: consoles print its `cause` (#81).
    const known = error instanceof PlatformFsError || error instanceof BpFormatError;
    const code = known ? error.code : 'unexpected';
    const detail = known ? error.detail : error instanceof Error ? error.name : undefined;
    if (!warned.has(code)) {
      warned.add(code);
      console.warn('Blank Page: recovery copy failed.', { code, detail });
    }
    return code;
  }

  function cancelWaiting(): void {
    clearTimeout(debounce);
    clearTimeout(maxWait);
    cancelIdle?.();
    debounce = maxWait = undefined;
    cancelIdle = undefined;
    armed = null;
    due = false;
  }

  function onDue(): void {
    clearTimeout(debounce);
    clearTimeout(maxWait);
    debounce = maxWait = undefined;
    due = true;
    whenIdle();
  }

  function whenIdle(): void {
    if (cancelIdle !== undefined || working || retry !== undefined || editor.getState().inGesture) {
      return; // evaluate() comes back here
    }
    const run = (): void => {
      cancelIdle = undefined;
      if (!editor.getState().inGesture) {
        void write();
      }
    };
    if (typeof requestIdleCallback === 'function') {
      const handle = requestIdleCallback(run, { timeout: RECOVERY_IDLE_TIMEOUT_MS });
      cancelIdle = () => cancelIdleCallback(handle);
    } else {
      const handle = setTimeout(run, 0);
      cancelIdle = () => clearTimeout(handle);
    }
  }

  async function write(): Promise<void> {
    const snapshot = current();
    if (working || !session.getState().edited || same(written, snapshot)) {
      return;
    }
    const { resources } = session.getState();
    const startedAt = generation;
    cancelWaiting();
    working = true;
    try {
      const bytes = await codec.write(snapshot.document, resources);
      if (generation === startedAt) {
        await recovery.write({ bytes, name: snapshot.name, savedAt: now() });
        writes += 1;
        lastError = null;
        if (generation === startedAt) {
          written = snapshot;
        }
      }
    } catch (error) {
      lastError = warn(error);
      if (!failureReported) {
        failureReported = true;
        onFailure?.();
      }
      retry = setTimeout(() => {
        retry = undefined;
        evaluate();
      }, RECOVERY_RETRY_MS);
    } finally {
      settle();
    }
  }

  async function runClear(): Promise<void> {
    clearPending = false;
    working = true;
    try {
      await recovery.clear();
    } catch (error) {
      warn(error); // the stale copy is offered at a later launch, and discarded there
    } finally {
      settle();
    }
  }

  function settle(): void {
    working = false;
    if (clearPending) {
      void runClear();
    } else {
      evaluate();
    }
  }

  function evaluate(): void {
    const { edited } = session.getState();
    if (wasEdited && !edited) {
      // Saved, discarded or replaced: the copy holds nothing that may be lost.
      wasEdited = false;
      generation += 1;
      cancelWaiting();
      clearTimeout(retry);
      retry = undefined;
      written = null;
      clearPending = true;
      if (!working) {
        void runClear();
      }
      return;
    }
    wasEdited = edited;
    if (!edited || working) {
      return; // settle() comes back here
    }
    const snapshot = current();
    if (same(written, snapshot)) {
      cancelWaiting();
      return;
    }
    if (!due && !same(armed, snapshot)) {
      armed = snapshot;
      clearTimeout(debounce);
      debounce = setTimeout(onDue, RECOVERY_DEBOUNCE_MS);
      maxWait ??= setTimeout(onDue, RECOVERY_MAX_WAIT_MS);
    }
    if (due) {
      whenIdle();
    }
  }

  return {
    start() {
      if (started) {
        return;
      }
      started = true;
      // Not a change: a copy from before the start stays until the document is saved or replaced.
      wasEdited = session.getState().edited;
      editor.subscribe(evaluate);
      session.subscribe(evaluate);
      evaluate();
    },
    flush() {
      if (started && retry === undefined) {
        void write();
      }
    },
    getState: () => ({ writes, lastError }),
  };
}
