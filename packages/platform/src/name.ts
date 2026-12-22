import type { FileType } from './fs';

// Shared by the web and desktop adapters; it uses no browser API.
const MAX_NAME_BYTES = 255;
const FALLBACK_NAME = 'Untitled';

/**
 * How much of a name is looked at, from each end. More than the 255 bytes that are kept, so it never changes the
 * result; it bounds the trimming below, which is quadratic, when a name comes from document content.
 */
const MAX_END_CHARS = 512;

/**
 * Control characters, lone surrogates, line separators, characters file systems reserve, and invisible characters that can disguise a
 * name: everything default-ignorable (bidi controls, zero-width characters, fillers, tags) and U+FFF9 to U+FFFB. The
 * zero-width joiner and non-joiner (U+200D, U+200C) and the emoji variation selectors (U+FE0E, U+FE0F) stay: emoji
 * sequences, Persian and Indic scripts need them.
 */
const DROPPED = /(?!\u200c|\u200d|\ufe0e|\ufe0f)[\p{Cc}\p{Cs}\p{DI}\u2028\u2029\ufff9-\ufffb<>:"/\\|?*]/gu;

/** Nothing visible: whitespace, the braille blank (U+2800), dots, joiners and variation selectors only. */
const BLANK = /^(?:\s|\u2800|\.|\u200c|\u200d|\ufe0e|\ufe0f)*$/;

/** Names Windows keeps for devices, whatever follows the first dot (`CON`, `con.v2`). */
const DEVICE_NAME = /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9\u00b9\u00b2\u00b3])\s*(?:\.|$)/i;

const byteLength = (text: string): number => new TextEncoder().encode(text).length;

/** The longest prefix of whole code points that fits in `maxBytes` of UTF-8. */
function truncate(text: string, maxBytes: number): string {
  let out = '';
  let used = 0;
  for (const char of text) {
    used += byteLength(char);
    if (used > maxBytes) {
      break;
    }
    out += char;
  }
  return out;
}

/** Keeps the start, which becomes the name, and the end, which has the extension. */
function capLength(name: string): string {
  return name.length > 2 * MAX_END_CHARS ? name.slice(0, MAX_END_CHARS) + name.slice(-MAX_END_CHARS) : name;
}

/**
 * A file name safe to suggest in a picker or give to a download (ADR 0014 §5). `fallback` is the stem used when nothing
 * visible is left.
 */
export function sanitizeName(name: string, accept: readonly FileType[], fallback = FALLBACK_NAME): string {
  const clean = capLength(name.replace(DROPPED, '').replace(/^[\s\u2800]+/, '')).replace(/[\s\u2800.]+$/, '');
  const extensions = accept.flatMap((type) => type.extensions.map((ext) => `.${ext}`));
  const match = extensions.find((ext) => clean.toLowerCase().endsWith(ext.toLowerCase()));
  // Keep the extension as the user wrote it ("LANDING.BP").
  const extension = match === undefined ? (extensions[0] ?? '') : clean.slice(clean.length - match.length);
  const stem = match === undefined ? clean : clean.slice(0, clean.length - match.length);
  const named = BLANK.test(stem) ? fallback : stem;
  const base = DEVICE_NAME.test(named) ? `_${named}` : named;
  return truncate(base, MAX_NAME_BYTES - byteLength(extension)) + extension;
}
