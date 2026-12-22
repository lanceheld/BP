import { describe, expect, it } from 'vitest';
import { createTauriRecovery } from './recovery';
import { createTauriPlatform } from './index';

describe('desktop recovery until 9b', () => {
  it('finds nothing, and writes and clears nothing', async () => {
    const recovery = createTauriRecovery();
    await expect(recovery.write({ bytes: new Uint8Array([1]), name: null, savedAt: 1 })).resolves.toBeUndefined();
    await expect(recovery.claim()).resolves.toBeNull();
    await expect(recovery.clear()).resolves.toBeUndefined();
  });

  it('is on the platform', async () => {
    await expect(createTauriPlatform(async () => undefined as never).recovery.claim()).resolves.toBeNull();
  });
});
