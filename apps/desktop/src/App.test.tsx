import { createTauriPlatform } from '@bp/platform/tauri';
import { App } from '@bp/ui';
import { cleanup, render, screen } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('desktop app', () => {
  it('mounts an empty canvas and asks Rust, once, to hold the window open', () => {
    // What Tauri puts in the page, for the real `invoke` and `Channel`.
    const invoke = vi.fn<(cmd: string, args: { onRequest: unknown }) => Promise<null>>(async () => null);
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke, transformCallback: () => 5 });

    render(
      <StrictMode>
        <App platform={createTauriPlatform()} load={() => new Promise(() => {})} />
      </StrictMode>,
    );

    expect(screen.getByTestId('canvas').tagName).toBe('CANVAS');
    expect(invoke).toHaveBeenCalledOnce();
    const [cmd, args] = invoke.mock.calls[0] ?? [];
    expect(cmd).toBe('window_guard_close');
    expect(JSON.stringify(args)).toBe('{"onRequest":"__CHANNEL__:5"}');
  });
});
