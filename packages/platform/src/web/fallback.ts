import type { FileType } from '../fs';
import { toFsError } from './errors';
import { FILE_MIME } from './fsa';

/** What the fallback uses of `window`. */
export interface FallbackEnv {
  readonly document: Document;
  readonly URL: Pick<typeof URL, 'createObjectURL' | 'revokeObjectURL'>;
  setTimeout(handler: () => void, timeout: number): unknown;
}

/** Revoking at once works in Chromium but isn't verified in Firefox or Safari. */
export const REVOKE_DELAY_MS = 60_000;

/** Shows the browser's file chooser through a hidden input. `null` means the user cancelled. */
export function pickFile(env: FallbackEnv, accept: readonly FileType[]): Promise<File | null> {
  return new Promise((resolve, reject) => {
    const input = env.document.createElement('input');
    input.type = 'file';
    input.accept = accept.flatMap((type) => type.extensions.map((ext) => `.${ext}`)).join(',');
    input.hidden = true;
    const finish = (file: File | null) => {
      input.remove();
      resolve(file);
    };
    input.addEventListener('change', () => finish(input.files?.[0] ?? null));
    input.addEventListener('cancel', () => finish(null));
    env.document.body.append(input);
    try {
      // Not click(): without a user activation that does nothing, and this promise would never settle.
      input.showPicker();
    } catch (error) {
      input.remove();
      reject(toFsError(error, 'Could not show the file chooser'));
    }
  });
}

/** Hands `bytes` to the browser as a download and returns them as a Blob. */
export function download(env: FallbackEnv, bytes: Uint8Array<ArrayBuffer>, name: string): Blob {
  try {
    const blob = new Blob([bytes], { type: FILE_MIME });
    const url = env.URL.createObjectURL(blob);
    env.setTimeout(() => env.URL.revokeObjectURL(url), REVOKE_DELAY_MS);
    const link = env.document.createElement('a');
    link.href = url;
    link.download = name;
    link.hidden = true;
    env.document.body.append(link);
    link.click();
    link.remove();
    return blob;
  } catch (error) {
    throw toFsError(error, 'Could not download the file');
  }
}
