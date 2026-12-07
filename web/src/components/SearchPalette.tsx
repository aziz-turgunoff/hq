// Search palette (Ctrl+K / Cmd+K): one box to find a project, a task or a person. Data loads
// when it opens (never at app start) from the lists the viewer can already read; the last result
// is shown at once on the next open and refreshed behind it. Money tables are never touched.
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { Task } from "../../../shared/types";
import { t } from "../i18n";
import {
  listPeople,
  listProjects,
  listTasks,
  type BoardProject,
} from "../lib/data";
import { requestOpenTask } from "../lib/openTask";
import { PERSONAL, navigate, useRoute } from "../lib/router";
import {
  searchAll,
  shortcutLabel,
  type SearchHit,
  type SearchPerson,
} from "../lib/search";
import { Button, Icon, Sheet, Spinner } from "../ui";

interface Loaded {
  projects: BoardProject[];
  tasks: Task[];
  people: SearchPerson[];
}

type Status = "loading" | "ready" | "error";

const GROUPS = [
  { kind: "project", label: "search.projects" },
  { kind: "task", label: "search.tasks" },
  { kind: "person", label: "search.people" },
] as const;

export function SearchPalette({
  open,
  onClose,
  isOwner,
}: {
  open: boolean;
  onClose: () => void;
  isOwner: boolean;
}) {
  const route = useRoute();
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [data, setData] = useState<Loaded | null>(null);
  const [status, setStatus] = useState<Status>("loading");
  const seq = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const uid = useId();

  function load() {
    const my = ++seq.current;
    setStatus((s) => (data ? s : "loading"));
    // Person hits are for the owner, who can read the full people list (name + @username).
    Promise.all([
      listProjects(),
      listTasks({}),
      isOwner ? listPeople() : Promise.resolve([] as SearchPerson[]),
    ])
      .then(([projects, tasks, people]) => {
        if (my !== seq.current) return;
        setData({ projects, tasks, people });
        setStatus("ready");
      })
      .catch(() => {
        if (my === seq.current) setStatus("error");
      });
  }

  // Each open: fresh query, refreshed data.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    load();
    return () => {
      seq.current++;
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const hits = useMemo<SearchHit[]>(
    () => (data ? searchAll(query, { ...data, isOwner }) : []),
    [data, query, isOwner],
  );
  useEffect(() => setActive(0), [query]);

  const grouped = useMemo(() => {
    let idx = 0;
    return GROUPS.map((g) => ({
      ...g,
      items: hits
        .filter((h) => h.kind === g.kind)
        .map((h) => ({ hit: h, idx: idx++ })),
    })).filter((g) => g.items.length > 0);
  }, [hits]);

  useEffect(() => {
    listRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [active, hits]);

  function choose(hit: SearchHit) {
    onClose();
    const from = route.name === "today" ? "today" : undefined;
    if (hit.kind === "project") navigate(`project/${hit.id}`, false, from);
    else if (hit.kind === "task") {
      requestOpenTask(hit.id);
      navigate(`project/${hit.projectId ?? PERSONAL}`, false, from);
    } else if (isOwner) navigate("people");
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (hits.length === 0) return;
      const step = e.key === "ArrowDown" ? 1 : -1;
      setActive((a) => (a + step + hits.length) % hits.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const hit = hits[active];
      if (hit) choose(hit);
    }
  }

  const trimmed = query.trim();
  const showBusy = status === "loading" && !data;
  let body;
  if (showBusy) {
    body = (
      <div className="search-note" role="status">
        <Spinner size={18} /> {t("search.loading")}
      </div>
    );
  } else if (status === "error" && !data) {
    body = (
      <div className="search-note" role="alert">
        <span>{t("search.error")}</span>
        <Button variant="secondary" size="sm" onClick={load}>
          {t("common.retry")}
        </Button>
      </div>
    );
  } else if (!trimmed) {
    body = (
      <p className="search-note">
        {t(isOwner ? "search.start" : "search.startFriend")}
      </p>
    );
  } else if (hits.length === 0) {
    body =
      status === "loading" ? (
        <div className="search-note" role="status">
          <Spinner size={18} /> {t("search.loading")}
        </div>
      ) : (
        <p className="search-note">{t("search.empty", { q: trimmed })}</p>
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
            className={hit.done ? "search-hit is-done" : "search-hit"}
            onMouseMove={() => idx !== active && setActive(idx)}
            onClick={() => choose(hit)}
          >
            <span className="search-hit-icon" aria-hidden="true">
              <Icon
                name={
                  hit.kind === "project"
                    ? "board"
                    : hit.kind === "task"
                      ? "check"
                      : "person"
                }
                size={18}
              />
            </span>
            <span className="search-hit-text">
              <span className="search-hit-title">{hit.title}</span>
              {(hit.sub || (hit.kind === "task" && hit.projectId === null)) && (
                <span className="search-hit-sub">
                  {hit.sub ?? t("board.personal")}
                </span>
              )}
            </span>
          </button>
        ))}
      </div>
    ));
  }

  return (
    <Sheet open={open} onClose={onClose} title={t("search.title")}>
      <div className="search-palette">
        <div className="search-field">
          <Icon name="search" size={18} />
          <input
            ref={input}
            data-autofocus
            type="search"
            role="combobox"
            aria-expanded={hits.length > 0}
            aria-controls={`${uid}-list`}
            aria-activedescendant={
              hits.length > 0 ? `${uid}-${active}` : undefined
            }
            aria-label={t("search.title")}
            className="search-input"
            placeholder={t(
              isOwner ? "search.placeholder" : "search.placeholderFriend",
            )}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
          />
          <kbd className="search-kbd">{shortcutLabel()}</kbd>
        </div>
        <div
          ref={listRef}
          id={`${uid}-list`}
          role="listbox"
          aria-label={t("search.title")}
          className="search-list"
        >
          {body}
        </div>
        <p className="search-keys" aria-hidden="true">
          {t("search.keys")}
        </p>
      </div>
    </Sheet>
  );
}
