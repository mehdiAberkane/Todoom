// What an active filter leaves out, in words (TOD-301): it is kept on this computer, and
// found again days later, a board with cards missing looks like a board that isn't synced.
import type { Label, Priority } from "../types";
import type { BoardFilter } from "./sorting";
import { t } from "./i18n";

/** Swimlanes and sorts hide nothing: they aren't filters. */
export const isFiltering = (f: BoardFilter): boolean => f.query.trim() !== "" || f.labels.length > 0 || f.priorities.length > 0 || f.due !== "" || !!f.parent;

/** Each thing asked for, by its name. `parent`: the name of the parent card. */
export function filterNames(f: BoardFilter, labels: Label[], priorities: Priority[], parent: string): string[] {
  // A label deleted since goes on hiding every card, with no chip left to say it.
  const name = (list: { id: string; name: string }[], id: string) => list.find((x) => x.id === id)?.name ?? t("board.filterGone");
  return [
    ...(f.query.trim() ? [`« ${f.query.trim()} »`] : []),
    ...f.priorities.map((id) => name(priorities, id)),
    ...f.labels.map((id) => name(labels, id)),
    ...(f.due ? [t(`dueFilter.${f.due}`)] : []),
    ...(f.parent ? [t("parts.filterChip", { name: parent })] : []),
  ];
}

/** Cards left out of each column: those it holds, less those that pass the filter. */
export const hiddenByColumn = (all: Record<string, string[]>, shown: Record<string, string[]>): Record<string, number> =>
  Object.fromEntries(Object.entries(all).map(([id, cards]) => [id, cards.length - (shown[id]?.length ?? 0)]));
