import { STAGES, type Stage } from '../../../shared/types';
import { t, type TKey } from '../i18n';
import { PageShell, Skeleton } from '../ui';

export const stageLabel = (s: Stage) => t(`stage.${s}` as TKey);
export const stageColor = (s: Stage) => `var(--stage-${s})`;

function Column({ stage, loading }: { stage: Stage; loading?: boolean }) {
  return (
    <section className={loading ? 'board-column' : 'board-column is-empty'} aria-label={stageLabel(stage)}>
      <header className="board-column-head">
        <span className="board-dot" style={{ background: stageColor(stage) }} />
        <h2 className="board-column-name">{stageLabel(stage)}</h2>
        {!loading && <span className="board-count">0</span>}
      </header>
      <div className="board-column-body">
        {loading ? (
          <>
            <Skeleton height={64} radius={12} />
            <Skeleton height={64} radius={12} />
          </>
        ) : (
          <p className="board-column-empty">{t('board.noProjects')}</p>
        )}
      </div>
    </section>
  );
}

/**
 * Stage columns: stacked sections on phones, horizontal columns from 900 px (CSS only).
 * Task 7 fills them with project cards and drops `is-empty` for stages that have some.
 */
export function BoardColumns({ loading }: { loading?: boolean }) {
  return (
    <div className="board">
      <div className="board-scroller">
        {STAGES.map((s) => (
          <Column key={s} stage={s} loading={loading} />
        ))}
      </div>
    </div>
  );
}

export default function Board() {
  return (
    <PageShell title={t('nav.board')} subtitle={t('board.emptyHint')} wide>
      <BoardColumns />
      <p className="board-foot">{t('board.emptyFoot')}</p>
    </PageShell>
  );
}
