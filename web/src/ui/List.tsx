import type { ReactNode } from 'react';
import { Icon, type IconName } from './icons';

export interface ListGroupProps {
  /** Small caption above the group. */
  header?: ReactNode;
  /** Explanatory text below the group. */
  footer?: ReactNode;
  children: ReactNode;
  className?: string;
}

/** Inset grouped list (iOS Settings style). Rows are separated by inset hairlines. */
export function ListGroup({ header, footer, children, className }: ListGroupProps) {
  return (
    <section className={['list-group', className].filter(Boolean).join(' ')}>
      {header && <h2 className="list-header">{header}</h2>}
      <div className="list-body">{children}</div>
      {footer && <p className="list-footer">{footer}</p>}
    </section>
  );
}

export interface ListRowProps {
  title: ReactNode;
  /** Second line under the title. */
  subtitle?: ReactNode;
  /** Value on the right, in secondary colour. */
  detail?: ReactNode;
  /** Leading glyph inside a coloured rounded square. */
  icon?: IconName;
  /** Background of the icon square (any CSS colour or token). */
  iconColor?: string;
  /** Custom leading element (e.g. an Avatar); replaces `icon`. */
  leading?: ReactNode;
  /** Custom trailing element (e.g. a SegmentedControl); replaces `detail`. */
  trailing?: ReactNode;
  /** Shows a chevron (navigates somewhere). */
  chevron?: boolean;
  destructive?: boolean;
  /** Centres the title (a lone action row, like "Sign out"). */
  center?: boolean;
  onClick?: () => void;
  href?: string;
  disabled?: boolean;
}

/**
 * One row of a ListGroup. Tappable when it has onClick/href. Swipe-safe: the highlight shows on
 * press, a scroll never fires the tap (native click semantics), and touch-action: pan-y keeps
 * vertical scrolling native while leaving horizontal swipes free for later row actions.
 */
export function ListRow({
  title,
  subtitle,
  detail,
  icon,
  iconColor,
  leading,
  trailing,
  chevron,
  destructive,
  center,
  onClick,
  href,
  disabled,
}: ListRowProps) {
  const interactive = !!onClick || !!href;
  const lead =
    leading ??
    (icon && (
      <span className="row-icon" style={iconColor ? { background: iconColor } : undefined}>
        <Icon name={icon} size={17} weight={2.1} />
      </span>
    ));
  const body = (
    <>
      {lead && <span className="row-leading">{lead}</span>}
      <span className="row-main">
        <span className="row-text">
          <span className="row-title">{title}</span>
          {subtitle && <span className="row-subtitle">{subtitle}</span>}
        </span>
        {trailing ?? (detail !== undefined && <span className="row-detail">{detail}</span>)}
        {chevron && <Icon className="row-chevron" name="chevronRight" size={15} weight={2.6} />}
      </span>
    </>
  );
  const cls = ['list-row', interactive && 'is-interactive', destructive && 'is-destructive', center && 'is-center']
    .filter(Boolean)
    .join(' ');
  if (href)
    return (
      <a className={cls} href={href} aria-disabled={disabled || undefined}>
        {body}
      </a>
    );
  if (onClick)
    return (
      <button type="button" className={cls} onClick={onClick} disabled={disabled}>
        {body}
      </button>
    );
  return <div className={cls}>{body}</div>;
}
