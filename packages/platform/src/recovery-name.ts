// Names read from or stored in a recovery copy are untrusted: they reach the restore prompt, where a bidi override can
// disguise one, and the Save dialog's suggested name (ADR 0021 9b.6).
import type { FileType } from './fs';
import { sanitizeName } from './name';

const BP_ACCEPT: readonly FileType[] = [{ description: 'Blank Page document', extensions: ['bp'] }];

/** A recovered document's name made safe to show and suggest; null if there is none or nothing visible is left. */
export function cleanRecoveredName(name: string | null): string | null {
  if (name === null) {
    return null;
  }
  const clean = sanitizeName(name, BP_ACCEPT, '');
  // Only the extension: there was no name.
  return clean.toLowerCase() === '.bp' ? null : clean;
}
