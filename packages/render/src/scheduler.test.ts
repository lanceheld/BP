import { describe, expect, it, vi } from 'vitest';
import { afterAnimationFrame, FrameScheduler } from './scheduler';

/** A manual animation-frame queue. */
function fakeFrames() {
  let next = 1;
  const queue = new Map<number, () => void>();
  return {
    request: (cb: () => void) => {
      const id = next++;
      queue.set(id, cb);
      return id;
    },
    cancel: (id: number) => void queue.delete(id),
    get pending() {
      return queue.size;
    },
    tick() {
      const [id, cb] = [...queue][0] ?? [];
      if (id !== undefined && cb !== undefined) {
        queue.delete(id);
        cb();
      }
    },
  };
}

describe('FrameScheduler', () => {
  it('draws nothing until invalidated', () => {
    const frames = fakeFrames();
    const draw = vi.fn();
    new FrameScheduler(draw, frames);
    frames.tick();
    expect(frames.pending).toBe(0);
    expect(draw).not.toHaveBeenCalled();
  });

  it('coalesces many invalidations into one frame', () => {
    const frames = fakeFrames();
    const draw = vi.fn();
    const s = new FrameScheduler(draw, frames);
    s.invalidate();
    s.invalidate();
    s.invalidate();
    expect(frames.pending).toBe(1);
    frames.tick();
    expect(draw).toHaveBeenCalledTimes(1);
    expect(frames.pending).toBe(0);
    frames.tick();
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it('draws exactly one more frame for an invalidation made during a draw', () => {
    const frames = fakeFrames();
    let calls = 0;
    const s: FrameScheduler = new FrameScheduler(() => {
      calls += 1;
      if (calls === 1) {
        s.invalidate();
        s.invalidate();
      }
    }, frames);
    s.invalidate();
    frames.tick();
    expect(calls).toBe(1);
    expect(frames.pending).toBe(1);
    frames.tick();
    expect(calls).toBe(2);
    expect(frames.pending).toBe(0);
  });

  it('resolves whenIdle at once when idle, and after the last frame otherwise', async () => {
    const frames = fakeFrames();
    const s = new FrameScheduler(() => {}, frames);
    await s.whenIdle();
    let done = false;
    s.invalidate();
    const idle = s.whenIdle().then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(done).toBe(false);
    frames.tick();
    await idle;
    expect(done).toBe(true);
  });

  it('keeps whenIdle waiting through a chained frame', async () => {
    const frames = fakeFrames();
    let calls = 0;
    const s: FrameScheduler = new FrameScheduler(() => {
      calls += 1;
      if (calls === 1) {
        s.invalidate();
      }
    }, frames);
    s.invalidate();
    let done = false;
    void s.whenIdle().then(() => {
      done = true;
    });
    frames.tick();
    await Promise.resolve();
    expect(done).toBe(false);
    frames.tick();
    await Promise.resolve();
    expect(done).toBe(true);
  });

  it('survives a throwing draw, reports it and still goes idle', async () => {
    const frames = fakeFrames();
    const onError = vi.fn();
    const s = new FrameScheduler(
      () => {
        throw new Error('boom');
      },
      { ...frames, onError },
    );
    s.invalidate();
    const idle = s.whenIdle();
    frames.tick();
    await idle;
    expect(onError).toHaveBeenCalledOnce();
    s.invalidate();
    expect(frames.pending).toBe(1);
  });

  it('flush draws now and cancels the pending frame', () => {
    const frames = fakeFrames();
    const draw = vi.fn();
    const s = new FrameScheduler(draw, frames);
    s.invalidate();
    s.flush();
    expect(draw).toHaveBeenCalledTimes(1);
    expect(frames.pending).toBe(0);
    s.flush();
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it('dispose cancels the frame, releases waiters and ignores later invalidations', async () => {
    const frames = fakeFrames();
    const draw = vi.fn();
    const s = new FrameScheduler(draw, frames);
    s.invalidate();
    const idle = s.whenIdle();
    s.dispose();
    await idle;
    s.invalidate();
    expect(frames.pending).toBe(0);
    expect(draw).not.toHaveBeenCalled();
  });

  it('falls back to a timer without requestAnimationFrame', async () => {
    vi.useFakeTimers();
    try {
      const draw = vi.fn();
      const s = new FrameScheduler(draw);
      s.invalidate();
      await vi.advanceTimersByTimeAsync(20);
      expect(draw).toHaveBeenCalledTimes(1);
      s.invalidate();
      s.dispose();
      await vi.advanceTimersByTimeAsync(20);
      expect(draw).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('afterAnimationFrame', () => {
  it('runs the callback in a task after the animation frame, and can cancel it', () => {
    vi.useFakeTimers();
    try {
      const rafs: (() => void)[] = [];
      vi.stubGlobal('requestAnimationFrame', (cb: () => void) => rafs.push(cb));
      vi.stubGlobal('cancelAnimationFrame', vi.fn());
      const { request, cancel } = afterAnimationFrame();
      const ran = vi.fn<() => void>();
      request(ran);
      rafs[0]?.();
      expect(ran).not.toHaveBeenCalled();
      vi.runAllTimers();
      expect(ran).toHaveBeenCalledOnce();
      const never = vi.fn<() => void>();
      const id = request(never);
      cancel(id);
      vi.runAllTimers();
      expect(never).not.toHaveBeenCalled();
      cancel(999);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });

  it('uses a timer where there is no requestAnimationFrame', () => {
    vi.useFakeTimers();
    try {
      const { request } = afterAnimationFrame();
      const ran = vi.fn<() => void>();
      request(ran);
      vi.advanceTimersByTime(20);
      expect(ran).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });
});
