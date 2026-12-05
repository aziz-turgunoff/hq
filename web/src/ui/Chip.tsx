import type { ReactNode } from 'react';
import { Icon, type IconName } from './icons';

export interface ChipProps {
  children: ReactNode;
  selected?: boolean;
  onClick?: () => void;
  icon?: IconName;
}

/** A toggleable filter pill (e.g. Board filter, area picker). */
export function Chip({ children, selected, onClick, icon }: ChipProps) {
  return (
    <button
      type="button"
      className={selected ? 'chip is-selected' : 'chip'}
      aria-pressed={!!selected}
      onClick={onClick}
    >
      {icon && <Icon name={icon} size={14} weight={2.2} />}
      {children}
    </button>
  );
}

export type TagTone = 'neutral' | 'tint' | 'success' | 'warning' | 'destructive';

export interface TagProps {
  children: ReactNode;
  tone?: TagTone;
  /** A coloured dot before the text (e.g. a stage token: "var(--stage-paying)"). */
  dot?: string;
}

/** A static label (area, status, stage). */
export function Tag({ children, tone = 'neutral', dot }: TagProps) {
  return (
    <span className={`tag tag-${tone}`}>
      {dot && <span className="tag-dot" style={{ background: dot }} />}
      {children}
    </span>
  );
}
