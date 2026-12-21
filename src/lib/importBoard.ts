// An imported file made into a board, its cards and their comments, all of it
// checked before anything is written (TOD-187). The app, the command and the
// MCP server write the same board.
import type { Author, Board, Card, CardComment } from "../types";
import { t } from "./i18n";
import type { ImportedBoard } from "./importer";
import { isDoneName } from "./links";
import { uid } from "./utils";
import { boardProblem, cardProblem, commentProblem, type IssueReason } from "./validate";

export interface PreparedImport {
  board: Board;
  cards: Card[];
  comments: CardComment[];
  /** What Todoom couldn't read back, left out: the titles of the cards, and how many comments of the others. */
  skipped: { cards: string[]; comments: number };
}

/** The import can't be made at all: its board itself wouldn't be read back. */
export class ImportRefused extends Error {
  constructor(readonly reason: IssueReason) {
    super(reason.code);
  }
}

/** A comment's date, or the import's when it has none that can be read. */
function dateOr(date: string, at: string): string {
  const time = /^\d{4}-\d{2}-\d{2}T/.test(date) ? Date.parse(date) : NaN;
  return Number.isNaN(time) ? at : new Date(time).toISOString();
}

const SOURCES = { trello: "Trello", gitlab: "GitLab", github: "GitHub" } as const;

/** `existing`: the boards already there, the new one goes after them. `more`: fields of the board the import doesn't give. */
export function prepareImport(imported: ImportedBoard, existing: Board[], author: Author, at: string, more: Partial<Board> = {}): PreparedImport {
  const orders = existing.map((b) => b.order).filter((o): o is number => o !== undefined);
  const columns = imported.columns.map((name) => ({ id: uid(), name, ...(isDoneName(name) ? { collapsed: true } : {}) }));
  const labels = imported.labels.map((l) => ({ id: uid(), name: l.name, color: l.color }));
  const board: Board = {
    id: uid(),
    name: imported.name,
    columns,
    labels,
    ...(orders.length ? { order: Math.max(...orders) + 1 } : {}),
    // The repository of GitHub issues (TOD-265): its pull requests show on the board.
    ...(imported.repo ? { repo: imported.repo } : {}),
    createdAt: at,
    updatedAt: at,
    ...more,
  };
  const problem = boardProblem(board);
  if (problem) throw new ImportRefused(problem);

  const result: PreparedImport = { board, cards: [], comments: [], skipped: { cards: [], comments: 0 } };
  const inColumn = new Map<string, number>();
  for (const c of imported.cards) {
    const columnId = columns.find((col) => col.name === c.column)?.id ?? columns[0].id;
    const order = inColumn.get(columnId) ?? 0;
    const card: Card = {
      id: uid(),
      number: result.cards.length + 1,
      boardId: board.id,
      columnId,
      order,
      title: c.title,
      description: c.description,
      labels: c.labels.map((name) => labels.find((l) => l.name === name)?.id).filter((id): id is string => !!id),
      priority: null,
      due: c.due,
      checklist: c.checklist.map((item) => ({ id: uid(), text: item.text, done: item.done })),
      links: [],
      branch: null,
      mergeRequest: null,
      claimedBy: null,
      archivedAt: c.archived ? at : null,
      createdAt: at,
      updatedAt: at,
    };
    if (cardProblem(card)) {
      result.skipped.cards.push(String(c.title));
      continue;
    }
    inColumn.set(columnId, order + 1);
    result.cards.push(card);
    for (const m of c.comments) {
      const comment: CardComment = {
        id: uid(),
        cardId: card.id,
        createdAt: dateOr(m.date, at),
        author,
        text: t("import.commentBy", { author: m.author, source: SOURCES[imported.source], text: m.text }),
      };
      if (commentProblem(comment)) result.skipped.comments++;
      else result.comments.push(comment);
    }
  }
  return result;
}
