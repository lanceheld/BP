// Recovery copies kept by Rust in the app's local data folder, through the `recovery_*` commands (ADR 0021 9b). The
// page never names a path or an id: every command acts on the calling window's own copy.
import { invoke as coreInvoke, type InvokeArgs, type InvokeOptions } from '@tauri-apps/api/core';
import { checkSize, MAX_FILE_BYTES, PlatformFsError } from '../fs';
import type { ClaimedRecovery, PlatformRecovery } from '../recovery';
import { cleanRecoveredName } from '../recovery-name';
import { toBytes, toError, type Invoke } from './fs';

/** Headers of `recovery_write`, whose body is the raw `.bp` bytes. */
export const RECOVERY_SAVED_AT_HEADER = 'bp-recovery-saved-at';
export const RECOVERY_NAME_HEADER = 'bp-recovery-name';

type SettleAction = 'adopt' | 'release' | 'remove';

/** What `recovery_claim` says about the claimed copy. */
interface ClaimDto {
  readonly name: string | null;
  readonly savedAt: number;
  readonly byteLength: number;
}

function toClaim(value: unknown): ClaimDto | null {
  if (typeof value !== 'object' || value === null) {
    return null;
  }
  const { name, savedAt, byteLength } = value as Record<string, unknown>;
  const nameIsValid = name === null || typeof name === 'string';
  const timeIsValid = typeof savedAt === 'number' && Number.isFinite(new Date(savedAt).getTime());
  const lengthIsValid =
    Number.isInteger(byteLength) && (byteLength as number) >= 0 && (byteLength as number) <= MAX_FILE_BYTES;
  return nameIsValid && timeIsValid && lengthIsValid ? { name, savedAt, byteLength: byteLength as number } : null;
}

function warn(error: unknown): void {
  const { code, detail } = error as PlatformFsError;
  console.warn('Blank Page: recovery copy failed.', { code, detail });
}

/** The desktop adapter. `invoke` is injectable for tests. */
export function createTauriRecovery(invoke: Invoke = coreInvoke): PlatformRecovery {
  async function call<T>(cmd: string, args?: InvokeArgs, options?: InvokeOptions): Promise<T> {
    try {
      return await invoke<T>(cmd, args, options);
    } catch (error) {
      throw toError(cmd, error);
    }
  }

  // Every call goes through one queue, so that an `adopt` or `release`, which nothing awaits, reaches Rust before the
  // next `write`.
  let last: Promise<unknown> = Promise.resolve();
  function queued<T>(job: () => Promise<T>): Promise<T> {
    const result = last.then(job);
    last = result.catch(() => undefined);
    return result;
  }

  /** Not queued: only for use inside a queued job, or through `queued`. */
  const settle = (action: SettleAction) => call<null>('recovery_settle', { action });

  const claimed = (copy: ClaimedRecovery['copy']): ClaimedRecovery =>
    Object.freeze({
      copy: Object.freeze(copy),
      adopt() {
        queued(() => settle('adopt')).catch(warn);
      },
      async remove() {
        await queued(() => settle('remove'));
      },
      release() {
        queued(() => settle('release')).catch(warn);
      },
    });

  async function claimNewest(): Promise<ClaimedRecovery | null> {
    const value = await call<unknown>('recovery_claim');
    if (value === null || value === undefined) {
      return null;
    }
    const claim = toClaim(value);
    if (claim === null) {
      await settle('remove');
      return null;
    }
    let bytes: Uint8Array;
    try {
      bytes = toBytes(await call<unknown>('recovery_claimed_read'), 'recovery_claimed_read');
    } catch (error) {
      // Kept for a later launch, as the web adapter does.
      await settle('release').catch(warn);
      throw error;
    }
    if (bytes.byteLength !== claim.byteLength) {
      await settle('remove');
      return null;
    }
    return claimed({ bytes, name: cleanRecoveredName(claim.name), savedAt: claim.savedAt });
  }

  return {
    claim: () => queued(claimNewest),

    async write({ bytes, name, savedAt }) {
      checkSize(bytes.byteLength);
      // Header values must be Latin-1, so the name is percent-encoded. Cleaning it also drops lone surrogates, which
      // `encodeURIComponent` refuses.
      const clean = cleanRecoveredName(name);
      const headers: Record<string, string> = { [RECOVERY_SAVED_AT_HEADER]: String(Math.trunc(savedAt)) };
      if (clean !== null) {
        headers[RECOVERY_NAME_HEADER] = encodeURIComponent(clean);
      }
      await queued(() => call<null>('recovery_write', bytes, { headers }));
    },

    async clear() {
      await queued(() => call<null>('recovery_clear'));
    },
  };
}
