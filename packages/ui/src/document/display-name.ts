import { UNTITLED } from './strings';

/** Line breaks, tabs and the braille blank (U+2800), which looks like a space but isn't one. They become spaces. */
const LIKE_SPACE = /[\t\n\v\f\r\u0085\u2028\u2029\u2800]/g;

/**
 * Control, default-ignorable (bidi controls, zero-width characters, fillers) and interlinear annotation characters.
 * Joiners (U+200C, U+200D) and emoji variation selectors (U+FE0E, U+FE0F) stay: Persian, Indic scripts and emoji need
 * them.
 */
const INVISIBLE = /(?!\u200c|\u200d|\ufe0e|\ufe0f)[\p{Cc}\p{DI}\ufff9-\ufffb]/gu;

/** Nothing to see: only spaces, joiners and variation selectors. */
const BLANK = /^(?:\s|\u200c|\u200d|\ufe0e|\ufe0f)*$/;

const MAX_SHORT = 80;
const SHORT_HEAD = 50;
const SHORT_TAIL = 29;

/**
 * A file name as it may be shown (#149 S2, ADR 0015 §5). Names come from disk and can hide or reorder text. Never
 * write the result back to a handle. In markup, put it in a `<bdi>`.
 */
export function displayName(name: string): string {
  return visibleText(name) ?? UNTITLED;
}

/** {@link displayName}'s cleaning for any text from disk (a folder name, a path); null if nothing visible is left. */
export function visibleText(text: string): string | null {
  const clean = text
    .replace(LIKE_SPACE, ' ')
    .replace(INVISIBLE, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return BLANK.test(clean) ? null : clean;
}

/** {@link displayName} for dialogs and toasts: a long name loses its middle, so the extension stays. */
export function shortDisplayName(name: string): string {
  const shown = displayName(name);
  const chars = Array.from(shown);
  return chars.length > MAX_SHORT
    ? `${chars.slice(0, SHORT_HEAD).join('')}…${chars.slice(-SHORT_TAIL).join('')}`
    : shown;
}

/** Splits off a short extension, with its dot, so the app bar can shorten the name and keep it: `Landing` + `.bp`. */
export function splitExtension(shown: string): { stem: string; extension: string } {
  const match = /^(.+)(\.[^\s.]{1,8})$/su.exec(shown);
  return match === null ? { stem: shown, extension: '' } : { stem: match[1] as string, extension: match[2] as string };
}
