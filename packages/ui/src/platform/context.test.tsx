// @vitest-environment jsdom
import { createWebPlatform } from '@bp/platform/web';
import { cleanup, render, screen } from '@testing-library/react';
import { isValidElement } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { PlatformContext, usePlatform } from './context';

afterEach(cleanup);

function Kind() {
  return <span data-testid="kind">{usePlatform().kind}</span>;
}

describe('usePlatform', () => {
  it('returns the provided platform', () => {
    const platform = createWebPlatform();
    function Same() {
      return <span data-testid="same">{String(usePlatform() === platform)}</span>;
    }

    render(
      <PlatformContext.Provider value={platform}>
        <Same />
        <Kind />
      </PlatformContext.Provider>,
    );

    expect(screen.getByTestId('same').textContent).toBe('true');
    expect(screen.getByTestId('kind').textContent).toBe('web');
  });

  it('throws outside a provider', () => {
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      expect(() => render(<Kind />)).toThrow(/usePlatform\(\) needs a platform/);
    } finally {
      quiet.mockRestore();
    }
  });
});

describe('App', () => {
  it('provides the injected platform to everything it renders', () => {
    const platform = createWebPlatform();

    const root = App({ platform, load: () => new Promise(() => {}) });

    expect(isValidElement(root)).toBe(true);
    expect(root.type).toBe(PlatformContext.Provider);
    expect((root.props as { value: unknown }).value).toBe(platform);
  });
});
