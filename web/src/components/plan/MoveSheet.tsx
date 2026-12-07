// "Move to…" (phone long-press, spec §5.4) and the "pick a day" step used when a card goes to
// Later. The targets are the board's columns; Later asks for a date before anything is written.
import { useEffect, useState } from 'react';
import { t } from '../../i18n';
import { Button, Icon, Sheet, TextField } from '../../ui';

export interface MoveTarget {
  key: string;
  name: string;
  sub: string;
}

export interface MoveSheetProps {
  open: boolean;
  /** 'targets' = the list of columns; 'date' = straight to the date step (a drop on Later). */
  mode: 'targets' | 'date';
  taskTitle: string;
  targets: MoveTarget[];
  /** Column the card is in now. */
  current: string | null;
  /** Earliest pickable day (today) and the preselected one. */
  minDate: string;
  defaultDate: string;
  onPick: (key: string) => void;
  onPickDate: (day: string) => void;
  onClose: () => void;
}

export function MoveSheet({ open, mode, taskTitle, targets, current, minDate, defaultDate, onPick, onPickDate, onClose }: MoveSheetProps) {
  const [step, setStep] = useState<'targets' | 'date'>(mode);
  const [day, setDay] = useState(defaultDate);
  useEffect(() => {
    if (!open) return;
    setStep(mode);
    setDay(defaultDate);
  }, [open, mode, defaultDate]);

  const valid = /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= minDate;
  const footer =
    step === 'date' ? (
      <Button size="lg" block className="plan-date-save" disabled={!valid} onClick={() => valid && onPickDate(day)}>
        {t('plan.move')}
      </Button>
    ) : undefined;

  return (
    <Sheet open={open} onClose={onClose} title={step === 'date' ? t('plan.pickDate') : t('plan.moveTo')} closeLabel={t('common.close')} footer={footer}>
      <p className="plan-move-task">{taskTitle}</p>
      {step === 'targets' ? (
        <div className="plan-move-list" role="menu" aria-label={t('plan.moveTo')}>
          {targets.map((x) => (
            <button
              key={x.key}
              type="button"
              role="menuitem"
              className={x.key === current ? 'plan-move-row is-current' : 'plan-move-row'}
              data-target={x.key}
              onClick={() => (x.key === 'later' ? setStep('date') : onPick(x.key))}
            >
              <span className="plan-move-name">{x.name}</span>
              {x.sub && <span className="plan-move-sub">{x.sub}</span>}
              {x.key === current ? (
                <span className="plan-move-here">
                  <Icon name="check" size={16} weight={2.2} />
                  {t('plan.here')}
                </span>
              ) : x.key === 'later' ? (
                <Icon name="calendar" size={16} />
              ) : null}
            </button>
          ))}
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (valid) onPickDate(day);
          }}
        >
          <TextField label={t('task.doOn')} hint={t('plan.pickDateHint')} type="date" min={minDate} value={day} onChange={(e) => setDay(e.target.value)} data-autofocus />
        </form>
      )}
    </Sheet>
  );
}
