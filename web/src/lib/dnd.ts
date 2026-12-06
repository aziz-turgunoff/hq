// Drag-and-drop settings shared by the stage Board (Task 7) and the project's status columns
// (Task 8), so both feel the same: a short mouse drag or a long press on touch, cards win over
// the column under them, and the same auto-scroll.
import {
  PointerSensor,
  TouchSensor,
  closestCorners,
  pointerWithin,
  useSensor,
  useSensors,
  type Active,
  type CollisionDetection,
  type Over,
} from '@dnd-kit/core';
import type { PointerEvent as ReactPointerEvent } from 'react';

/**
 * Mouse and pen only: a short drag (6 px) picks a card up. Touch goes to the TouchSensor
 * (long-press), so a finger can still scroll the page; a plain PointerSensor would also claim
 * touch pointers and fight the scroll.
 */
export class MousePointerSensor extends PointerSensor {
  static activators = [
    {
      eventName: 'onPointerDown' as const,
      handler: ({ nativeEvent: e }: ReactPointerEvent) => e.isPrimary && e.button === 0 && e.pointerType !== 'touch',
    },
  ];
}

/** Mouse: 6 px. Touch: long press of 250 ms within 5 px, so a swipe still scrolls. */
export function useDragSensors() {
  return useSensors(
    useSensor(MousePointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
  );
}

export const AUTO_SCROLL = { threshold: { x: 0.15, y: 0.12 }, acceleration: 14 };

/** Cards win over the column they sit in; outside every droppable, the closest one. */
export function columnCollision(prefix: string): CollisionDetection {
  return (args) => {
    const within = pointerWithin(args);
    if (within.length) {
      const card = within.find((c) => !String(c.id).startsWith(prefix) && c.id !== args.active.id);
      if (card) return [card];
      const col = within.find((c) => String(c.id).startsWith(prefix));
      return col ? [col] : within.slice(0, 1);
    }
    return closestCorners(args);
  };
}

/** The dragged card's centre is below the centre of `over`. */
export function isBelow(active: Active, over: Over): boolean {
  const r = active.rect.current.translated;
  return !!r && r.top + r.height / 2 > over.rect.top + over.rect.height / 2;
}
