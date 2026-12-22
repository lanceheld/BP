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
    ['a lone surrogate', `a${String.fromCharCode(0xd800)}b.bp`, 'ab.bp'],
    ['bidi isolates', `a${ch(0x2066)}b${ch(0x2069)}.bp`, 'ab.bp'],
    ['bidi marks', `a${ch(0x200e)}b${ch(0x200f)}c${ch(0x61c)}.bp`, 'abc.bp'],
    ['line separators', `a${ch(0x2028)}b${ch(0x2029)}c.bp`, 'abc.bp'],
    ['invisible characters', `a${ch(0x200b)}b${ch(0x2060)}c${ch(0xfeff)}d.bp`, 'abcd.bp'],
    ['a soft hyphen, a filler and a tag', `a${ch(0xad)}b${ch(0x3164)}c${ch(0xe0041)}d.bp`, 'abcd.bp'],
    ['interlinear annotation characters', `a${ch(0xfff9)}b${ch(0xfffa)}c${ch(0xfffb)}.bp`, 'abc.bp'],
    ['only a variation selector', `${ch(0xfe0f)}.bp`, 'Untitled.bp'],
    ['an extension hidden by an invisible character', `Landing.b${ch(0x200b)}p`, 'Landing.bp'],
    ['only joiners', `${ch(0x200d)}${ch(0x200c)}.bp`, 'Untitled.bp'],
    ['whitespace around it', '  Landing page.bp \t', 'Landing page.bp'],
    ['braille blanks around it', `${ch(0x2800)}Landing.bp${ch(0x2800)} ${ch(0x2800)}`, 'Landing.bp'],
    ['only braille blanks', ch(0x2800).repeat(3), 'Untitled.bp'],
    ['only braille blanks and an extension', `${ch(0x2800)}${ch(0x200d)}${ch(0x2800)}.bp`, 'Untitled.bp'],
    ['trailing dots', 'Landing.bp. ..', 'Landing.bp'],
    ['an empty name', '', 'Untitled.bp'],
    ['only dropped characters', '/:*', 'Untitled.bp'],
    ['.', '.', 'Untitled.bp'],
    ['..', '..', 'Untitled.bp'],
    ['only an extension', '.bp', 'Untitled.bp'],
  ])('%s', (_label, name, expected) => {
    expect(sanitizeName(name, BP)).toBe(expected);
  });

  it.each([
    ['an emoji joined with U+200D', `${ch(0x1f469)}${ch(0x200d)}${ch(0x1f4bb)} team.bp`],
    ['an emoji with its variation selector', `${ch(0x2764)}${ch(0xfe0f)}.bp`],
    ['Persian with U+200C', `${ch(0x645)}${ch(0x6cc)}${ch(0x200c)}${ch(0x62e)}${ch(0x648)}.bp`],
    ['Arabic', `${ch(0x62a)}${ch(0x635)}${ch(0x645)}.bp`],
    ['a braille blank between braille letters', `${ch(0x2803)}${ch(0x2800)}${ch(0x280f)}.bp`],
    ['an accent as a combining character', `Cafe${ch(0x301)}.bp`],
    ['a name that starts like a device', 'Contact.bp'],
    ['COM10', 'COM10.bp'],
    ['a device name later on', 'page.con.bp'],
    ['a leading dot', '.hidden.bp'],
  ])('keeps %s', (_label, name) => {
    expect(sanitizeName(name, BP)).toBe(name);
  });

  it.each([
    ['CON.bp', '_CON.bp'],
    ['nul', '_nul.bp'],
    ['Aux.v2.bp', '_Aux.v2.bp'],
    ['prn .bp', '_prn .bp'],
    ['com1.bp', '_com1.bp'],
    ['LPT9.bp', '_LPT9.bp'],
    [`COM${ch(0xb9)}.bp`, `_COM${ch(0xb9)}.bp`],
    ['CONOUT$.bp', '_CONOUT$.bp'],
    [`C${ch(0x200b)}ON.bp`, '_CON.bp'],
  ])('puts an underscore before the Windows device name in %s', (name, expected) => {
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

  it('looks at a bounded part of a long name, and still finds its extension', () => {
    const name = `Landing${'. '.repeat(500_000)}x.BP`; // a run of dots that isn't at the end: quadratic to trim
    const started = performance.now();

    const result = sanitizeName(name, BP);

    expect(performance.now() - started).toBeLessThan(1000); // minutes without the cap
    expect(result.startsWith('Landing. . ')).toBe(true);
    expect(result.endsWith('.BP')).toBe(true);
    expect(bytes(result)).toBe(255);
    expect(sanitizeName(`${' '.repeat(5000)}Landing.bp${'.'.repeat(5000)}`, BP)).toBe('Landing.bp');
  });

  it('adds nothing when no extension is accepted', () => {
    expect(sanitizeName('..', [])).toBe('Untitled');
    expect(sanitizeName('notes', [])).toBe('notes');
  });
});
