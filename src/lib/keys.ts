// Keyboard helpers shared by the board and the app.

/** True while the user types in a field: one-letter shortcuts must not steal the key. */
export function isTyping(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  return el.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}

/** A window is open (card editor, search…): board shortcuts wait. */
export const modalOpen = () => !!document.querySelector(".modal, .setup");

/** The card that has the keyboard focus, if any. */
export function focusedCardId(): string | null {
  const el = document.activeElement as HTMLElement | null;
  return el?.closest?.("[data-card-id]")?.getAttribute("data-card-id") ?? null;
}

export function focusCard(id: string | null | undefined) {
  if (id) (document.querySelector(`[data-card-id="${CSS.escape(id)}"]`) as HTMLElement | null)?.focus();
}

/**
 * The card an arrow key leads to. `columns` are the visible card ids, column
 * by column. Up and down stay in the column; left and right jump to the
 * nearest column holding cards, at the same height or its last card.
 * With nothing focused, the first card of the board.
 */
export function nextCard(columns: string[][], current: string | null, key: Arrow): string | null {
  const col = current ? columns.findIndex((c) => c.includes(current)) : -1;
  if (col < 0) return columns.find((c) => c.length)?.[0] ?? null;
  const row = columns[col].indexOf(current!);
  if (key === "ArrowUp") return columns[col][Math.max(0, row - 1)];
  if (key === "ArrowDown") return columns[col][Math.min(columns[col].length - 1, row + 1)];
  const step = key === "ArrowRight" ? 1 : -1;
  for (let i = col + step; i >= 0 && i < columns.length; i += step) {
    if (columns[i].length) return columns[i][Math.min(row, columns[i].length - 1)];
  }
  return current;
}

type Arrow = "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight";

/**
 * The same in lanes (TOD-331): `rows` are the lanes, each with the card ids of its columns.
 * Up and down follow the column from lane to lane; left and right stay in the lane.
 */
export function nextInLanes(rows: string[][][], current: string | null, key: Arrow): string | null {
  const row = current ? rows.findIndex((cells) => cells.some((c) => c.includes(current))) : -1;
  if (row < 0) return rows.flat().find((c) => c.length)?.[0] ?? null;
  if (key === "ArrowLeft" || key === "ArrowRight") return nextCard(rows[row], current, key);
  const col = rows[row].findIndex((c) => c.includes(current!));
  return nextCard([rows.flatMap((cells) => cells[col])], current, key);
}

/**
 * Shift + arrow (TOD-331): the card reached joins the selection with the one left; going
 * back over a card already selected lets go of the one left instead.
 */
export function extended(selected: ReadonlySet<string>, from: string, to: string): Set<string> {
  const next = new Set(selected);
  if (from === to) return next.add(from);
  if (next.has(from) && next.has(to)) next.delete(from);
  else next.add(from).add(to);
  return next;
}

/** The shortcuts, as listed in the help (key, description key). {shift}… are key names, translated there. */
export const SHORTCUTS: [string, string][] = [
  ["Ctrl + K", "keys.palette"],
  ["Ctrl + {shift} + F", "keys.searchAll"],
  ["/", "keys.search"],
  ["N", "keys.newCard"],
  ["← ↑ → ↓", "keys.arrows"],
  ["E, {enter}", "keys.edit"],
  ["A", "keys.archive"],
  ["Ctrl + Z", "keys.undo"],
  ["Ctrl + Y, Ctrl + {shift} + Z", "keys.redo"],
  ["Ctrl + Alt + N", "keys.capture"],
  ["Ctrl + {click}, {shift} + {click}", "keys.select"],
  ["X", "keys.selectOne"],
  ["{shift} + ← ↑ → ↓", "keys.extend"],
  ["Ctrl + A", "keys.selectAll"],
  ["Alt + T, Alt + R", "keys.verdict"],
  ["Alt + ↓, Alt + ↑", "keys.queue"],
  ["Ctrl + {enter}", "keys.save"],
  ["{esc}", "keys.escape"],
  ["?", "keys.help"],
];
