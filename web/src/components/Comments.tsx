// A simple comment thread inside the TaskSheet. Authors' names come from people_basic. Who may
// write follows the task_comments insert policy (owner, cofounder of the project, assignee);
// everyone who can see the task can read.
import { useEffect, useState, type FormEvent } from 'react';
import type { TaskComment, Uuid } from '../../../shared/types';
import { t } from '../i18n';
import { addComment, listComments } from '../lib/data';
import { shortTime } from '../lib/taskLabels';
import { haptic } from '../lib/telegram';
import { Avatar, Button, Spinner, TextArea } from '../ui';

export interface CommentsProps {
  taskId: Uuid;
  /** The caller's people.id (author of new comments). */
  meId: Uuid;
  canComment: boolean;
  names: Map<string, string>;
}

export function Comments({ taskId, meId, canComment, names }: CommentsProps) {
  const [comments, setComments] = useState<TaskComment[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState(false);

  useEffect(() => {
    let alive = true;
    setComments(null);
    setLoadError(false);
    setDraft('');
    setSendError(false);
    listComments(taskId)
      .then((cs) => alive && setComments(cs))
      .catch(() => alive && setLoadError(true));
    return () => {
      alive = false;
    };
  }, [taskId]);

  async function send(e?: FormEvent) {
    e?.preventDefault();
    if (sending || !draft.trim()) return;
    setSending(true);
    setSendError(false);
    try {
      const c = await addComment(taskId, draft, meId);
      setComments((cs) => [...(cs ?? []), c]);
      setDraft('');
      haptic('success');
    } catch {
      setSendError(true);
      haptic('error');
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="comments" aria-label={t('comments.title')}>
      <h2 className="list-header">{t('comments.title')}</h2>
      {comments === null && !loadError && (
        <div className="comments-loading">
          <Spinner size={18} />
        </div>
      )}
      {loadError && <p className="comments-empty">{t('comments.loadFailed')}</p>}
      {comments && comments.length === 0 && <p className="comments-empty">{t('comments.empty')}</p>}
      {comments && comments.length > 0 && (
        <ol className="comments-list">
          {comments.map((c) => {
            const name = (c.author_id && names.get(c.author_id)) || t('comments.someone');
            return (
              <li key={c.id} className={c.author_id === meId ? 'comment is-mine' : 'comment'}>
                <Avatar name={name} size={28} />
                <div className="comment-main">
                  <div className="comment-head">
                    <span className="comment-author">{name}</span>
                    <time className="comment-time" dateTime={c.created_at}>
                      {shortTime(c.created_at)}
                    </time>
                  </div>
                  <p className="comment-body">{c.body}</p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      {canComment && (
        <form className="comment-form" onSubmit={send}>
          <TextArea
            aria-label={t('comments.placeholder')}
            placeholder={t('comments.placeholder')}
            value={draft}
            rows={2}
            maxLength={4000}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // Cmd/Ctrl+Enter sends; Enter alone is a new line.
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void send();
            }}
            error={sendError ? t('comments.failed') : undefined}
          />
          <Button type="submit" variant="secondary" size="sm" loading={sending} disabled={!draft.trim()} className="comment-send">
            {t('comments.send')}
          </Button>
        </form>
      )}
    </section>
  );
}
