import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

/** Something every page header shows at the end of its bar, before its own actions (the phone search button). */
export const HeaderExtraContext = createContext<ReactNode>(null);

export interface LargeTitleHeaderProps {
  title: ReactNode;
  /** Small line above the large title (e.g. today's date). */
  eyebrow?: ReactNode;
  /** One line under the large title. */
  subtitle?: ReactNode;
  /** Trailing actions, always visible in the bar (IconButtons or a plain Button). */
  actions?: ReactNode;
  /** Leading element in the bar (e.g. a back button). */
  leading?: ReactNode;
}

/**
 * iOS large title. While the big title is visible the bar is clear; once it scrolls under the bar,
 * the bar turns into translucent material with the compact title centred. Instead of a hard divider
 * the bar gets a soft scroll-edge shadow, and only while content is actually beneath it.
 */
export function LargeTitleHeader({ title, eyebrow, subtitle, actions, leading }: LargeTitleHeaderProps) {
  const bar = useRef<HTMLDivElement>(null);
  const big = useRef<HTMLHeadingElement>(null);
  const [collapsed, setCollapsed] = useState(false);
  const extra = useContext(HeaderExtraContext);

  useEffect(() => {
    let raf = 0;
    const check = () => {
      raf = 0;
      if (!bar.current || !big.current) return;
      const barBottom = bar.current.getBoundingClientRect().bottom;
      const titleBottom = big.current.getBoundingClientRect().bottom;
      setCollapsed(titleBottom - 4 < barBottom);
    };
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(check);
    };
    check();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <>
      <div ref={bar} className={collapsed ? 'navbar is-collapsed' : 'navbar'}>
        <div className="navbar-inner">
          <div className="navbar-side">{leading}</div>
          <div className="navbar-title" aria-hidden={!collapsed}>
            {title}
          </div>
          <div className="navbar-side is-end">
            {extra}
            {actions}
          </div>
        </div>
      </div>
      <header className="large-header">
        {eyebrow && <p className="large-eyebrow">{eyebrow}</p>}
        <h1 ref={big} className="large-title">
          {title}
        </h1>
        {subtitle && <p className="large-subtitle">{subtitle}</p>}
      </header>
    </>
  );
}

export interface PageShellProps extends LargeTitleHeaderProps {
  children: ReactNode;
  /** Full content width (Board columns) instead of the reading width. */
  wide?: boolean;
}

/** A screen: large-title header plus a padded body at a readable width. */
export function PageShell({ children, wide, ...header }: PageShellProps) {
  return (
    <div className={wide ? 'page is-wide' : 'page'}>
      <LargeTitleHeader {...header} />
      <div className="page-body">{children}</div>
    </div>
  );
}
