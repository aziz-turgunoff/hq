import { useSortable } from '@dnd-kit/sortable';
import type { CSSProperties, KeyboardEvent, MouseEvent } from 'react';
import type { BoardProject } from '../lib/data';
import { t } from '../i18n';
import { Icon } from '../ui';

export interface ProjectCardProps {
  project: BoardProject;
  /** Names of everyone else on the project, co-founders first; '' when the names are unknown; null when nobody else is on it. */
  sharedWith: string | null;
  /** The floating copy under the finger while dragging. */
  overlay?: boolean;
  /** The card's place in the column while its copy is being dragged. */
  placeholder?: boolean;
}

/** The card's face: name, one line (next step, else description), and a shared marker. Calm by design. */
export function ProjectCard({ project, sharedWith, overlay, placeholder }: ProjectCardProps) {
  const line = project.next_step || project.description;
  return (
    <div className={['pcard', overlay && 'is-overlay', placeholder && 'is-placeholder'].filter(Boolean).join(' ')}>
      <div className="pcard-name">{project.name}</div>
      {line && <div className="pcard-line">{line}</div>}
      {sharedWith !== null && (
        <div className="pcard-meta">
          <Icon name="people" size={14} weight={2} />
          {sharedWith ? t('board.sharedWith', { name: sharedWith }) : t('board.shared')}
        </div>
      )}
    </div>
  );
}

export interface SortableProjectCardProps extends ProjectCardProps {
  canDrag: boolean;
  onOpen: (p: BoardProject) => void;
  /** True for a moment after a drop, so the drop's click does not open the sheet. */
  suppressClick: () => boolean;
  /** Phones: where a card dragged in from another section would land, relative to this card. */
  dropHint?: 'before' | 'after' | null;
}

/**
 * A card that can be dragged (long-press on touch, a short drag with a mouse) or tapped to open.
 * Projects the viewer cannot change stay tappable but do not drag.
 */
export function SortableProjectCard({ project, sharedWith, canDrag, onOpen, suppressClick, dropHint }: SortableProjectCardProps) {
  const { setNodeRef, attributes, listeners, transform, transition, isDragging } = useSortable({
    id: project.id,
    data: { stage: project.stage },
    disabled: !canDrag,
  });
  const style: CSSProperties = {
    transform: transform ? `translate3d(${Math.round(transform.x)}px, ${Math.round(transform.y)}px, 0)` : undefined,
    transition,
  };
  const open = (e: MouseEvent) => {
    if (suppressClick()) {
      e.preventDefault();
      return;
    }
    onOpen(project);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onOpen(project);
    }
  };
  return (
    <div
      ref={setNodeRef}
      style={style}
      className={['pcard-slot', canDrag && 'is-draggable', dropHint && `is-drop-${dropHint}`].filter(Boolean).join(' ')}
      data-id={project.id}
      {...attributes}
      {...listeners}
      role="button"
      tabIndex={0}
      aria-label={project.name}
      onClick={open}
      onKeyDown={onKeyDown}
      // Android raises the context menu on a long press; the long press is our drag.
      onContextMenu={(e) => {
        const touch = (e.nativeEvent as PointerEvent).pointerType === 'touch' || window.matchMedia('(pointer: coarse)').matches;
        if (canDrag && touch) e.preventDefault();
      }}
    >
      <ProjectCard project={project} sharedWith={sharedWith} placeholder={isDragging} />
    </div>
  );
}
