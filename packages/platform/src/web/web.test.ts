import { describe, expect, it } from 'vitest';
import { PlatformFsError } from '../fs';
import { createWebPlatform } from './index';

describe('createWebPlatform (8b stub)', () => {
  it('is the web kind and every fs method rejects unsupported', async () => {
    const platform = createWebPlatform();
    const accept = [{ description: 'Blank Page document', extensions: ['bp'] }];

    expect(platform.kind).toBe('web');
    const calls = [
      platform.fs.openFile({ accept }),
      platform.fs.saveFile(null, new Uint8Array([1]), { suggestedName: 'Untitled.bp', accept }),
      platform.fs.readFile({ name: 'Untitled.bp' }),
    ];
    for (const call of calls) {
      const error: unknown = await call.catch((e: unknown) => e);
      expect(error).toBeInstanceOf(PlatformFsError);
      expect((error as PlatformFsError).code).toBe('unsupported');
    }
  });
});
