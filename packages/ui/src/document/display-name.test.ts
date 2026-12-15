import { describe, expect, it } from 'vitest';
import { displayName, shortDisplayName, splitExtension } from './display-name';

const ch = (code: number) => String.fromCodePoint(code);

describe('displayName', () => {
  it.each([
    ['a plain name', 'Landing.bp', 'Landing.bp'],
    ['characters that are legal on disk', 'What? <a>:b*.bp', 'What? <a>:b*.bp'],
    ['a right-to-left override', `x${ch(0x202e)}pb.exe`, 'xpb.exe'],
    ['bidi isolates and marks', `a${ch(0x2066)}b${ch(0x2069)}c${ch(0x200e)}d${ch(0x61c)}e`, 'abcde'],
    ['line breaks and tabs', 'a\nb\r\nc\td', 'a b c d'],
    ['line separators', `a${ch(0x2028)}b${ch(0x2029)}c${ch(0x85)}d`, 'a b c d'],
    ['control characters', `a${ch(0)}b${ch(0x7f)}c${ch(0x9b)}d`, 'abcd'],
    ['zero-width characters', `a${ch(0x200b)}b${ch(0x2060)}c${ch(0xfeff)}d${ch(0xad)}e`, 'abcde'],
    ['fillers and tags', `a${ch(0x3164)}b${ch(0xe0041)}c`, 'abc'],
    ['interlinear annotations', `a${ch(0xfff9)}b${ch(0xfffa)}c${ch(0xfffb)}d`, 'abcd'],
    ['runs of spaces', '  a    b  .bp ', 'a b .bp'],
    ['a run of wide spaces before the real extension', `a.bp${ch(0x2003).repeat(40)}.exe`, 'a.bp .exe'],
    ['a braille blank between words', `a${ch(0x2800)}b.bp`, 'a b.bp'],
    ['a run of braille blanks before the real extension', `Invoice.bp${ch(0x2800).repeat(45)}.exe`, 'Invoice.bp .exe'],
    ['only braille blanks', ch(0x2800).repeat(3), 'Untitled'],
    ['only braille blanks and joiners', `${ch(0x2800)}${ch(0x200d)}${ch(0x2800)}`, 'Untitled'],
    ['an empty name', '', 'Untitled'],
    ['only invisible characters', `${ch(0x202e)}${ch(0x200b)}\n`, 'Untitled'],
    ['only joiners', `${ch(0x200d)}${ch(0xfe0f)}`, 'Untitled'],
  ])('%s', (_label, name, expected) => {
    expect(displayName(name)).toBe(expected);
  });

  it.each([
    ['an emoji joined with U+200D', `${ch(0x1f469)}${ch(0x200d)}${ch(0x1f4bb)} team.bp`],
    ['emoji and text variation selectors', `${ch(0x2764)}${ch(0xfe0f)} ${ch(0x2764)}${ch(0xfe0e)}.bp`],
    ['Persian with U+200C', `${ch(0x645)}${ch(0x6cc)}${ch(0x200c)}${ch(0x62e)}${ch(0x648)}.bp`],
    ['braille letters', `${ch(0x2803)}${ch(0x280f)}.bp`],
    ['a combining accent', `Cafe${ch(0x301)}.bp`],
  ])('keeps %s', (_label, name) => {
    expect(displayName(name)).toBe(name);
  });
});

describe('shortDisplayName', () => {
  it('keeps up to 80 characters', () => {
    const name = `${'a'.repeat(77)}.bp`;
    expect(shortDisplayName(name)).toBe(name);
  });

  it('drops the middle of a longer name and keeps its extension', () => {
    const short = shortDisplayName(`${'a'.repeat(50)}${'b'.repeat(40)}${'c'.repeat(26)}.bp`);
    expect(short).toBe(`${'a'.repeat(50)}…${'c'.repeat(26)}.bp`);
    expect(short).toHaveLength(80);
  });

  it('counts code points, so it never cuts an emoji in half', () => {
    const emoji = ch(0x1f600);
    expect(shortDisplayName(emoji.repeat(80))).toBe(emoji.repeat(80));
    expect(shortDisplayName(emoji.repeat(81))).toBe(`${emoji.repeat(50)}…${emoji.repeat(29)}`);
  });
});

describe('splitExtension', () => {
  it.each([
    ['Landing.bp', 'Landing', '.bp'],
    ['LANDING.BP', 'LANDING', '.BP'],
    ['a.v2.bp', 'a.v2', '.bp'],
    ['Untitled', 'Untitled', ''],
    ['.hidden', '.hidden', ''],
    ['a.12345678', 'a', '.12345678'],
    ['a.123456789', 'a.123456789', ''],
    ['Version 1. Final', 'Version 1. Final', ''],
    ['a.', 'a.', ''],
  ])('%s', (name, stem, extension) => {
    expect(splitExtension(name)).toEqual({ stem, extension });
  });
});
