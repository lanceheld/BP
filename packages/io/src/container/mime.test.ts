import { RESOURCE_KINDS } from '@bp/model';
import { describe, expect, it } from 'vitest';
import { fakeResourceBytes } from '../testing/zip';
import { compressionFor, isAllowedMime, matchesMime, RESOURCE_MIME_TYPES, sniffMime } from './mime';

const bytes = (...values: (number | string)[]): Uint8Array =>
  new Uint8Array(values.flatMap((v) => (typeof v === 'string' ? Array.from(v, (c) => c.charCodeAt(0)) : [v])));

describe('sniffMime', () => {
  it.each([
    ['image/png', bytes(0x89, 'PNG', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0)],
    ['image/jpeg', bytes(0xff, 0xd8, 0xff, 0xdb)],
    ['image/gif', bytes('GIF87a', 1, 0)],
    ['image/gif', bytes('GIF89a', 1, 0)],
    ['image/webp', bytes('RIFF', 1, 2, 3, 4, 'WEBPVP8L')],
    ['video/mp4', bytes(0, 0, 0, 0x20, 'ftypmp42')],
    ['font/ttf', bytes(0, 1, 0, 0, 0, 0x10)],
    ['font/ttf', bytes('true', 0, 0)],
    ['font/otf', bytes('OTTO', 0, 0)],
    ['font/woff', bytes('wOFF', 0, 1)],
    ['font/woff2', bytes('wOF2', 0, 1)],
    ['application/json', bytes('{"v":"5.7"}')],
    ['application/json', bytes(' \t\r\n{}')],
  ])('recognizes %s', (mime, input) => {
    expect(sniffMime(input)).toBe(mime);
  });

  it('recognizes every allowed type from the test helper bytes', () => {
    for (const kind of RESOURCE_KINDS) {
      for (const mime of RESOURCE_MIME_TYPES[kind]) {
        expect(sniffMime(fakeResourceBytes(mime, 1))).toBe(mime);
      }
    }
  });

  it.each([
    ['HTML', bytes('<!doctype html><html><body></body></html>')],
    ['SVG', bytes('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
    ['SVG with an XML prolog', bytes('<?xml version="1.0"?><svg/>')],
    ['empty input', bytes()],
    ['whitespace only', bytes('   ')],
    ['3 bytes of a PNG signature', bytes(0x89, 'PN')],
    ['3 bytes of a GIF signature', bytes('GIF')],
    ['RIFF that is not WEBP', bytes('RIFF', 1, 2, 3, 4, 'WAVEfmt ')],
    ['a zip', bytes('PK', 3, 4, 0, 0, 0, 0)],
    ['a JSON array', bytes('[1,2]')],
  ])('returns undefined for %s', (_, input) => {
    expect(sniffMime(input)).toBeUndefined();
  });
});

describe('matchesMime (System Architect review of #142)', () => {
  it('accepts JSON whose bytes 4-7 are ftyp as application/json, and sniffs it as JSON', () => {
    const json = bytes('{"abftyp":1}');
    expect(matchesMime(json, 'application/json')).toBe(true);
    expect(sniffMime(json)).toBe('application/json');
  });

  it('checks only the signatures of the declared type', () => {
    for (const kind of RESOURCE_KINDS) {
      for (const mime of RESOURCE_MIME_TYPES[kind]) {
        const own = fakeResourceBytes(mime, 2);
        expect(matchesMime(own, mime)).toBe(true);
        const others = Object.values(RESOURCE_MIME_TYPES)
          .flat()
          .filter((other) => other !== mime);
        expect(others.filter((other) => matchesMime(own, other))).toEqual([]);
      }
    }
  });

  it('never matches an unknown or disallowed type', () => {
    expect(matchesMime(bytes('<svg/>'), 'image/svg+xml')).toBe(false);
    expect(matchesMime(bytes(0x89, 'PNG', 0x0d, 0x0a, 0x1a, 0x0a), 'image/apng')).toBe(false);
    expect(matchesMime(bytes(), 'application/json')).toBe(false);
  });
});

describe('RESOURCE_MIME_TYPES', () => {
  it('allows exactly the types of ADR 0012 §6', () => {
    expect(RESOURCE_MIME_TYPES).toEqual({
      image: ['image/png', 'image/jpeg', 'image/gif', 'image/webp'],
      video: ['video/mp4'],
      lottie: ['application/json'],
      font: ['font/ttf', 'font/otf', 'font/woff', 'font/woff2'],
    });
    expect(Object.isFrozen(RESOURCE_MIME_TYPES.image)).toBe(true);
  });

  it.each([
    ['image', 'image/svg+xml', false],
    ['image', 'text/html', false],
    ['image', 'video/mp4', false],
    ['image', 'IMAGE/PNG', false],
    ['video', 'video/mp4', true],
    ['font', 'font/woff2', true],
  ] as const)('isAllowedMime(%s, %s) is %s', (kind, mime, allowed) => {
    expect(isAllowedMime(kind, mime)).toBe(allowed);
  });

  it('stores images and video, deflates lottie and fonts', () => {
    expect(RESOURCE_KINDS.map(compressionFor)).toEqual([0, 0, 6, 6]);
  });
});
