import { createTauriPlatform } from '@bp/platform/tauri';
import { App } from '@bp/ui';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

afterEach(cleanup);

describe('desktop app', () => {
  it('mounts an empty canvas', () => {
    render(<App platform={createTauriPlatform()} load={() => new Promise(() => {})} />);
    expect(screen.getByTestId('canvas').tagName).toBe('CANVAS');
  });
});
