// What is wrong in the data folder (TOD-162): the same findings and words for the
// app, the todoom command and its MCP server. Files are judged by the app's own
// loader (parse), so there is no second set of rules.
import type { Board, Card } from "../types";
import { claimLabel } from "./claim";
import { keyClashes } from "./shortid";
import { locale, t } from "./i18n";
import { formatSize } from "./attachments";
import type { IssueReason } from "./validate";

export const FOLLOWERS = ["comments", "history", "attachments"] as const;
/** A folder kept next to a card: its comments, history or attachments. */
export interface Follower {
  folder: (typeof FOLLOWERS)[number];
  cardId: string;
  boardId?: string;
}

export type Finding =
  | { kind: "ignored"; path: string; reason: IssueReason }
  | { kind: "conflict"; path: string; copies: string[] }
  | { kind: "copy" | "tmp" | "lock"; path: string }
  | { kind: "duplicateNumber"; boardId: string; number: number; cards: string[] }
  | { kind: "duplicateKey"; key: string; boards: string[] }
  | { kind: "deadLink"; cardId: string; other: string }
  | { kind: "orphan"; folder: Follower["folder"]; cardId: string; boardId?: string }
  | { kind: "staleClaim"; cardId: string; by: string; since: string }
  | { kind: "inAgent"; cardId: string };

export interface Examined {
  boards: Board[];
  cards: Record<string, Card[]>;
  issues: { path: string; reason: IssueReason }[];
  conflicts: { main: string; copies: string[] }[];
}

/** A claim with nothing written on its card for this long is worth a look. */
export const STALE_CLAIM_MS = 24 * 3_600_000;

/** A loading problem, in the current language. */
export const issueText = (reason: IssueReason) =>
  t(`issue.${reason.code}`, {
    field: reason.field ?? "",
    max: reason.max?.toLocaleString(locale()) ?? "",
    size: reason.size === undefined ? "" : formatSize(reason.size),
  });

const plain = (name: string) => name.normalize("NFD").replace(/\p{M}/gu, "").trim().toLowerCase();

export function diagnose(data: Examined, extra: { followers: Follower[]; coldIds: Set<string>; now?: number }): Finding[] {
  const now = extra.now ?? Date.now();
  const findings: Finding[] = [
    ...data.issues.map((i) => ({ kind: "ignored" as const, path: i.path, reason: i.reason })),
    ...data.conflicts.map((c) => ({ kind: "conflict" as const, path: c.main, copies: c.copies })),
  ];
  const all = Object.values(data.cards).flat();
  const known = new Set([...all.map((c) => c.id), ...extra.coldIds]);
  // A card that is there but can't be used is reported above, not as gone.
  for (const i of data.issues) {
    const file = /\/cards\/([^/ ]+)(?: \(\d+\))?\.json$/.exec(i.path);
    if (file) known.add(file[1]);
  }

  // Two boards with one key make « TOD-12 » ambiguous (TOD-274); the first keeps it.
  for (const c of keyClashes(data.boards)) findings.push({ kind: "duplicateKey", key: c.key, boards: c.boards });

  for (const board of data.boards) {
    const cards = data.cards[board.id] ?? [];
    const numbers = new Map<number, string[]>();
    for (const c of cards) if (c.number !== undefined) numbers.set(c.number, [...(numbers.get(c.number) ?? []), c.id]);
    for (const [number, ids] of numbers) if (ids.length > 1) findings.push({ kind: "duplicateNumber", boardId: board.id, number, cards: ids });

    const agent = board.columns.find((c) => plain(c.name) === "agent")?.id;
    for (const c of cards) {
      for (const l of c.links) if (!known.has(l.cardId)) findings.push({ kind: "deadLink", cardId: c.id, other: l.cardId });
      if (c.archivedAt) continue;
      if (c.claimedBy && now - Date.parse(c.updatedAt) > STALE_CLAIM_MS) {
        findings.push({ kind: "staleClaim", cardId: c.id, by: claimLabel(c.claimedBy), since: c.claimedBy.at });
      }
      if (agent && c.columnId === agent) findings.push({ kind: "inAgent", cardId: c.id });
    }
  }

  for (const f of extra.followers) if (!known.has(f.cardId)) findings.push({ kind: "orphan", ...f });
  return findings;
}

/** One finding in a sentence; `card` names a card for a reader (short id and title). */
export function findingText(f: Finding, names: { card: (id: string) => string; board: (id: string) => string }): string {
  switch (f.kind) {
    case "ignored":
      return t("doctor.ignored", { path: f.path, reason: issueText(f.reason) });
    case "conflict":
      return t("doctor.conflict", { path: f.path, copies: f.copies.map((c) => c.split("/").pop()!).join(", ") });
    case "copy":
    case "tmp":
    case "lock":
      return t(`doctor.${f.kind}`, { path: f.path });
    case "duplicateNumber":
      return t("doctor.duplicateNumber", { board: names.board(f.boardId), number: f.number, cards: f.cards.map(names.card).join(", ") });
    case "duplicateKey":
      return t("doctor.duplicateKey", { key: f.key, holder: names.board(f.boards[0]), others: f.boards.slice(1).map(names.board).join(", ") });
    case "deadLink":
      return t("doctor.deadLink", { card: names.card(f.cardId), other: f.other });
    case "orphan":
      return t("doctor.orphan", { path: `${f.boardId ? `boards/${f.boardId}/` : ""}${f.folder}/${f.cardId}` });
    case "staleClaim":
      return t("doctor.staleClaim", { card: names.card(f.cardId), by: f.by, since: new Date(f.since).toLocaleDateString(locale()) });
    case "inAgent":
      return t("doctor.inAgent", { card: names.card(f.cardId) });
  }
}

/** What a put-away conflict copy holds that the card no longer does. */
export function differences(copy: Card, current: Card, board: Board) {
  const name = (list: { id: string; name: string }[], id: string | null | undefined) => list.find((x) => x.id === id)?.name ?? "—";
  const shown = (c: Card) => ({
    title: c.title,
    description: c.description,
    column: name(board.columns, c.columnId),
    priority: name(board.priorities ?? [], c.priority),
    labels: (c.labels ?? []).map((l) => name(board.labels, l)).join(", ") || "—",
    due: c.due ?? "—",
    checklist: (c.checklist ?? []).map((i) => `[${i.done ? "x" : " "}] ${i.text}`).join("\n") || "—",
  });
  const [then, now] = [shown(copy), shown(current)];
  return (Object.keys(then) as (keyof typeof then)[]).filter((k) => then[k] !== now[k]).map((field) => ({ field, copy: then[field], current: now[field] }));
}

/** The card taking a copy's content back: what a person writes; not its number, links, holder or files. */
export function withCopy(current: Card, copy: Card, board: Board): Card {
  return {
    ...current,
    title: copy.title,
    description: copy.description ?? "",
    columnId: board.columns.some((c) => c.id === copy.columnId) ? copy.columnId : current.columnId,
    priority: copy.priority ?? null,
    labels: copy.labels ?? [],
    due: copy.due ?? null,
    checklist: copy.checklist ?? [],
  };
}
