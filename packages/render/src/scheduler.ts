export interface SchedulerOptions {
  /** Defaults to `requestAnimationFrame`, or a 16 ms timer where there is none. */
  readonly request?: (callback: () => void) => number;
  readonly cancel?: (handle: number) => void;
  /** Called with an error thrown by the frame so the loop keeps working. Defaults to `console.error`. */
  readonly onError?: (error: unknown) => void;
}

/**
 * On-demand frame loop: `invalidate()` sets a dirty flag and asks for one frame if none is pending; nothing
 * runs while idle. The flag is cleared before the frame draws, so an invalidation during a draw makes
 * exactly one more frame.
 */
export class FrameScheduler {
  private dirty = false;
  private handle: number | null = null;
  private drawing = false;
  private waiters: (() => void)[] = [];
  private disposed = false;
  private readonly request: (callback: () => void) => number;
  private readonly cancel: (handle: number) => void;

  constructor(
    private readonly draw: () => void,
    private readonly options: SchedulerOptions = {},
  ) {
    const raf = typeof requestAnimationFrame === 'function';
    this.request =
      options.request ?? (raf ? (cb) => requestAnimationFrame(cb) : (cb) => setTimeout(cb, 16) as unknown as number);
    this.cancel =
      options.cancel ??
      (typeof cancelAnimationFrame === 'function' && raf
        ? (h) => cancelAnimationFrame(h)
        : (h) => clearTimeout(h as unknown as ReturnType<typeof setTimeout>));
  }

  /** Marks the frame stale and schedules a draw unless one is already pending. */
  invalidate(): void {
    if (this.disposed) {
      return;
    }
    this.dirty = true;
    if (this.handle === null && !this.drawing) {
      this.handle = this.request(() => this.frame());
    }
  }

  /** Whether a frame is waiting to be drawn or is being drawn. */
  get busy(): boolean {
    return this.dirty || this.handle !== null || this.drawing;
  }

  /** Resolves once no frame is pending or running. */
  whenIdle(): Promise<void> {
    if (!this.busy) {
      return Promise.resolve();
    }
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  /** Draws now if the frame is stale (used after a resize, so the cleared canvas never shows). */
  flush(): void {
    if (this.handle !== null) {
      this.cancel(this.handle);
      this.handle = null;
    }
    this.frame();
  }

  dispose(): void {
    this.disposed = true;
    if (this.handle !== null) {
      this.cancel(this.handle);
      this.handle = null;
    }
    this.dirty = false;
    this.release();
  }

  private frame(): void {
    this.handle = null;
    if (this.disposed || !this.dirty || this.drawing) {
      this.release();
      return;
    }
    this.dirty = false;
    this.drawing = true;
    try {
      this.draw();
    } catch (error) {
      (this.options.onError ?? console.error)(error);
    } finally {
      this.drawing = false;
    }
    if (this.dirty && this.handle === null) {
      // Invalidated during the draw: exactly one more frame.
      this.handle = this.request(() => this.frame());
    }
    this.release();
  }

  private release(): void {
    if (this.busy) {
      return;
    }
    const waiters = this.waiters;
    this.waiters = [];
    for (const resolve of waiters) {
      resolve();
    }
  }
}

/**
 * Frame timing that draws in a task right after the animation-frame callback, not inside it. CI showed that
 * headless WebKit never presents a WebGL canvas that was drawn during the rAF phase (the surface held the
 * right pixels, the screenshot stayed at the earlier clear), while drawing in a task or in a ResizeObserver
 * callback is presented. Frames stay aligned with the display and are still coalesced by the scheduler.
 */
export function afterAnimationFrame(): Required<Pick<SchedulerOptions, 'request' | 'cancel'>> {
  let next = 1;
  const pending = new Map<number, { raf: number; timer: ReturnType<typeof setTimeout> | undefined }>();
  return {
    request(callback) {
      const id = next++;
      const entry: { raf: number; timer: ReturnType<typeof setTimeout> | undefined } = { raf: 0, timer: undefined };
      const run = (): void => {
        pending.delete(id);
        callback();
      };
      if (typeof requestAnimationFrame === 'function') {
        entry.raf = requestAnimationFrame(() => {
          entry.timer = setTimeout(run, 0);
        });
      } else {
        entry.timer = setTimeout(run, 16);
      }
      pending.set(id, entry);
      return id;
    },
    cancel(id) {
      const entry = pending.get(id);
      if (entry !== undefined) {
        if (entry.raf !== 0) {
          cancelAnimationFrame(entry.raf);
        }
        clearTimeout(entry.timer);
        pending.delete(id);
      }
    },
  };
}
