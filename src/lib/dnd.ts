import { useMemo, useRef } from "react";
import { getLang, t } from "./i18n";
import {
  closestCorners,
  getFirstCollision,
  KeyboardCode,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
  type Announcements,
  type KeyboardCoordinateGetter,
} from "@dnd-kit/core";

/** What dnd-kit tells a screen reader, in the interface's language, with names rather than internal ids (TOD-256). */
export function dragAccessibility(name: (id: string) => string) {
  const of = (x: { id: string | number }) => name(String(x.id));
  const announcements: Announcements = {
    onDragStart: ({ active }) => t("drag.start", { item: of(active) }),
    onDragOver: ({ active, over }) => (over && over.id !== active.id ? t("drag.over", { item: of(active), place: of(over) }) : t(over ? "drag.home" : "drag.nowhere", { item: of(active) })),
    onDragEnd: ({ active, over }) => (over ? t("drag.end", { item: of(active), place: of(over) }) : t("drag.cancel", { item: of(active) })),
    onDragCancel: ({ active }) => t("drag.cancel", { item: of(active) }),
  };
  return { screenReaderInstructions: { draggable: t("drag.instructions") }, announcements };
}

/** The same, kept from one render to the next: `name` is the latest one given. */
export function useDragAccessibility(name: (id: string) => string) {
  const latest = useRef(name);
  latest.current = name;
  const lang = getLang();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the texts follow the language
  return useMemo(() => dragAccessibility((id) => latest.current(id)), [lang]);
}

/** The style moving what is dragged, or makes room for it: whole pixels, never scaled. */
export const translate = (move: { x: number; y: number } | null) => (move ? `translate3d(${Math.round(move.x)}px, ${Math.round(move.y)}px, 0)` : undefined);

const DIRECTIONS: string[] = [KeyboardCode.Down, KeyboardCode.Right, KeyboardCode.Up, KeyboardCode.Left];
// The drag preview is slightly rotated, so its box is off by a few pixels.
const TOLERANCE_PX = 10;

/**
 * Arrow keys move the dragged item onto the nearest card or column in that
 * direction. Same idea as dnd-kit's sortableKeyboardCoordinates, with a tolerance.
 */
const keyboardCoordinates: KeyboardCoordinateGetter = (event, { context }) => {
  if (!DIRECTIONS.includes(event.code)) return undefined;
  event.preventDefault();
  const { active, collisionRect, droppableRects, droppableContainers, over } = context;
  if (!active || !collisionRect) return undefined;

  // A target lies entirely on that side: the column the item sits in is never "to
  // the left". Up and down stay within the same column.
  const sameColumn = (rect: { left: number; right: number }) =>
    rect.left < collisionRect.right - TOLERANCE_PX && rect.right > collisionRect.left + TOLERANCE_PX;
  const candidates = droppableContainers.getEnabled().filter((entry) => {
    const rect = entry.id !== active.id && droppableRects.get(entry.id);
    if (!rect) return false;
    switch (event.code) {
      case KeyboardCode.Down:
        return sameColumn(rect) && rect.top >= collisionRect.bottom - TOLERANCE_PX;
      case KeyboardCode.Up:
        return sameColumn(rect) && rect.bottom <= collisionRect.top + TOLERANCE_PX;
      case KeyboardCode.Right:
        return rect.left >= collisionRect.right - TOLERANCE_PX;
      default:
        return rect.right <= collisionRect.left + TOLERANCE_PX;
    }
  });
  const collisions = closestCorners({ active, collisionRect, droppableRects, droppableContainers: candidates, pointerCoordinates: null });
  let id = getFirstCollision(collisions, "id");
  if (id === over?.id && collisions.length > 1) id = collisions[1].id;
  const rect = id != null ? droppableRects.get(id) : undefined;
  return rect ? { x: rect.left, y: rect.top } : undefined;
};

// Constants: new options at each render would give new sensors, and dnd-kit would
// then redraw every card (TOD-158).
const POINTER = { activationConstraint: { distance: 5 } };
// On a touch screen a finger that moves scrolls the columns (TOD-264): a card is taken
// only once held still a moment.
const TOUCH = { activationConstraint: { delay: 250, tolerance: 8 } };
const KEYBOARD = {
  coordinateGetter: keyboardCoordinates,
  keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] },
};

/**
 * Mouse and keyboard drag and drop. Mouse: a 5 px move starts a drag, so a plain
 * click still opens or selects. Keyboard: Space picks up, arrows move, Space or
 * Enter drops, Escape cancels; Enter alone stays free to open a card.
 */
export function useDragSensors() {
  return useSensors(useSensor(MouseSensor, POINTER), useSensor(TouchSensor, TOUCH), useSensor(KeyboardSensor, KEYBOARD));
}
