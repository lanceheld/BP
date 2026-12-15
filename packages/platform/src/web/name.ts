import type { FileType } from '../fs';

const MAX_NAME_BYTES = 255;
const FALLBACK_NAME = 'Untitled';

/**
 * Control characters, line separators, characters file systems reserve, and invisible characters that can disguise a
 * name: bidi marks, embeddings, overrides and isolates, the zero-width space, the word joiner and U+FEFF. The
 * zero-width joiner and non-joiner (U+200D, U+200C) stay: emoji sequences, Persian and Indic scripts need them.
 */
const DROPPED =
  // oxlint-disable-next-line no-control-regex
  /[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060\u2066-\u2069\ufeff<>:"/\\|?*]/g;

/** Nothing visible: whitespace, dots and joiners only. */
const BLANK = /^(?:\s|\.|\u200c|\u200d)*$/;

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

/** A file name safe to suggest in a picker or give to a download (ADR 0014 \u00a75). */
export function sanitizeName(name: string, accept: readonly FileType[]): string {
  const clean = name.replace(DROPPED, '').replace(/^\s+|[\s.]+$/g, '');
  const extensions = accept.flatMap((type) => type.extensions.map((ext) => `.${ext}`));
  const match = extensions.find((ext) => clean.toLowerCase().endsWith(ext.toLowerCase()));
  // Keep the extension as the user wrote it ("LANDING.BP").
  const extension = match === undefined ? (extensions[0] ?? '') : clean.slice(clean.length - match.length);
  const stem = match === undefined ? clean : clean.slice(0, clean.length - match.length);
  const named = BLANK.test(stem) ? FALLBACK_NAME : stem;
  const base = DEVICE_NAME.test(named) ? `_${named}` : named;
  return truncate(base, MAX_NAME_BYTES - byteLength(extension)) + extension;
}
