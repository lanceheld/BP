import { describe, expect, it } from 'vitest';
import { sanitizeName } from './name';

const BP = [{ description: 'Blank Page document', extensions: ['bp', 'bpx'] }];
const ch = (code: number) => String.fromCodePoint(code);
const bytes = (text: string) => new TextEncoder().encode(text).length;

describe('sanitizeName', () => {
  it.each([
    ['a plain name', 'Landing.bp', 'Landing.bp'],
    ['a missing extension', 'Landing', 'Landing.bp'],
    ['a dot in the name', 'a.v2', 'a.v2.bp'],
    ['an upper-case extension', 'LANDING.BP', 'LANDING.BP'],
    ['another accepted extension', 'Landing.bpx', 'Landing.bpx'],
    ['path separators', '../../etc\\Landing.bp', '....etcLanding.bp'],
    ['reserved characters', '<L>a:n"d|i?n*g.bp', 'Landing.bp'],
    ['control characters', `${ch(0)}Lan${ch(10)}d${ch(0x7f)}in${ch(0x85)}g.bp`, 'Landing.bp'],
    ['bidi embeddings and overrides', `a${ch(0x202a)}b${ch(0x202e)}pb.exe`, 'abpb.exe.bp'],
    ['bidi isolates', `a${ch(0x2066)}b${ch(0x2069)}.bp`, 'ab.bp'],
    ['whitespace around it', '  Landing page.bp \t', 'Landing page.bp'],
    ['trailing dots', 'Landing.bp. ..', 'Landing.bp'],
    ['an empty name', '', 'Untitled.bp'],
    ['only dropped characters', '/:*', 'Untitled.bp'],
    ['.', '.', 'Untitled.bp'],
    ['..', '..', 'Untitled.bp'],
    ['only an extension', '.bp', 'Untitled.bp'],
  ])('%s', (_label, name, expected) => {
    expect(sanitizeName(name, BP)).toBe(expected);
  });

  it('caps the name at 255 UTF-8 bytes, on a character boundary, keeping the extension', () => {
    expect(sanitizeName('a'.repeat(400), BP)).toBe(`${'a'.repeat(252)}.bp`);
    const exact = `${'a'.repeat(252)}.bp`;
    expect(sanitizeName(exact, BP)).toBe(exact);

    const emoji = ch(0x1f600); // 4 bytes
    const capped = sanitizeName(`a${emoji.repeat(100)}.BP`, BP);
    expect(capped).toBe(`a${emoji.repeat(62)}.BP`); // 1 + 62 * 4 + 3 = 252; one more would be 256
    expect(bytes(capped)).toBeLessThanOrEqual(255);
  });

  it('adds nothing when no extension is accepted', () => {
    expect(sanitizeName('..', [])).toBe('Untitled');
    expect(sanitizeName('notes', [])).toBe('notes');
  });
});
