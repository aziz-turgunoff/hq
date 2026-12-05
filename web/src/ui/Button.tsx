import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { Icon, type IconName } from './icons';
import { Spinner } from './Spinner';

export type ButtonVariant = 'primary' | 'secondary' | 'plain' | 'destructive';
export type ButtonSize = 'sm' | 'md' | 'lg';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner, keeps the width, blocks clicks, sets aria-busy. */
  loading?: boolean;
  /** Leading icon. */
  icon?: IconName;
  /** Full width. */
  block?: boolean;
  children?: ReactNode;
}

/**
 * primary: amber fill, the one main action on a screen. secondary: neutral fill. plain: text only.
 * destructive: red text on a soft red fill. Press feedback is on pointer-down (scale + dim).
 */
export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'primary', size = 'md', loading = false, icon, block, className, children, disabled, type = 'button', onClick, ...rest },
  ref,
) {
  const cls = ['btn', `btn-${variant}`, `btn-${size}`, block && 'btn-block', loading && 'is-loading', className]
    .filter(Boolean)
    .join(' ');
  return (
    <button
      ref={ref}
      type={type}
      className={cls}
      disabled={disabled}
      aria-busy={loading || undefined}
      aria-disabled={loading || undefined}
      onClick={loading ? undefined : onClick}
      {...rest}
    >
      <span className="btn-content">
        {icon && <Icon name={icon} size={size === 'sm' ? 16 : 20} weight={2} />}
        {children}
      </span>
      {loading && (
        <span className="btn-spinner">
          <Spinner size={size === 'sm' ? 14 : 18} />
        </span>
      )}
    </button>
  );
});

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  icon: IconName;
  /** Accessible name (required: the button has no visible text). */
  label: string;
  variant?: 'plain' | 'filled' | 'tinted';
  size?: 'sm' | 'md';
}

/** Round icon-only button. The hit area is at least 44 px even when the visual is smaller. */
export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { icon, label, variant = 'plain', size = 'md', className, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      aria-label={label}
      title={label}
      className={['icon-btn', `icon-btn-${variant}`, `icon-btn-${size}`, className].filter(Boolean).join(' ')}
      {...rest}
    >
      <Icon name={icon} size={size === 'sm' ? 16 : 20} weight={size === 'sm' ? 2.4 : 2.1} />
    </button>
  );
});
