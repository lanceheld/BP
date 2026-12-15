import type { OsId } from '../shell/platform';
import { displayName } from './display-name';
import type { DocumentSessionState } from './session';
import { APP_NAME, TITLE_WITH_NAME } from './strings';

/** The browser tab's title. The marker comes first, because tabs cut off the end. */
export function windowTitle({ name, handle, edited }: DocumentSessionState, os: OsId): string {
  if (handle === null && !edited) {
    return APP_NAME;
  }
  const title = TITLE_WITH_NAME.replace('{name}', () => displayName(name)); // a function: `$&` in a name stays
  return edited ? `${os === 'mac' ? '•' : '*'} ${title}` : title;
}
