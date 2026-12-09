// One card of the Inbox (design section 5): what the check found, why, the evidence, who will see
// the result, and Accept / Edit / Dismiss. Everything that came from the model or from a chat
// (summary, reason, snippets, titles, links) is rendered as a text node, never as HTML; a link is
// a link only when it is http(s).
import { useState } from 'react';
import { DISMISS_REASONS, EVIDENCE_SOURCES, type DismissReason, type Evidence, type IntakeProposal } from '../../../../shared/intake';
import { t, type TKey } from '../../i18n';
import { hostOf, isOldCard, kindKey, reasonKey, safeHref, whenOf, type PayloadRow } from '../../lib/inboxView';
import { Button, Card, Chip, Icon, IconButton, Tag } from '../../ui';
import './inbox.css';

export interface IntakeCardProps {
  card: IntakeProposal;
  /** Project name (or "Personal"); null when there is nothing to name. */
  project: string | null;
  /** Title of the task a mark-done / status card points at, when it is loaded. */
  targetTitle: string | null;
  /** What Accept will write (title, notes, due date, assignee, ...), already worked out by payloadRows. */
  payload: PayloadRow[];
  /** The audience line, already worded; `tone` styles it. */
  audience: { text: string; tone: 'quiet' | 'people' | 'unknown' };
  busy: boolean;
  onAccept: () => void;
  onEdit: () => void;
  onDismiss: (reason?: DismissReason) => void;
}

function sourceLabel(source: string): string {
  return (EVIDENCE_SOURCES as readonly string[]).includes(source) ? t(`inbox.source.${source}` as TKey) : source;
}

const plain = (v: unknown): string => (typeof v === 'string' ? v : '');

/** One evidence item. The jsonb is not trusted: a malformed item shows a placeholder, never blanks the screen. */
function EvidenceItem({ item }: { item: unknown }) {
  if (item === null || typeof item !== 'object' || Array.isArray(item)) {
    return (
      <li className="inbox-ev">
        <span className="inbox-ev-raw">{t('inbox.evidenceUnreadable')}</span>
      </li>
    );
  }
  const e = item as Partial<Evidence>;
  const when = whenOf(e.at);
  const href = safeHref(e.link);
  const host = hostOf(e.link);
  const rawLink = !href && typeof e.link === 'string' && e.link.trim() ? e.link : null;
  const snippet = plain(e.snippet);
  return (
    <li className="inbox-ev">
      <div className="inbox-ev-head">
        <span className="inbox-ev-source">{sourceLabel(plain(e.source))}</span>
        {when && <span>· {when}</span>}
        {e.verified === 'unverified' && (
          <span title={t('inbox.unverifiedHint')}>
            <Tag tone="warning">{t('inbox.unverified')}</Tag>
          </span>
        )}
        {href && (
          <a className="inbox-ev-link" href={href} target="_blank" rel="noopener noreferrer">
            {t('inbox.openLink')}
            {host && <span className="inbox-ev-host"> · {host}</span>}
          </a>
        )}
      </div>
      {snippet && <blockquote className="inbox-ev-snippet">{snippet}</blockquote>}
      {rawLink && <span className="inbox-ev-raw">{rawLink}</span>}
    </li>
  );
}

export function IntakeCard({ card, project, targetTitle, payload, audience, busy, onAccept, onEdit, onDismiss }: IntakeCardProps) {
  const [why, setWhy] = useState(false);
  const editable = card.kind === 'new_task' || card.kind === 'new_project';
  const evidence = Array.isArray(card.evidence) ? card.evidence : [];
  const high = card.confidence === 'high';
  const old = isOldCard(card, new Date());

  return (
    <Card className={busy ? 'inbox-card is-busy' : 'inbox-card'} aria-busy={busy || undefined}>
      <div className="inbox-meta">
        <Tag tone="tint">{t(kindKey(card))}</Tag>
        <Tag tone={high ? 'success' : 'neutral'}>{t(high ? 'inbox.confidence.high' : 'inbox.confidence.medium')}</Tag>
        {old && <Tag tone="warning">{t('inbox.old')}</Tag>}
        {project && (
          <span className="inbox-project">
            {project}
            {card.project_guess && <span className="inbox-guess"> · {t('inbox.guess')}</span>}
          </span>
        )}
      </div>

      <p className="inbox-summary">{plain(card.summary)}</p>
      {targetTitle && <p className="inbox-target">{t('inbox.task', { title: targetTitle })}</p>}
      {plain(card.reason) && <p className="inbox-reason">{plain(card.reason)}</p>}

      {payload.length > 0 && (
        <dl className="inbox-payload" aria-label={t('inbox.payload')}>
          {payload.map((row, i) => (
            <div key={i} className="inbox-payload-row">
              <dt>{t(row.label)}</dt>
              <dd>{row.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {evidence.length > 0 && (
        <ul className="inbox-evidence">
          {evidence.map((e, i) => (
            <EvidenceItem key={i} item={e} />
          ))}
        </ul>
      )}

      <p className={`inbox-aud is-${audience.tone}`}>
        <Icon name={audience.tone === 'quiet' ? 'person' : 'people'} size={15} weight={2} />
        <span>{audience.text}</span>
      </p>

      <div className="inbox-actions">
        <Button className="inbox-accept" disabled={busy} onClick={onAccept}>
          {card.kind === 'mark_done' ? t('inbox.acceptDone') : t('inbox.accept')}
        </Button>
        {editable && (
          <Button className="inbox-edit" variant="secondary" disabled={busy} onClick={onEdit}>
            {t('inbox.edit')}
          </Button>
        )}
        <div className="inbox-dismiss">
          <Button variant="plain" disabled={busy} onClick={() => onDismiss()}>
            {t('inbox.dismiss')}
          </Button>
          <IconButton
            icon="chevronDown"
            label={t('inbox.dismissWhy')}
            aria-expanded={why}
            disabled={busy}
            onClick={() => setWhy((v) => !v)}
          />
        </div>
      </div>

      {why && (
        <div className="inbox-reasons" role="group" aria-label={t('inbox.dismissReasons')}>
          {DISMISS_REASONS.map((r) => (
            <Chip key={r} onClick={() => onDismiss(r)}>
              {t(reasonKey(r))}
            </Chip>
          ))}
        </div>
      )}
    </Card>
  );
}
