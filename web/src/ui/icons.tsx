// HQ360 icon set: inline SVG, 24×24 grid, 1.75 stroke, round caps and joins, currentColor.
// No icon font, no CDN. Add new glyphs here on the same grid so they sit on the same optical line.
import type { SVGProps } from 'react';

export type IconName =
  | 'today'
  | 'board'
  | 'money'
  | 'people'
  | 'settings'
  | 'chevronRight'
  | 'chevronLeft'
  | 'chevronDown'
  | 'plus'
  | 'close'
  | 'check'
  | 'globe'
  | 'install'
  | 'signOut'
  | 'info'
  | 'eye'
  | 'eyeOff'
  | 'alert'
  | 'refresh'
  | 'telegram'
  | 'person'
  | 'trash'
  | 'undo'
  | 'offline'
  | 'search'
  | 'calendar'
  | 'flag'
  | 'clock'
  | 'arrowUp'
  | 'arrowDown'
  | 'appearance'
  | 'inbox'
  | 'more';

const paths: Record<IconName, JSX.Element> = {
  today: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.75v1.5M12 19.75v1.5M2.75 12h1.5M19.75 12h1.5M5.46 5.46l1.06 1.06M17.48 17.48l1.06 1.06M5.46 18.54l1.06-1.06M17.48 6.52l1.06-1.06" />
    </>
  ),
  board: (
    <>
      <rect x="3.25" y="4" width="4.75" height="16" rx="1.6" />
      <rect x="9.63" y="4" width="4.75" height="10.5" rx="1.6" />
      <rect x="16" y="4" width="4.75" height="13.5" rx="1.6" />
    </>
  ),
  money: (
    <>
      <rect x="2.75" y="6" width="18.5" height="12" rx="2.5" />
      <circle cx="12" cy="12" r="2.6" />
      <path d="M6.25 9.25v.01M17.75 14.75v.01" strokeWidth="2.2" />
    </>
  ),
  people: (
    <>
      <circle cx="9" cy="8.25" r="3.25" />
      <path d="M3.25 19.25c0-3.2 2.6-5.5 5.75-5.5s5.75 2.3 5.75 5.5" />
      <path d="M15.6 5.35a3 3 0 0 1 0 5.8M17.25 13.9c2.1.5 3.5 2.4 3.5 4.85" />
    </>
  ),
  settings: (
    <>
      <path d="M9.92 5.21L10.24 2.92L13.76 2.92L14.08 5.21L15.33 5.73L17.17 4.33L19.67 6.83L18.27 8.67L18.79 9.92L21.08 10.24L21.08 13.76L18.79 14.08L18.27 15.33L19.67 17.17L17.17 19.67L15.33 18.27L14.08 18.79L13.76 21.08L10.24 21.08L9.92 18.79L8.67 18.27L6.83 19.67L4.33 17.17L5.73 15.33L5.21 14.08L2.92 13.76L2.92 10.24L5.21 9.92L5.73 8.67L4.33 6.83L6.83 4.33L8.67 5.73Z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  chevronRight: <path d="M9.5 5.5L16 12l-6.5 6.5" />,
  chevronLeft: <path d="M14.5 5.5L8 12l6.5 6.5" />,
  chevronDown: <path d="M5.5 9.5L12 16l6.5-6.5" />,
  plus: <path d="M12 5v14M5 12h14" />,
  close: <path d="M6.5 6.5l11 11M17.5 6.5l-11 11" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  globe: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M3 12h18M12 3c2.5 2.6 3.75 5.6 3.75 9S14.5 18.4 12 21c-2.5-2.6-3.75-5.6-3.75-9S9.5 5.6 12 3z" />
    </>
  ),
  install: (
    <>
      <path d="M12 3.75v10.5M7.75 10l4.25 4.25L16.25 10" />
      <path d="M4.75 14.5v2.75a3 3 0 0 0 3 3h8.5a3 3 0 0 0 3-3V14.5" />
    </>
  ),
  signOut: (
    <>
      <path d="M14 4.75H7.75a3 3 0 0 0-3 3v8.5a3 3 0 0 0 3 3H14" />
      <path d="M10.5 12h9.75M16.75 8.25L20.5 12l-3.75 3.75" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="2.9" />
    </>
  ),
  eyeOff: (
    <>
      <path d="M9.9 5.8A9.4 9.4 0 0 1 12 5.5C18 5.5 21.5 12 21.5 12a17 17 0 0 1-2.6 3.4M6.2 7.3A16.6 16.6 0 0 0 2.5 12S6 18.5 12 18.5a9 9 0 0 0 4-.9" />
      <path d="M9.9 9.9a2.9 2.9 0 0 0 4.2 4.2" />
      <path d="M3.5 3.5l17 17" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5.5M12 7.75v.01" strokeWidth="2" />
    </>
  ),
  alert: (
    <>
      <path d="M10.3 4.2L2.9 17.1A2 2 0 0 0 4.6 20h14.8a2 2 0 0 0 1.7-2.9L13.7 4.2a2 2 0 0 0-3.4 0z" />
      <path d="M12 9.5v4.25M12 16.75v.01" strokeWidth="2" />
    </>
  ),
  refresh: (
    <>
      <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" />
      <path d="M19.75 4.25v4.5h-4.5" />
    </>
  ),
  telegram: (
    <path d="M20.6 4.3L3.4 11c-.8.3-.8 1.4 0 1.7l4.2 1.5 1.6 5.1c.2.7 1.1.9 1.6.4l2.4-2.3 4.4 3.2c.6.5 1.5.1 1.7-.6l2.6-13.6c.2-.9-.6-1.5-1.3-1.1zM8 14l9.5-7" />
  ),
  person: (
    <>
      <circle cx="12" cy="8.5" r="3.75" />
      <path d="M4.75 20c.6-3.6 3.6-6 7.25-6s6.65 2.4 7.25 6" />
    </>
  ),
  trash: (
    <>
      <path d="M4.5 6.75h15M9.25 6.75V5a1.5 1.5 0 0 1 1.5-1.5h2.5a1.5 1.5 0 0 1 1.5 1.5v1.75" />
      <path d="M6.25 6.75l.85 12a2 2 0 0 0 2 1.75h5.8a2 2 0 0 0 2-1.75l.85-12M10 10.75v5.75M14 10.75v5.75" />
    </>
  ),
  undo: (
    <>
      <path d="M9 14.25L4.25 9.5 9 4.75" />
      <path d="M4.5 9.5h10a5.25 5.25 0 0 1 0 10.5H11" />
    </>
  ),
  offline: (
    <>
      <path d="M2.5 8.75a14 14 0 0 1 5-2.85M11.25 5.25A14 14 0 0 1 21.5 8.75M5.5 12.25a9.5 9.5 0 0 1 3.4-2M15.1 10.4a9.5 9.5 0 0 1 3.4 1.85M8.75 15.75a5 5 0 0 1 6.5 0" />
      <path d="M12 19.25v.01" strokeWidth="2.4" />
      <path d="M3.5 3.5l17 17" />
    </>
  ),
  search: (
    <>
      <circle cx="10.75" cy="10.75" r="6.25" />
      <path d="M15.5 15.5l4.75 4.75" />
    </>
  ),
  calendar: (
    <>
      <rect x="3.75" y="5" width="16.5" height="15.25" rx="3" />
      <path d="M3.75 9.75h16.5M8.25 3.25v3.5M15.75 3.25v3.5" />
    </>
  ),
  flag: <path d="M5.75 20.5V4.5M5.75 4.75h11.5l-2.5 4 2.5 4H5.75" />,
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.25V12l3.25 2" />
    </>
  ),
  arrowUp: <path d="M7 17L17 7M8.75 7H17v8.25" />,
  arrowDown: <path d="M17 7L7 17M15.25 17H7V8.75" />,
  inbox: (
    <>
      <path d="M3.25 13.5l2.4-7.2a1.75 1.75 0 0 1 1.66-1.2h9.38a1.75 1.75 0 0 1 1.66 1.2l2.4 7.2v4.25a2 2 0 0 1-2 2H5.25a2 2 0 0 1-2-2z" />
      <path d="M3.25 13.5h5.1a3.65 3.65 0 0 0 7.3 0h5.1" />
    </>
  ),
  more: (
    <>
      <circle cx="5.5" cy="12" r="1.3" />
      <circle cx="12" cy="12" r="1.3" />
      <circle cx="18.5" cy="12" r="1.3" />
    </>
  ),
  appearance: (
    <>
      <circle cx="12" cy="12" r="8.75" />
      <path d="M12 3.25a8.75 8.75 0 0 1 0 17.5z" fill="currentColor" stroke="none" />
    </>
  ),
};

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName;
  /** px; defaults to 24 */
  size?: number;
  /** stroke width on the 24 grid; defaults to 1.75 */
  weight?: number;
}

/** Decorative by default (aria-hidden). Pass `aria-label` to make it meaningful. */
export function Icon({ name, size = 24, weight = 1.75, ...rest }: IconProps) {
  const labelled = rest['aria-label'] !== undefined;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={weight}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={labelled ? undefined : true}
      role={labelled ? 'img' : undefined}
      focusable="false"
      {...rest}
    >
      {paths[name]}
    </svg>
  );
}
