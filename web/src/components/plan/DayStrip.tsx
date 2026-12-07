// Phone row of days above the board (spec §5.4): Today, Tomorrow, the weekdays, Later, No date.
// Tapping a day shows its column; each day is also a drop target while a card is dragged.
import { useDroppable } from '@dnd-kit/core';
import { useEffect, useRef } from 'react';
import { t } from '../../i18n';

export const STRIP_PREFIX = 'strip:';

export interface StripDay {
  key: string;
  label: string;
  count: number;
}

function Pill({ day, active, dragging, onSelect }: { day: StripDay; active: boolean; dragging: boolean; onSelect: (key: string) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: `${STRIP_PREFIX}${day.key}`, data: { key: day.key } });
  return (
    <button
      ref={setNodeRef}
      type="button"
      className={['plan-pill', active && 'is-active', dragging && isOver && 'is-over'].filter(Boolean).join(' ')}
      data-col={day.key}
      aria-pressed={active}
      onClick={() => onSelect(day.key)}
    >
      <span className="plan-pill-label">{day.label}</span>
      {day.count > 0 && <span className="plan-pill-count tnum">{day.count}</span>}
    </button>
  );
}

export function DayStrip({ days, active, dragging, onSelect }: { days: StripDay[]; active: string; dragging: boolean; onSelect: (key: string) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // Keep the chosen day in view when it changes (e.g. after tapping No date at the far end).
  useEffect(() => {
    // Horizontal only (scrollIntoView could also move the page), centred so both neighbours show.
    const strip = ref.current;
    const el = strip?.querySelector<HTMLElement>('.plan-pill.is-active');
    if (strip && el) strip.scrollTo({ left: el.offsetLeft - (strip.clientWidth - el.offsetWidth) / 2 });
  }, [active]);
  return (
    <div ref={ref} className="plan-strip" role="group" aria-label={t('plan.strip')}>
      {days.map((d) => (
        <Pill key={d.key} day={d} active={d.key === active} dragging={dragging} onSelect={onSelect} />
      ))}
    </div>
  );
}
