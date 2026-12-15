import { createWebPlatform } from '@bp/platform/web';
import { App } from '@bp/ui';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

afterEach(cleanup);

describe('web app', () => {
  it('mounts an empty canvas', () => {
    render(<App platform={createWebPlatform()} load={() => new Promise(() => {})} />);
    expect(screen.getByTestId('canvas').tagName).toBe('CANVAS');
  });
});
