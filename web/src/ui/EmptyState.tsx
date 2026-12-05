import type { ReactNode } from 'react';
import { Icon, type IconName } from './icons';

export interface EmptyStateProps {
  icon: IconName;
  title: ReactNode;
  /** One plain line saying what will appear here. */
  message?: ReactNode;
  /** Optional action (a Button). */
  action?: ReactNode;
  compact?: boolean;
}

/** What a screen shows when it has nothing yet: icon, title, one line, optional action. */
export function EmptyState({ icon, title, message, action, compact }: EmptyStateProps) {
  return (
    <div className={compact ? 'empty empty-compact' : 'empty'}>
      <span className="empty-icon">
        <Icon name={icon} size={compact ? 22 : 28} weight={1.75} />
      </span>
      <h2 className="empty-title">{title}</h2>
      {message && <p className="empty-message">{message}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}
