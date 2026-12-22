import { describe, expect, it } from 'vitest';
import { cleanRecoveredName } from './recovery-name';

const ch = (code: number) => String.fromCodePoint(code);

describe('cleanRecoveredName', () => {
  it.each<[string, string | null, string | null]>([
    ['no name', null, null],
    ['a plain name', 'Landing.bp', 'Landing.bp'],
    ['a name a user gave', 'Untitled.bp', 'Untitled.bp'],
    ['a missing extension', 'Landing', 'Landing.bp'],
    ['separators', 'a/b\\c.bp', 'abc.bp'],
    ['a path', '../../Landing.bp', '....Landing.bp'],
    ['..', '..', null],
    ['an empty name', '', null],
    ['spaces', '   ', null],
    ['only an extension', '.bp', null],
    ['only an upper-case extension', '.BP', null],
    ['only bidi controls', `${ch(0x202e)}${ch(0x2066)}`, null],
    ['only bidi controls and an extension', `${ch(0x202e)}.bp`, null],
    ['a right-to-left override', `Landing${ch(0x202e)}pb.exe`, 'Landingpb.exe.bp'],
    ['a Windows device', 'CON.bp', '_CON.bp'],
  ])('%s', (_label, name, expected) => {
    expect(cleanRecoveredName(name)).toBe(expected);
  });

  it.each([
    0x61c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0, 0x1f, 0x7f, 0x80,
    0x9f,
  ])('removes U+%s', (code) => {
    expect(cleanRecoveredName(`a${ch(code)}b.bp`)).toBe('ab.bp');
  });

  it('keeps an emoji joined with a zero-width joiner', () => {
    const name = `${ch(0x1f469)}${ch(0x200d)}${ch(0x1f4bb)}.bp`;
    expect(cleanRecoveredName(name)).toBe(name);
  });

  it('caps a long name at 255 UTF-8 bytes', () => {
    expect(cleanRecoveredName('a'.repeat(300))).toBe(`${'a'.repeat(252)}.bp`);
  });
});
