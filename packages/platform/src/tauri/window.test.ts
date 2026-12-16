import type { InvokeArgs } from '@tauri-apps/api/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Invoke } from './fs';
import { createTauriWindow } from './window';

const log = vi.spyOn(console, 'error');
beforeEach(() => {
  log.mockReset();
});
afterEach(() => {
  expect(log).not.toHaveBeenCalled(); // a test that expects a log resets it
});

function setup(handler: (cmd: string) => unknown = () => null) {
  const spy = vi.fn<(cmd: string, args?: InvokeArgs) => unknown>(handler);
  const invoke = (async (cmd: string, args?: InvokeArgs) => spy(cmd, args)) as Invoke;
  let request: (id: number) => void = () => {
    throw new Error('no channel');
  };
  const channel = { toJSON: () => '__CHANNEL__:1' };
  const createChannel = vi.fn<(onMessage: (id: number) => void) => unknown>((onMessage) => {
    request = onMessage;
    return channel;
  });
  return {
    window: createTauriWindow(invoke, createChannel),
    channel,
    createChannel,
    calls: () => spy.mock.calls,
    request: (id: number) => request(id),
  };
}

/** Lets every promise that can settle do so. */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve));

describe('createTauriWindow', () => {
  it('registers one channel, and each request calls the current listener', async () => {
    const { window, channel, createChannel, calls, request } = setup();
    expect(calls()).toEqual([]);
    const first = vi.fn<() => Promise<void>>(async () => {});
    const second = vi.fn<() => Promise<void>>(async () => {});

    const removeFirst = window.onCloseRequested(first);
    request(1);
    await settle();
    window.onCloseRequested(second);
    removeFirst(); // replaced already, so this must not remove the second one
    request(2);
    await settle();

    expect(first).toHaveBeenCalledOnce();
    expect(second).toHaveBeenCalledOnce();
    expect(createChannel).toHaveBeenCalledOnce();
    expect(calls()).toEqual([
      ['window_guard_close', { onRequest: channel }],
      ['window_close_handled', { id: 1 }],
      ['window_close_handled', { id: 2 }],
    ]);
  });

  it('answers only once the listener has resolved', async () => {
    const { window, calls, request } = setup();
    let resolve = () => {};
    window.onCloseRequested(() => new Promise((done) => (resolve = done)));

    request(7);
    await settle();
    expect(calls().map(([cmd]) => cmd)).toEqual(['window_guard_close']);

    resolve();
    await settle();
    expect(calls().at(-1)).toEqual(['window_close_handled', { id: 7 }]);
  });

  it('answers nothing without a listener', async () => {
    const { window, calls, request } = setup();
    window.onCloseRequested(async () => {})();

    request(1);
    await settle();

    expect(calls().map(([cmd]) => cmd)).toEqual(['window_guard_close']);
  });

  it.each<[string, () => Promise<void>]>([
    ['rejects', () => Promise.reject(new Error('boom'))],
    [
      'throws',
      () => {
        throw new Error('boom');
      },
    ],
  ])('answers nothing when the listener %s', async (_label, listener) => {
    const { window, calls, request } = setup();
    window.onCloseRequested(listener);

    request(1);
    await settle();

    expect(calls().map(([cmd]) => cmd)).toEqual(['window_guard_close']);
    expect(log).toHaveBeenCalledExactlyOnceWith('Blank Page: answering the close request failed.', 'boom');
    log.mockReset();
  });

  it('only close() closes the window, and it passes a failure on', async () => {
    const { window, calls } = setup();
    await window.close();
    expect(calls()).toEqual([['window_close', undefined]]);

    const failing = setup(() => {
      throw 'no such window'; // Rust's errors arrive as plain values
    });
    await expect(failing.window.close()).rejects.toBe('no such window');
  });

  it('logs a failed registration', async () => {
    const { window } = setup(() => {
      throw 'window_guard_close not allowed';
    });
    window.onCloseRequested(async () => {});
    await settle();
    expect(log).toHaveBeenCalledExactlyOnceWith(
      'Blank Page: holding the window open failed.',
      'window_guard_close not allowed',
    );
    log.mockReset();
  });

  it('logs a channel that cannot be made, as outside the desktop app', async () => {
    const window = createTauriWindow();
    window.onCloseRequested(async () => {});
    await settle();
    expect(log).toHaveBeenCalledOnce();
    log.mockReset();
  });
});
