import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import { createFakePlatform } from './testing/fake-platform';

describe('App', () => {
  it('renders the canvas', () => {
    const html = renderToStaticMarkup(<App platform={createFakePlatform()} />);
    expect(html).toContain('<canvas aria-label="Design canvas" data-testid="canvas"');
    expect(html).toMatch(/data-testid="canvas-area"[^>]*><div class="bp-canvas-host"><canvas/);
  });
});
