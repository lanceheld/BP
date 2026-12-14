import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import iconsDoc from '../../../../docs/ui/icons.md?raw';
import { Icon } from './Icon';
import { ICON_IDS, ICONS, type IconId } from './icons';

/** Ids listed in the spec's inventory tables (first column, backticked). */
function docIds(): string[] {
  const inventory = iconsDoc.split('## 2. Inventory')[1]!.split('### 2.5')[0]!;
  return [...inventory.matchAll(/^\| `([a-z-]+)`/gm)].map((m) => m[1]!);
}

const markup = (id: IconId) => renderToStaticMarkup(<Icon id={id} />);

describe('icon registry', () => {
  it('has exactly the ids listed in docs/ui/icons.md', () => {
    const fromDoc = docIds();
    expect(fromDoc.length).toBeGreaterThan(0);
    expect(new Set(fromDoc).size).toBe(fromDoc.length);
    expect([...ICON_IDS].sort()).toEqual([...fromDoc].sort());
  });

  it.each(ICON_IDS)('%s has geometry', (id) => {
    expect(ICONS[id].length).toBeGreaterThan(0);
  });

  it.each(ICON_IDS)('%s is a clean, themeable 24x24 drawing', (id) => {
    const svg = markup(id);
    expect(svg).toContain('viewBox="0 0 24 24"');
    expect(svg.match(/^<svg[^>]*>/)![0]).not.toMatch(/\s(?:width|height)=/);
    for (const [, value] of svg.matchAll(/\s(?:stroke|fill)="([^"]*)"/g)) {
      expect(['currentColor', 'none']).toContain(value);
    }
    expect(svg).not.toMatch(/<image|<script|<foreignObject|<style|<title|<use|<linearGradient|<radialGradient/i);
    expect(svg).not.toMatch(/\sstyle=|\sclass="(?!bp-icon)|\sid=|\stransform=|opacity/i);
    expect(svg).not.toMatch(/#[0-9a-f]{3,8}\b|rgb|hsl|url\(|href/i);
  });
});

describe('<Icon>', () => {
  it('is decorative: aria-hidden, not focusable, no title', () => {
    const svg = markup('tool-select');
    expect(svg).toContain('aria-hidden="true"');
    expect(svg).toContain('focusable="false"');
    expect(svg).not.toContain('<title');
  });

  it('maps size to a class backed by the size tokens (default md)', () => {
    expect(markup('add')).toContain('bp-icon-md');
    expect(renderToStaticMarkup(<Icon id="add" size="sm" />)).toContain('bp-icon-sm');
    expect(renderToStaticMarkup(<Icon id="add" size="lg" />)).toContain('bp-icon-lg');
  });
});
