import { ICONS, type IconId, type IconNode } from './icons';

export type IconSize = 'sm' | 'md' | 'lg';

export interface IconProps {
  id: IconId;
  /** `sm` 16px (inline glyphs), `md` 20px (default), `lg` 24px (empty states, dialogs). */
  size?: IconSize;
}

/** Decorative inline icon. Color is inherited through `currentColor`; the owning control carries the name. */
export function Icon({ id, size = 'md' }: IconProps) {
  const nodes: readonly IconNode[] = ICONS[id];
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={`bp-icon bp-icon-${size}`}
      data-icon={id}
    >
      {nodes.map(([Tag, attrs], i) => (
        <Tag key={i} {...attrs} />
      ))}
    </svg>
  );
}
