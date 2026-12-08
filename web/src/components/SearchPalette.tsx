// Search palette (Ctrl+K / Cmd+K): one box to find a project, a task or a person. Data loads
// when it opens (never at app start) from the lists the viewer can already read; the last result
// is shown at once on the next open and refreshed behind it. Money tables are never touched.
// Laptops: a centred dialog. Phones: a full-screen search page (field pinned at the top with
// Cancel, results filling the space above the keyboard), like the phone's own search.
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Task } from '../../../shared/types';
import { t } from '../i18n';
import { listAllTasks, listPeople, listProjects, type BoardProject } from '../lib/data';
import { requestOpenTask } from '../lib/openTask';
import { PERSONAL, navigate, useRoute } from '../lib/router';
import { recentProjects, searchAll, shortcutLabel, type SearchHit, type SearchPerson } from '../lib/search';
import { Button, Icon, Sheet, Spinner, lockPage, useIsDesktop } from '../ui';

interface Loaded {
  projects: BoardProject[];
  tasks: Task[];
  people: SearchPerson[];
}

type Status = 'loading' | 'ready' | 'error';

const GROUPS = [
  { kind: 'project', label: 'search.projects' },
  { kind: 'task', label: 'search.tasks' },
  { kind: 'person', label: 'search.people' },
] as const;

export function SearchPalette({ open, onClose, isOwner }: { open: boolean; onClose: () => void; isOwner: boolean }) {
  const route = useRoute();
  const desktop = useIsDesktop();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  // The highlighted row only matters to arrow keys: on a phone nothing is shown as pre-selected.
  const [keyNav, setKeyNav] = useState(false);
  const [data, setData] = useState<Loaded | null>(null);
  const [status, setStatus] = useState<Status>('loading');
  const seq = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const uid = useId();

  function load() {
    const my = ++seq.current;
    setStatus((s) => (data ? s : 'loading'));
    // Person hits are for the owner, who can read the full people list (name + @username).
    Promise.all([listProjects(), listAllTasks(), isOwner ? listPeople() : Promise.resolve([] as SearchPerson[])])
      .then(([projects, tasks, people]) => {
        if (my !== seq.current) return;
        setData({ projects, tasks, people });
        setStatus('ready');
      })
      .catch(() => {
        if (my === seq.current) setStatus('error');
      });
  }

  // Each open: fresh query, refreshed data.
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setActive(0);
    setKeyNav(false);
    load();
    return () => {
      seq.current++;
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const trimmed = query.trim();
  const hits = useMemo<SearchHit[]>(() => {
    if (!data) return [];
    return trimmed ? searchAll(query, { ...data, isOwner }) : recentProjects(data.projects);
  }, [data, query, trimmed, isOwner]);
  useEffect(() => setActive(0), [query]);

  const grouped = useMemo(() => {
    let idx = 0;
    return GROUPS.map((g) => ({
      ...g,
      label: !trimmed && g.kind === 'project' ? ('search.recent' as const) : g.label,
      items: hits.filter((h) => h.kind === g.kind).map((h) => ({ hit: h, idx: idx++ })),
    })).filter((g) => g.items.length > 0);
  }, [hits, trimmed]);

  useEffect(() => {
    if (keyNav) listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [active, hits, keyNav]);

  function choose(hit: SearchHit) {
    onClose();
    const from = route.name === 'today' ? 'today' : undefined;
    if (hit.kind === 'project') navigate(`project/${hit.id}`, false, from);
    else if (hit.kind === 'task') {
      const key = hit.projectId ?? PERSONAL;
      requestOpenTask(hit.id, key);
      navigate(`project/${key}`, false, from);
    } else if (isOwner) navigate('people');
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (hits.length === 0) return;
      if (!keyNav) {
        setKeyNav(true); // first press lights the current row
        return;
      }
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive((a) => (a + step + hits.length) % hits.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const hit = hits[active];
      if (hit) choose(hit);
      else input.current?.blur(); // phone: "Go" with nothing to open just hides the keyboard
    }
  }

  const showBusy = status === 'loading' && !data;
  let body;
  if (showBusy) {
    body = (
      <div className="search-note" role="status">
        <Spinner size={18} /> {t('search.loading')}
      </div>
    );
  } else if (status === 'error' && !data) {
    body = (
      <div className="search-note" role="alert">
        <span>{t('search.error')}</span>
        <Button variant="secondary" size="sm" onClick={load}>
          {t('common.retry')}
        </Button>
      </div>
    );
  } else if (hits.length === 0) {
    if (!trimmed) body = <p className="search-note">{t(isOwner ? 'search.start' : 'search.startFriend')}</p>;
    else
      body =
        status === 'loading' ? (
          <div className="search-note" role="status">
            <Spinner size={18} /> {t('search.loading')}
          </div>
        ) : (
          <p className="search-note">{t('search.empty', { q: trimmed })}</p>
        );
  } else {
    body = grouped.map((g) => (
      <div key={g.kind} role="group" aria-label={t(g.label)}>
        <div className="search-group">{t(g.label)}</div>
        {g.items.map(({ hit, idx }) => (
          <button
            key={`${hit.kind}-${hit.id}`}
            id={`${uid}-${idx}`}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={idx === active}
            className={hit.done ? 'search-hit is-done' : 'search-hit'}
            onMouseMove={() => idx !== active && setActive(idx)}
            onClick={() => choose(hit)}
          >
            <span className="search-hit-icon" aria-hidden="true">
              <Icon name={hit.kind === 'project' ? 'board' : hit.kind === 'task' ? 'check' : 'person'} size={18} />
            </span>
            <span className="search-hit-text">
              <span className="search-hit-title">{hit.title}</span>
              {(hit.sub || (hit.kind === 'task' && hit.projectId === null)) && (
                <span className="search-hit-sub">{hit.sub ?? t('board.personal')}</span>
              )}
            </span>
            <span className="search-hit-chevron" aria-hidden="true"><Icon name="chevronRight" size={16} /></span>
          </button>
        ))}
      </div>
    ));
  }

  const field = (
    <div className="search-field">
      <Icon name="search" size={18} />
      <input
        ref={input}
        data-autofocus
        type="search"
        role="combobox"
        aria-expanded={hits.length > 0}
        aria-controls={`${uid}-list`}
        aria-activedescendant={hits.length > 0 && (keyNav || desktop) ? `${uid}-${active}` : undefined}
        aria-label={t('search.title')}
        className="search-input"
        placeholder={t(isOwner ? 'search.placeholder' : 'search.placeholderFriend')}
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        enterKeyHint="go"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={onKeyDown}
      />
      {query && (
        <button
          type="button"
          className="search-clear"
          aria-label={t('search.clear')}
          onClick={() => {
            setQuery('');
            input.current?.focus();
          }}
        >
          <Icon name="close" size={14} />
        </button>
      )}
      <kbd className="search-kbd">{shortcutLabel()}</kbd>
    </div>
  );

  const list = (
    <div
      ref={listRef}
      id={`${uid}-list`}
      role="listbox"
      aria-label={t('search.title')}
      className="search-list"
      data-keynav={keyNav || undefined}
      // Phone: scrolling the results hides the keyboard, as in the phone's own search.
      onTouchMove={() => {
        if (!desktop && document.activeElement === input.current) input.current?.blur();
      }}
    >
      {body}
    </div>
  );

  if (!desktop) {
    return (
      <PhoneSearch open={open} onClose={onClose} cancelLabel={t('common.cancel')} label={t('search.title')} field={field}>
        {list}
      </PhoneSearch>
    );
  }

  return (
    <Sheet open={open} onClose={onClose} title={t('search.title')}>
      <div className="search-palette">
        {field}
        {list}
        <p className="search-keys" aria-hidden="true">
          {t('search.keys')}
        </p>
      </div>
    </Sheet>
  );
}

/**
 * Phone search page: covers the app, field and Cancel pinned at the top, results below sized to
 * the visible viewport so the last row can scroll above the on-screen keyboard. Locks the page,
 * focuses the field, Escape closes, focus returns to the trigger.
 */
function PhoneSearch({
  open,
  onClose,
  cancelLabel,
  label,
  field,
  children,
}: {
  open: boolean;
  onClose: () => void;
  cancelLabel: string;
  label: string;
  field: ReactNode;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const release = lockPage();
    root.current?.querySelector<HTMLElement>('[data-autofocus]')?.focus({ preventScroll: true });
    const vv = window.visualViewport;
    const fit = () => setHeight(vv ? Math.round(vv.height) : null);
    fit();
    vv?.addEventListener('resize', fit);
    return () => {
      vv?.removeEventListener('resize', fit);
      release();
      previous?.focus?.({ preventScroll: true });
    };
  }, [open]);

  if (!open) return null;
  return createPortal(
    <div
      ref={root}
      className="search-screen"
      role="dialog"
      aria-modal="true"
      aria-label={label}
      style={height ? { height } : undefined}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="search-bar">
        {field}
        <button type="button" className="search-cancel" onClick={onClose}>
          {cancelLabel}
        </button>
      </div>
      {children}
    </div>,
    document.body,
  );
}
