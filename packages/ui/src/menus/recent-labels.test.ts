import type { RecentFile } from '@bp/platform';
import { describe, expect, it } from 'vitest';
import { FOLDER_SEPARATOR, MAX_FOLDER_SUFFIX, recentLabels, recentTitle } from './recent-labels';

const RLO = String.fromCodePoint(0x202e);
const at = (name: string, location?: string): RecentFile => ({
  id: name,
  name,
  openedAt: 1,
  ...(location !== undefined && { location }),
});
const dash = (name: string, folder: string) => `${name}${FOLDER_SEPARATOR}${folder}`;

describe('recentLabels (docs/ui/open-recent.md section 2)', () => {
  it('shows a unique name alone', () => {
    expect(recentLabels([at('A.bp', '/x'), at('B.bp', '/x')], 'mac')).toEqual(['A.bp', 'B.bp']);
  });

  it('adds the parent folder to every entry whose label another one has', () => {
    const entries = [at('Index.bp', '/Users/me/Mobile'), at('Other.bp', '/a'), at('Index.bp', '/Users/me/Web')];
    expect(recentLabels(entries, 'mac')).toEqual([dash('Index.bp', 'Mobile'), 'Other.bp', dash('Index.bp', 'Web')]);
  });

  it('adds folders from the right until they differ', () => {
    const entries = [
      at('Checkout.bp', '/Users/me/App/Mobile'),
      at('Checkout.bp', '/Users/me/Site/Mobile'),
      at('Checkout.bp', '/Users/me/Web'),
    ];
    expect(recentLabels(entries, 'linux')).toEqual([
      dash('Checkout.bp', 'App/Mobile'),
      dash('Checkout.bp', 'Site/Mobile'),
      dash('Checkout.bp', 'me/Web'),
    ]);
  });

  it('uses backslashes on Windows, and takes either separator there', () => {
    const entries = [at('A.bp', 'C:\\Users\\me\\App\\Mobile'), at('A.bp', 'C:/Users/me/Site/Mobile')];
    expect(recentLabels(entries, 'windows')).toEqual([dash('A.bp', 'App\\Mobile'), dash('A.bp', 'Site\\Mobile')]);
  });

  it('compares the shown labels: names that clean to the same text are told apart', () => {
    const entries = [at(`Land${RLO}ing.bp`, '/one'), at('Landing.bp', '/two')];
    expect(recentLabels(entries, 'mac')).toEqual([dash('Landing.bp', 'one'), dash('Landing.bp', 'two')]);
  });

  it('cleans folder names and leaves out folders with nothing visible', () => {
    const entries = [at('A.bp', `/Users/${RLO}ev\u0000il/\u200b/Mobile`), at('A.bp', '/Users/good/Mobile')];
    expect(recentLabels(entries, 'mac')).toEqual([dash('A.bp', 'evil/Mobile'), dash('A.bp', 'good/Mobile')]);
  });

  it('has no folder on the web, where there are no locations', () => {
    expect(recentLabels([at('A.bp'), at('A.bp')], 'mac')).toEqual(['A.bp', 'A.bp']);
  });

  it('gives equal locations the same whole suffix, without looping', () => {
    expect(recentLabels([at('A.bp', '/x/y'), at('A.bp', '/x/y')], 'mac')).toEqual([
      dash('A.bp', 'x/y'),
      dash('A.bp', 'x/y'),
    ]);
  });

  it('bounds a long suffix, keeping its start, so a label stays under 200 characters', () => {
    const long = 'f'.repeat(255);
    const name = `${'n'.repeat(252)}.bp`;
    const labels = recentLabels([at(name, `/${long}`), at(name, `/x${long}`)], 'mac');
    for (const label of labels) {
      expect(Array.from(label).length).toBeLessThan(200);
      expect(label.endsWith('…')).toBe(true);
    }
    const suffix = (labels[1] as string).split(FOLDER_SEPARATOR)[1] as string;
    expect(Array.from(suffix)).toHaveLength(MAX_FOLDER_SUFFIX);
    expect(suffix.startsWith('xf')).toBe(true);
  });
});

describe('recentTitle', () => {
  it('is the full path on desktop, cleaned and not shortened', () => {
    const folder = 'f'.repeat(300);
    expect(recentTitle(at('A.bp', `/Users/${folder}`), 'mac')).toBe(`/Users/${folder}/A.bp`);
    expect(recentTitle(at(`A${RLO}.bp`, '/Us\u0007ers'), 'mac')).toBe('/Users/A.bp');
    expect(recentTitle(at('A.bp', '/'), 'linux')).toBe('/A.bp');
    expect(recentTitle(at('A.bp', 'C:\\Docs'), 'windows')).toBe('C:\\Docs\\A.bp');
    expect(recentTitle(at('A.bp', 'C:\\'), 'windows')).toBe('C:\\A.bp');
  });

  it('is undefined on the web', () => {
    expect(recentTitle(at('A.bp'), 'mac')).toBeUndefined();
  });
});
