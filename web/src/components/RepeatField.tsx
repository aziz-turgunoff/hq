// Repeat control of the task sheet: none / daily / weekly (weekday chips) / monthly on day N /
// every N days. It never reports an invalid rule: weekly with no day, a day outside 1..31 or a
// count outside 1..999 comes back as valid=false so the sheet can block saving (formatRepeat
// does not validate hand-built rules).
import { useState } from 'react';
import { t, useLang } from '../i18n';
import { formatRepeat, parseRepeat, repeatLabel, type RepeatRule } from '../lib/repeat';
import { Chip, SegmentedControl, TextField } from '../ui';

type Kind = 'none' | RepeatRule['kind'];

interface Draft {
  kind: Kind;
  days: number[];
  day: string;
  n: string;
}

const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

function draftOf(value: string): Draft {
  const r = parseRepeat(value || null);
  return {
    kind: r?.kind ?? 'none',
    days: r?.kind === 'weekly' ? r.days : [],
    day: r?.kind === 'monthly' ? String(r.day) : '',
    n: r?.kind === 'every' ? String(r.n) : '',
  };
}

const inRange = (s: string, lo: number, hi: number) => /^\d{1,3}$/.test(s) && Number(s) >= lo && Number(s) <= hi;

/** The rule a draft stands for: '' for none, null while it is incomplete or out of range. */
export function ruleOfDraft(d: Draft): RepeatRule | '' | null {
  switch (d.kind) {
    case 'none':
      return '';
    case 'daily':
      return { kind: 'daily' };
    case 'weekly':
      return d.days.length > 0 ? { kind: 'weekly', days: d.days } : null;
    case 'monthly':
      return inRange(d.day, 1, 31) ? { kind: 'monthly', day: Number(d.day) } : null;
    case 'every':
      return inRange(d.n, 1, 999) ? { kind: 'every', n: Number(d.n) } : null;
  }
}

export interface RepeatFieldProps {
  /** Stored rule text, '' for none. Read when the field mounts; remount (key) to reset. */
  value: string;
  /** `rule` is the stored text ('' while none or invalid); `valid` is false until the rule is complete. */
  onChange: (rule: string, valid: boolean) => void;
}

export function RepeatField({ value, onChange }: RepeatFieldProps) {
  const { lang } = useLang();
  const [d, setD] = useState<Draft>(() => draftOf(value));

  const update = (patch: Partial<Draft>) => {
    const next = { ...d, ...patch };
    setD(next);
    const rule = ruleOfDraft(next);
    onChange(rule === null || rule === '' ? '' : formatRepeat(rule), rule !== null);
  };

  const rule = ruleOfDraft(d);
  const toggleDay = (n: number) => update({ days: d.days.includes(n) ? d.days.filter((x) => x !== n) : [...d.days, n].sort((a, b) => a - b) });

  return (
    <div className="field">
      <span className="field-label">{t('repeat.title')}</span>
      <SegmentedControl<Kind>
        label={t('repeat.title')}
        value={d.kind}
        size="sm"
        block
        options={[
          { value: 'none', label: t('repeat.none') },
          { value: 'daily', label: t('repeat.optDaily') },
          { value: 'weekly', label: t('repeat.optWeekly') },
          { value: 'monthly', label: t('repeat.optMonthly') },
          { value: 'every', label: t('repeat.optEvery') },
        ]}
        onChange={(kind) => update({ kind })}
      />
      {d.kind === 'weekly' && (
        <div className="task-areas" role="group" aria-label={t('repeat.optWeekly')}>
          {WEEKDAYS.map((n) => (
            <Chip key={n} selected={d.days.includes(n)} onClick={() => toggleDay(n)}>
              {t(`repeat.d${n}` as 'repeat.d1')}
            </Chip>
          ))}
        </div>
      )}
      {d.kind === 'monthly' && (
        <TextField
          label={t('repeat.monthDay')}
          type="number"
          inputMode="numeric"
          min={1}
          max={31}
          value={d.day}
          onChange={(e) => update({ day: e.target.value })}
          error={d.day !== '' && !inRange(d.day, 1, 31) ? t('repeat.monthDayBad') : undefined}
        />
      )}
      {d.kind === 'every' && (
        <TextField
          label={t('repeat.everyDays')}
          type="number"
          inputMode="numeric"
          min={1}
          max={999}
          value={d.n}
          onChange={(e) => update({ n: e.target.value })}
          error={d.n !== '' && !inRange(d.n, 1, 999) ? t('repeat.everyBad') : undefined}
        />
      )}
      {rule === null ? (
        <p className="field-hint">{d.kind === 'weekly' ? t('repeat.pickDay') : t('repeat.incomplete')}</p>
      ) : (
        rule !== '' && <p className="field-hint">{repeatLabel(rule, lang)}</p>
      )}
    </div>
  );
}
