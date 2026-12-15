import type { OsId } from '../shell/platform';
import { displayName } from './display-name';
import type { DocumentSessionState } from './session';
import { APP_NAME } from './strings';

/** The browser tab's title. The marker comes first, because tabs cut off the end. */
export function windowTitle({ name, handle, edited }: DocumentSessionState, os: OsId): string {
  if (handle === null && !edited) {
    return APP_NAME;
  }
  const title = `${displayName(name)} - ${APP_NAME}`;
  return edited ? `${os === 'mac' ? '•' : '*'} ${title}` : title;
}
