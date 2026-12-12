import { afterEach, describe, expect, it, vi } from 'vitest';

const init = vi.fn();
vi.mock('canvaskit-wasm/full', () => ({ default: (opts: unknown) => init(opts) }));

afterEach(() => {
  vi.resetModules();
  init.mockReset();
});

describe('loadCanvasKit', () => {
  it('does not load anything on import', async () => {
    await import('./load');
    expect(init).not.toHaveBeenCalled();
  });

  it('loads once, serving the wasm from our own bundle', async () => {
    const kit = { name: 'kit' };
    init.mockResolvedValue(kit);
    const { loadCanvasKit } = await import('./load');
    const [a, b] = await Promise.all([loadCanvasKit(), loadCanvasKit()]);
    expect(a).toBe(kit);
    expect(b).toBe(kit);
    expect(init).toHaveBeenCalledOnce();
    const options = init.mock.calls[0]?.[0] as { locateFile: (f: string) => string };
    expect(options.locateFile('canvaskit.wasm')).toMatch(/canvaskit.*\.wasm/);
    expect(options.locateFile('canvaskit.wasm')).not.toMatch(/^https?:/);
  });

  it('forgets a failed load so the next call tries again', async () => {
    init.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ name: 'kit' });
    const { loadCanvasKit } = await import('./load');
    await expect(loadCanvasKit()).rejects.toThrow('offline');
    await expect(loadCanvasKit()).resolves.toEqual({ name: 'kit' });
    expect(init).toHaveBeenCalledTimes(2);
  });
});
