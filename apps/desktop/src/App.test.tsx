import { createTauriPlatform } from '@bp/platform/tauri';
import { App } from '@bp/ui';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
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

  it('sends the macOS menu bar once, also in StrictMode, and has no hamburger (ADR 0018)', async () => {
    window.history.replaceState(null, '', '/?os=mac');
    const invoke = vi.fn<(cmd: string, args: { nodes?: { kind: string; label?: string }[] }) => Promise<null>>(
      async () => null,
    );
    vi.stubGlobal('__TAURI_INTERNALS__', { invoke, transformCallback: () => 5 });

    render(
      <StrictMode>
        <App platform={createTauriPlatform()} load={() => new Promise(() => {})} />
      </StrictMode>,
    );
    await waitFor(() => expect(invoke.mock.calls.map(([cmd]) => cmd)).toContain('menu_set'));

    const sets = invoke.mock.calls.filter(([cmd]) => cmd === 'menu_set');
    expect(sets).toHaveLength(1);
    const [, args] = sets[0] ?? [];
    expect(JSON.stringify(args)).toContain('"onCommand":"__CHANNEL__:5"');
    expect(args?.nodes?.map((node) => node.label)).toEqual([
      'Blank Page',
      'File',
      'Edit',
      'Object',
      'Plugins',
      'View',
      'Window',
      'Help',
    ]);
    expect(screen.queryByTestId('app-menu-button')).toBeNull();
    // Opening a document would update the items, but nothing else is sent for a state that hasn't changed.
    expect(invoke.mock.calls.map(([cmd]) => cmd).filter((cmd) => cmd === 'menu_update')).toEqual([]);
  });
});
