import type { ResourceKind } from '@bp/model';

/** Allowed MIME types per resource kind (ADR 0012 §6, #84). Anything else, SVG included, is refused. */
export const RESOURCE_MIME_TYPES: Readonly<Record<ResourceKind, readonly string[]>> = Object.freeze({
  image: Object.freeze(['image/png', 'image/jpeg', 'image/gif', 'image/webp']),
  video: Object.freeze(['video/mp4']),
  lottie: Object.freeze(['application/json']),
  font: Object.freeze(['font/ttf', 'font/otf', 'font/woff', 'font/woff2']),
});

export function isAllowedMime(kind: ResourceKind, mime: string): boolean {
  return RESOURCE_MIME_TYPES[kind].includes(mime);
}

/** `pattern` at `offset`; `undefined` in the pattern matches any byte. */
function matches(bytes: Uint8Array, pattern: readonly (number | undefined)[], offset = 0): boolean {
  if (bytes.length < offset + pattern.length) {
    return false;
  }
  return pattern.every((b, i) => b === undefined || bytes[offset + i] === b);
}

const ascii = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0));

const SIGNATURES: readonly { mime: string; pattern: readonly (number | undefined)[]; offset?: number }[] = [
  { mime: 'image/png', pattern: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { mime: 'image/jpeg', pattern: [0xff, 0xd8, 0xff] },
  { mime: 'image/gif', pattern: ascii('GIF87a') },
  { mime: 'image/gif', pattern: ascii('GIF89a') },
  { mime: 'image/webp', pattern: [...ascii('RIFF'), undefined, undefined, undefined, undefined, ...ascii('WEBP')] },
  { mime: 'video/mp4', pattern: ascii('ftyp'), offset: 4 },
  { mime: 'font/ttf', pattern: [0x00, 0x01, 0x00, 0x00] },
  { mime: 'font/ttf', pattern: ascii('true') },
  { mime: 'font/otf', pattern: ascii('OTTO') },
  { mime: 'font/woff', pattern: ascii('wOFF') },
  { mime: 'font/woff2', pattern: ascii('wOF2') },
];

/** JSON whitespace: space, tab, LF, CR. */
const isJsonSpace = (b: number): boolean => b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d;

/** The first non-whitespace byte is `{`. No binary signature in the table starts with `{`. */
function looksLikeJsonObject(bytes: Uint8Array): boolean {
  let i = 0;
  while (i < bytes.length && isJsonSpace(bytes[i] as number)) {
    i += 1;
  }
  return bytes[i] === 0x7b;
}

/**
 * Whether `bytes` carry the magic bytes of the declared `mime` (ADR 0012 §6). Only that type's signatures are
 * checked, so a Lottie file whose bytes 4–7 happen to be `ftyp` is still JSON. Lottie (`application/json`) only
 * needs `{` as the first non-whitespace byte; the renderer does the full parse. Unknown types never match.
 */
export function matchesMime(bytes: Uint8Array, mime: string): boolean {
  if (mime === 'application/json') {
    return looksLikeJsonObject(bytes);
  }
  return SIGNATURES.some((s) => s.mime === mime && matches(bytes, s.pattern, s.offset));
}

/**
 * The allowed MIME type that `bytes` look like, from their magic bytes, or `undefined` (for import, which has no
 * declared type). A JSON object wins over the binary signatures, which never start with `{`.
 */
export function sniffMime(bytes: Uint8Array): string | undefined {
  if (looksLikeJsonObject(bytes)) {
    return 'application/json';
  }
  return SIGNATURES.find(({ pattern, offset }) => matches(bytes, pattern, offset))?.mime;
}

/** Deflate level for a resource kind (ADR 0012 §1): images and video are already compressed, so stored. */
export function compressionFor(kind: ResourceKind): 0 | 6 {
  return kind === 'image' || kind === 'video' ? 0 : 6;
}
