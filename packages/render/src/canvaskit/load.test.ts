import { afterEach, describe, expect, it, vi } from 'vitest';

const init = vi.fn();
vi.mock('canvaskit-wasm/full', () => ({ default: (opts: unknown) => init(opts) }));

afterEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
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

describe('loadChromeFont', () => {
  const bytes = new Uint8Array([0x77, 0x4f, 0x46, 0x32]).buffer;
  type Fetch = (url: string) => Promise<unknown>;
  const ok = () => ({ ok: true, status: 200, arrayBuffer: () => Promise.resolve(bytes) });

  it('does not fetch anything on import', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>();
    vi.stubGlobal('fetch', fetch);
    await import('./load');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fetches the bundled font once, from our own bundle', async () => {
    const fetch = vi.fn<Fetch>().mockResolvedValue(ok());
    vi.stubGlobal('fetch', fetch);
    const { loadChromeFont } = await import('./load');
    const [a, b] = await Promise.all([loadChromeFont(), loadChromeFont()]);
    expect(a).toBe(bytes);
    expect(b).toBe(bytes);
    expect(fetch).toHaveBeenCalledOnce();
    const url = String(fetch.mock.calls[0]?.[0]);
    expect(url).toMatch(/SourceSans3-Regular.*\.woff2/);
    expect(url).not.toMatch(/^https?:/);
  });

  it('forgets a failed load so the next call tries again', async () => {
    const fetch = vi
      .fn<Fetch>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ ok: false, status: 404 })
      .mockResolvedValueOnce(ok());
    vi.stubGlobal('fetch', fetch);
    const { loadChromeFont } = await import('./load');
    await expect(loadChromeFont()).rejects.toThrow('offline');
    await expect(loadChromeFont()).rejects.toThrow('HTTP 404');
    await expect(loadChromeFont()).resolves.toBe(bytes);
    expect(fetch).toHaveBeenCalledTimes(3);
  });
});
