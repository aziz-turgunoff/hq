import { useId, useMemo } from 'react';
import { markSvg } from './mark';

/** The HQ360 app tile, drawn inline as vector so it is crisp at any size. */
export function Logo({ size = 64, className }: { size?: number; className?: string }) {
  // Each instance needs its own gradient id: a shared id would resolve to the first copy in the
  // document, which may sit in a hidden subtree (e.g. the sidebar on phones) and then not paint.
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const svg = useMemo(
    () =>
      markSvg({ size: 100, glyph: 0.56, shape: 'rounded' })
        .replace('width="100" height="100"', 'width="100%" height="100%"')
        .replace(/hq-g/g, `hq-g-${uid}`),
    [uid],
  );
  return (
    <span
      className={['logo', className].filter(Boolean).join(' ')}
      style={{ width: size, height: size }}
      role="img"
      aria-label="HQ360"
      // Static markup generated from our own constants (mark.ts); no user input.
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
