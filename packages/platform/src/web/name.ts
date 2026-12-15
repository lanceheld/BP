import type { FileType } from '../fs';

const MAX_NAME_BYTES = 255;
const FALLBACK_NAME = 'Untitled';

/** Control characters, bidi embeddings, overrides and isolates, and characters file systems reserve. */
// oxlint-disable-next-line no-control-regex
const DROPPED = /[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩<>:"/\\|?*]/g;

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

/** A file name safe to suggest in a picker or give to a download (ADR 0014 §5). */
export function sanitizeName(name: string, accept: readonly FileType[]): string {
  const clean = name.replace(DROPPED, '').replace(/^\s+|[\s.]+$/g, '');
  const extensions = accept.flatMap((type) => type.extensions.map((ext) => `.${ext}`));
  const match = extensions.find((ext) => clean.toLowerCase().endsWith(ext.toLowerCase()));
  // Keep the extension as the user wrote it ("LANDING.BP").
  const extension = match === undefined ? (extensions[0] ?? '') : clean.slice(clean.length - match.length);
  const stem = match === undefined ? clean : clean.slice(0, clean.length - match.length);
  const base = /^[\s.]*$/.test(stem) ? FALLBACK_NAME : stem;
  return truncate(base, MAX_NAME_BYTES - byteLength(extension)) + extension;
}
