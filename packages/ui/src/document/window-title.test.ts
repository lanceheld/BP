import { describe, expect, it } from 'vitest';
import type { DocumentSessionState } from './session';
import { windowTitle } from './window-title';

const state = (name: string | null, edited: boolean): DocumentSessionState => ({
  name: name ?? 'Untitled',
  handle: name === null ? null : { name },
  fileName: name,
  edited,
  canRevert: false,
  busy: null,
  resources: new Map(),
});

describe('windowTitle', () => {
  it.each([
    ['clean, untitled', null, false, 'Blank Page', 'Blank Page'],
    ['clean, with a file', 'Landing.bp', false, 'Landing.bp - Blank Page', 'Landing.bp - Blank Page'],
    ['edited, untitled', null, true, '* Untitled - Blank Page', '• Untitled - Blank Page'],
    ['edited, with a file', 'Landing.bp', true, '* Landing.bp - Blank Page', '• Landing.bp - Blank Page'],
    ['a file called Untitled', 'Untitled', false, 'Untitled - Blank Page', 'Untitled - Blank Page'],
  ])('%s', (_label, name, edited, other, mac) => {
    expect(windowTitle(state(name, edited), 'windows')).toBe(other);
    expect(windowTitle(state(name, edited), 'linux')).toBe(other);
    expect(windowTitle(state(name, edited), 'mac')).toBe(mac);
  });

  it.each(['$&.bp', "$'$`$$.bp", '{name}.bp'])('shows %s as it is', (name) => {
    expect(windowTitle(state(name, false), 'linux')).toBe(`${name} - Blank Page`);
  });

  it('cleans the name', () => {
    expect(windowTitle(state(`x${String.fromCodePoint(0x202e)}pb.exe`, false), 'mac')).toBe('xpb.exe - Blank Page');
  });
});
