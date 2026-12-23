// The generic question card (design decisions 6 and 7). One row in agent_questions is the question;
// the Inbox and Telegram are two views of it and the first answer wins. States, from the row:
// waiting (idle, sending, failed), answered (with the agent's receipt), expired, withdrawn. A lost race
// ("answered elsewhere while you chose") keeps the winning answer on the card and says so.
import { useState } from 'react';
import type { AgentQuestion, AnswerResult, QuestionOption } from '../../../../shared/questions';
import { getLang, t } from '../../i18n';
import { answerQuestion } from '../../lib/questionsData';
import { agoOf, answerProblem, cardState, hoursLeft, isUrgent, pickedOption } from '../../lib/questionsView';
import { haptic } from '../../lib/telegram';
import { Button, Card, Icon, Tag, TextArea } from '../../ui';
import { FocusIcon } from './FocusIcons';
import './focus.css';
import '../inbox/inbox.css';

type Phase = 'idle' | 'sending' | 'failed';
type Callout = 'conflict' | 'cancelled' | 'expired' | null;

const clockTime = (iso: string): string =>
  new Intl.DateTimeFormat(getLang() === 'ru' ? 'ru-RU' : 'en-GB', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Asia/Tashkent' }).format(new Date(iso));

function agoText(iso: string, now: Date): string {
  const a = agoOf(iso, now);
  return new Intl.RelativeTimeFormat(getLang() === 'ru' ? 'ru' : 'en', { numeric: 'auto' }).format(a.value, a.unit);
}

const viaText = (via: AgentQuestion['answered_via']): string => (via === 'telegram' ? t('q.viaTelegram') : t('q.viaHq'));

function answerLabel(q: AgentQuestion): string {
  return q.answer_text ?? pickedOption(q)?.label ?? '';
}

function Receipt({ q }: { q: AgentQuestion }) {
  return q.agent_ack_at ? (
    <p className="fc-receipt is-ok">
      <Icon name="check" size={14} weight={2.6} /> {t('q.agentHasIt', { agent: q.agent })}
    </p>
  ) : (
    <p className="fc-receipt">
      <Icon name="clock" size={14} weight={2.2} /> {t('q.agentWaiting', { agent: q.agent })}
    </p>
  );
}

function Audience() {
  return (
    <p className="inbox-aud is-quiet">
      <FocusIcon name="lock" size={15} weight={2} />
      <span>{t('q.onlyYou')}</span>
    </p>
  );
}

export interface QuestionCardProps {
  q: AgentQuestion;
  now: Date;
  /** The row after an answer, or the winning row after a lost race. */
  onResolved: (row: AgentQuestion) => void;
}

export function QuestionCard({ q, now, onResolved }: QuestionCardProps) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [picked, setPicked] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [typing, setTyping] = useState(false);
  const [callout, setCallout] = useState<Callout>(null);
  const state = cardState(q, now);

  async function send(option: QuestionOption | null, free = '') {
    if (phase === 'sending') return;
    if (answerProblem(q, option?.id ?? null, free) !== null) return; // the buttons only offer valid answers
    setPicked(option?.id ?? 'text');
    setPhase('sending');
    try {
      const r: AnswerResult = await answerQuestion(q.id, option?.id ?? null, free);
      haptic(r.ok ? 'success' : 'light');
      if (!r.ok) setCallout(r.reason === 'already_answered' ? 'conflict' : r.reason);
      setPhase('idle');
      onResolved(r.row);
    } catch {
      haptic('error');
      setPhase('failed');
    }
  }

  const meta = (
    <div className="inbox-meta">
      <Tag tone="tint">{t('q.badge')}</Tag>
      <span className="fc-agent">
        <span className="fc-glyph is-small" aria-hidden="true">
          <FocusIcon name="sparkle" size={12} weight={2} />
        </span>
        {q.agent}
      </span>
      <span className="fc-when">{agoText(q.asked_at, now)}</span>
      {state === 'waiting' && <Tag tone={isUrgent(q, now) ? 'warning' : 'neutral'}>{t('q.expiresIn', { when: t('q.expiresH', { h: hoursLeft(q, now) }) })}</Tag>}
    </div>
  );

  if (state === 'expired') {
    return (
      <Card className="inbox-card fc-q is-quiet">
        <div className="inbox-meta">
          <Tag>{t('q.expired')}</Tag>
          <span className="fc-agent">{q.agent}</span>
          <span className="fc-when">{agoText(q.asked_at, now)}</span>
        </div>
        <p className="inbox-summary fc-muted">{q.question}</p>
        <p className="inbox-reason">{callout === 'expired' ? t('q.expiredAnswer') : t('q.expiredNote')}</p>
      </Card>
    );
  }
  if (state === 'withdrawn') {
    return (
      <Card className="inbox-card fc-q is-quiet">
        <div className="inbox-meta">
          <Tag>{t('q.withdrawn')}</Tag>
          <span className="fc-agent">{q.agent}</span>
        </div>
        <p className="inbox-summary fc-muted">{q.question}</p>
        <p className="inbox-reason">{callout === 'cancelled' ? t('q.cancelledAnswer') : t('q.withdrawnNote', { agent: q.agent })}</p>
      </Card>
    );
  }
  if (state === 'answered') {
    const mine = q.answered_via === 'hq' && callout !== 'conflict';
    return (
      <Card className="inbox-card fc-q is-answered">
        {callout === 'conflict' && (
          <p className="fc-callout" role="status">
            <Icon name="info" size={16} weight={2} />
            <span>{t('q.conflict', { via: viaText(q.answered_via) })}</span>
          </p>
        )}
        <div className="fc-ans-head">
          <span className="fc-ans-tick" aria-hidden="true">
            <Icon name="check" size={14} weight={3} />
          </span>
          <p className="fc-ans-line">
            {mine ? t('q.answeredYou') : t('q.answeredOther', { via: viaText(q.answered_via) })}: <b>{answerLabel(q)}</b>
          </p>
        </div>
        <p className="fc-ans-q">{q.question}</p>
        <div className="fc-ans-foot">
          <span className="fc-when">
            {q.answered_at ? clockTime(q.answered_at) : ''} · {viaText(q.answered_via)}
          </span>
          <Receipt q={q} />
        </div>
      </Card>
    );
  }

  // ---- waiting ----
  const busy = phase === 'sending';
  const confirm = q.kind === 'confirm';
  return (
    <Card className={busy ? 'inbox-card fc-q is-busy' : 'inbox-card fc-q'} aria-busy={busy || undefined}>
      {meta}
      <p className="inbox-summary">{q.question}</p>
      {q.context && <p className="inbox-reason">{q.context}</p>}

      {phase === 'failed' && (
        <p className="fc-callout is-error" role="alert">
          <Icon name="alert" size={16} weight={2} />
          <span>{t('q.failed')}</span>
        </p>
      )}

      <div className={confirm ? 'fc-opts is-confirm' : 'fc-opts'} role="group" aria-label={t('q.answers')}>
        {q.options.map((o) => {
          const rec = o.id === q.recommended;
          return (
            <Button key={o.id} variant={rec ? 'primary' : 'secondary'} size="lg" className="fc-opt" loading={busy && picked === o.id} disabled={busy && picked !== o.id} onClick={() => void send(o)}>
              <span className="fc-opt-text">
                <span className="fc-opt-label">
                  {o.label}
                  {rec && !confirm && <span className="fc-opt-rec">{t('q.recommended')}</span>}
                </span>
                {o.detail && <span className="fc-opt-detail">{o.detail}</span>}
              </span>
            </Button>
          );
        })}
      </div>

      {q.allow_text &&
        (typing ? (
          <div className="fc-free">
            <TextArea label={t('q.ownLabel')} rows={2} value={text} maxLength={1000} onChange={(e) => setText(e.target.value)} hint={t('q.ownHint', { agent: q.agent })} />
            <div className="inbox-actions">
              <Button className="inbox-accept" disabled={!text.trim() || busy} onClick={() => void send(null, text.trim())}>
                {t('q.send')}
              </Button>
              <Button variant="plain" onClick={() => setTyping(false)}>
                {t('q.cancel')}
              </Button>
            </div>
          </div>
        ) : (
          <Button variant="plain" className="fc-own" disabled={busy} onClick={() => setTyping(true)}>
            {t('q.writeOwn')}
          </Button>
        ))}

      <p className="inbox-aud is-quiet">
        <Icon name={q.telegram_message_id !== null ? 'telegram' : 'inbox'} size={15} weight={2} />
        <span>{q.telegram_message_id !== null ? t('q.inTelegram') : t('q.onlyHq')}</span>
      </p>
      <Audience />
    </Card>
  );
}
