import { describe, expect, it, vi } from 'vitest';
import { createWebWindow } from './window';

describe('createWebWindow', () => {
  it('never calls the listener, and close() does nothing', async () => {
    const window = createWebWindow();
    const listener = vi.fn<() => Promise<void>>(async () => {});

    const remove = window.onCloseRequested(listener);
    await expect(window.close()).resolves.toBeUndefined();
    remove();

    expect(listener).not.toHaveBeenCalled();
  });
});
