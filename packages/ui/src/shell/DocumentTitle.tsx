import { displayName, splitExtension } from '../document/display-name';
import { DOC_TITLE } from '../document/strings';
import type { OsId } from './platform';

/** The document's name in the app bar. A long one shortens before its extension, and the edited marker stays. */
export function DocumentTitle({ name, edited, os }: { name: string; edited: boolean; os: OsId }) {
  const shown = displayName(name);
  const { stem, extension } = splitExtension(shown);
  return (
    <span
      role="group"
      aria-label={DOC_TITLE.label}
      title={edited ? shown + DOC_TITLE.tooltipEdited : shown}
      className="bp-doc-title"
      data-edited={edited}
      data-testid="doc-title"
    >
      <bdi className="bp-doc-stem">{stem}</bdi>
      {extension !== '' && <bdi className="bp-doc-ext">{extension}</bdi>}
      {edited && (
        <>
          <span className="bp-doc-marker" aria-hidden="true" data-testid="doc-edited-marker">
            {os === 'mac' ? '' : '*'}
          </span>
          <span className="bp-visually-hidden">{DOC_TITLE.edited}</span>
        </>
      )}
    </span>
  );
}
