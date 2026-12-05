import type { HTMLAttributes, ReactNode } from 'react';

export interface CardProps extends HTMLAttributes<HTMLDivElement> {
  /** Adds press feedback and button semantics; use with onClick (e.g. a project card). */
  interactive?: boolean;
  /** Removes the inner padding (for edge-to-edge content). */
  flush?: boolean;
  children: ReactNode;
}

/** A surface with rounded corners and a hairline shadow. */
export function Card({ interactive, flush, className, children, ...rest }: CardProps) {
  return (
    <div
      className={['card', interactive && 'is-interactive', flush && 'is-flush', className].filter(Boolean).join(' ')}
      tabIndex={interactive ? 0 : undefined}
      role={interactive ? 'button' : undefined}
      {...rest}
    >
      {children}
    </div>
  );
}
