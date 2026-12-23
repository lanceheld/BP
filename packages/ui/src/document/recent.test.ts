// @vitest-environment jsdom
import { PlatformFsError, type FileHandle } from '@bp/platform';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRecent } from '../testing/memory-recent';
import { createRecentFiles } from './recent';

const file = (name: string): FileHandle => Object.freeze({ name });
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const names = (entries: readonly { name: string }[]) => entries.map((entry) => entry.name);

function setVisibility(state: DocumentVisibilityState): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('the recent files store', () => {
  it('touches nothing until start(), which lists once however often it is called', async () => {
    const memory = createMemoryRecent();
    memory.seed(file('Alpha.bp'));
    const store = createRecentFiles(memory.recent);
    expect(memory.calls).toEqual([]);
    expect(store.getEntries()).toEqual([]);

    store.start();
    store.start();
    await settle();

    expect(memory.calls).toEqual([{ call: 'list' }]);
    expect(names(store.getEntries())).toEqual(['Alpha.bp']);
  });

  it('keeps the same frozen array until the list changes, and tells subscribers only then', async () => {
    const memory = createMemoryRecent();
    memory.seed(file('Alpha.bp'));
    const store = createRecentFiles(memory.recent);
    const listener = vi.fn<() => void>();
    store.subscribe(listener);
    store.start();
    await settle();
    const first = store.getEntries();
    expect(Object.isFrozen(first)).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);

    setVisibility('visible'); // re-read, nothing changed
    await settle();
    expect(store.getEntries()).toBe(first);
    expect(listener).toHaveBeenCalledTimes(1);

    await store.record(file('Beta.bp'));
    expect(store.getEntries()).not.toBe(first);
    expect(names(store.getEntries())).toEqual(['Beta.bp', 'Alpha.bp']);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('is loaded once the first read has answered or failed, and says so even when the list is empty', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const failing of [false, true]) {
      const memory = createMemoryRecent();
      if (failing) {
        memory.fail.list = new PlatformFsError('io');
      }
      const store = createRecentFiles(memory.recent);
      const listener = vi.fn<() => void>();
      store.subscribe(listener);
      store.start();
      expect(store.isLoaded()).toBe(false);

      await settle();

      expect(store.isLoaded()).toBe(true);
      expect(listener).toHaveBeenCalledTimes(1);
    }
  });

  it('re-reads when the tab becomes visible again, not when it is hidden', async () => {
    const memory = createMemoryRecent();
    const store = createRecentFiles(memory.recent);
    store.start();
    await settle();
    memory.seed(file('From another tab.bp'));

    setVisibility('hidden');
    await settle();
    expect(store.getEntries()).toEqual([]);

    setVisibility('visible');
    await settle();
    expect(names(store.getEntries())).toEqual(['From another tab.bp']);
  });

  it('warns once per code, never rejects, and keeps the cache', async () => {
    const memory = createMemoryRecent();
    const store = createRecentFiles(memory.recent);
    await store.record(file('Alpha.bp'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    memory.fail.add = new PlatformFsError('no_space', 'full', 'QuotaExceededError: full');
    memory.fail.list = new PlatformFsError('no_space', 'full');
    memory.fail.clear = new PlatformFsError('io', 'broken');

    await expect(store.record(file('Beta.bp'))).resolves.toBeUndefined();
    store.start();
    await settle();
    expect(names(store.getEntries())).toEqual(['Alpha.bp']);
    await expect(store.clear()).resolves.toBeUndefined();

    expect(warn.mock.calls).toEqual([
      ['Blank Page: recent files failed.', { code: 'no_space', detail: 'QuotaExceededError: full' }],
      ['Blank Page: recent files failed.', { code: 'io', detail: undefined }],
    ]);
  });

  it('remove and clear change the cache at once, before storage answers', async () => {
    const memory = createMemoryRecent();
    const store = createRecentFiles(memory.recent);
    await store.record(file('Alpha.bp'));
    await store.record(file('Beta.bp'));
    const [beta] = store.getEntries();

    const removing = store.remove(beta!.id);
    expect(names(store.getEntries())).toEqual(['Alpha.bp']);
    await removing;
    expect(memory.names()).toEqual(['Alpha.bp']);

    const clearing = store.clear();
    expect(store.getEntries()).toEqual([]);
    await clearing;
    expect(memory.names()).toEqual([]);
  });

  it('currentId is the entry of the session file, and follows the session to another file or none', async () => {
    const memory = createMemoryRecent();
    const store = createRecentFiles(memory.recent);
    const alpha = file('Alpha.bp');
    await store.record(alpha);
    const alphaId = store.getEntries()[0]!.id;
    expect(store.currentId()).toBe(alphaId);

    store.follow(alpha); // the same file: no change
    expect(store.currentId()).toBe(alphaId);

    store.follow(null); // New, Close, Restore
    expect(store.currentId()).toBeNull();

    const beta = file('Beta.bp');
    await store.record(beta);
    expect(store.currentId()).toBe(store.getEntries()[0]!.id);
    store.follow(file('Downloaded.bp'));
    expect(store.currentId()).toBeNull();
  });

  it('a record that ends after the session moved on does not claim the current entry', async () => {
    const memory = createMemoryRecent();
    const store = createRecentFiles(memory.recent);
    const recording = store.record(file('Alpha.bp'));
    store.follow(null);
    await recording;
    expect(store.currentId()).toBeNull();
    expect(names(store.getEntries())).toEqual(['Alpha.bp']);
  });

  it('a file the platform cannot record leaves currentId unset and the list as it was (#205)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const memory = createMemoryRecent();
    const store = createRecentFiles(memory.recent);
    await store.record(file('Alpha.bp'));
    const before = store.getEntries();
    memory.fail.add = new PlatformFsError('unsupported', "this file can't be kept in the recent files list");

    await store.record(file('Odd\nname.bp'));

    expect(store.currentId()).toBeNull(); // not Alpha's id
    expect(store.getEntries()).toBe(before);
    expect(warn).toHaveBeenCalledOnce();
  });

  it('clears currentId when its entry leaves the list', async () => {
    const memory = createMemoryRecent();
    const store = createRecentFiles(memory.recent);
    await store.record(file('Alpha.bp'));
    await store.clear();
    expect(store.currentId()).toBeNull();
  });

  it('answers in the order the calls were made', async () => {
    const memory = createMemoryRecent();
    const store = createRecentFiles(memory.recent);
    const calls = [store.record(file('A.bp')), store.record(file('B.bp')), store.record(file('C.bp'))];
    await Promise.all(calls);
    expect(names(store.getEntries())).toEqual(['C.bp', 'B.bp', 'A.bp']);
  });

  it('passes on supported', () => {
    expect(createRecentFiles(createMemoryRecent({ supported: false }).recent).supported).toBe(false);
    expect(createRecentFiles(createMemoryRecent().recent).supported).toBe(true);
  });
});
