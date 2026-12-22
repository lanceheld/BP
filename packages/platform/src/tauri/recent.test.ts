import { describe, expect, it, vi } from 'vitest';
import type { Invoke } from './fs';
import { createTauriPlatform } from './index';

describe('desktop recent files (before slice 9c-2)', () => {
  it('lists nothing, ignores changes, has nothing to open, and never calls Rust', async () => {
    const invoke = vi.fn<(cmd: string) => Promise<null>>(async () => null);
    const { recent } = createTauriPlatform(invoke as unknown as Invoke);

    expect(recent.supported).toBe(true);
    await expect(recent.list()).resolves.toEqual([]);
    await expect(recent.add({ name: 'Landing.bp', path: '/tmp/Landing.bp' })).resolves.toEqual([]);
    await expect(recent.remove('id-1')).resolves.toEqual([]);
    await expect(recent.clear()).resolves.toBeUndefined();
    await expect(recent.open('id-1')).rejects.toMatchObject({ code: 'not_found' });
    expect(invoke).not.toHaveBeenCalled();
  });
});
