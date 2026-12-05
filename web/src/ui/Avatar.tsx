/** Initials avatar with a stable colour per name. */
const HUES = [211, 262, 330, 15, 35, 145, 175, 195];

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const first = [...parts[0]][0] ?? '';
  const second = parts.length > 1 ? ([...parts[parts.length - 1]][0] ?? '') : '';
  return (first + second).toUpperCase();
}

function hue(name: string): number {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return HUES[h % HUES.length];
}

export function Avatar({ name, size = 36 }: { name: string; size?: number }) {
  const h = hue(name);
  return (
    <span
      className="avatar"
      aria-hidden="true"
      style={{
        width: size,
        height: size,
        fontSize: Math.round(size * 0.4),
        background: `linear-gradient(180deg, hsl(${h} 62% 64%), hsl(${h} 56% 50%))`,
      }}
    >
      {initials(name)}
    </span>
  );
}
