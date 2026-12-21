// What Todoom settled on its own when two writes crossed (TOD-268): a field changed
// here and elsewhere where ours was kept, an undo refused because the card changed
// since, a Drive conflict copy put away. Kept on this computer only (localStorage),
// with the value set aside, so it can be seen and taken back.
import type { Card, FileEntry } from "../types";
import type { UndoGroup } from "./undo";
import { EDITABLE, type Field } from "./merge";
import { localGet, localSet, uid } from "./utils";

type Json = Record<string, unknown>;

/** One field settled: our value kept, the other one set aside. `item`: an item of a list (a checklist line, a label…). */
export interface JournalField {
  field: string;
  item?: string;
  mine: unknown;
  other: unknown;
}

export interface JournalEntry {
  id: string;
  at: string;
  /** decided: a write merged, a field settled; undo: an undo or redo left cards alone. */
  kind: "decided" | "undo";
  /** The file written, for « decided ». */
  path?: string;
  /** The card's title, the board's name… */
  name: string;
  fields: JournalField[];
  /** For « undo »: how many changes were left alone. */
  n?: number;
}

const KEY = "todoom-conflict-journal";
const SEEN_KEY = "todoom-conflict-journal-seen";
/** The most entries kept; the oldest go first. */
export const MAX_JOURNAL = 200;

export function loadJournal(): JournalEntry[] {
  try {
    const list = JSON.parse(localGet(KEY) ?? "[]");
    return Array.isArray(list) ? list.filter((e): e is JournalEntry => !!e && typeof e === "object" && typeof e.id === "string" && typeof e.at === "string" && Array.isArray(e.fields)) : [];
  } catch {
    return [];
  }
}

/** The journal with `entry` first, capped; written to this computer's storage. */
export function addToJournal(journal: JournalEntry[], entry: JournalEntry): JournalEntry[] {
  const next = [entry, ...journal].slice(0, MAX_JOURNAL);
  localSet(KEY, JSON.stringify(next));
  return next;
}

export function clearJournal(): JournalEntry[] {
  localSet(KEY, "[]");
  return [];
}

/** When the journal was last opened: what came after is new. */
export const journalSeenAt = () => localGet(SEEN_KEY) ?? "";
export const markJournalSeen = (at = new Date().toISOString()) => localSet(SEEN_KEY, at);

const isItem = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
/** The key mergeList gives an item: its id, or for a link its type and card. */
const keyOf = (i: Json) => (typeof i.id === "string" ? i.id : typeof i.type === "string" && typeof i.cardId === "string" ? `${i.type}:${i.cardId}` : typeof i.name === "string" ? i.name : undefined);
const itemIn = (list: unknown, key: string) => (Array.isArray(list) ? list.find((i) => isItem(i) && keyOf(i) === key) : undefined);

/** « checklist[abc] » → checklist, abc; « sections.ci » → sections, ci; « title » → title. */
function splitField(path: string): { field: string; item?: string } {
  const list = /^([^[.]+)\[(.*)\]$/.exec(path);
  if (list) return { field: list[1], item: list[2] };
  const dot = path.indexOf(".");
  return dot > 0 ? { field: path.slice(0, dot), item: path.slice(dot + 1) } : { field: path };
}

/**
 * The entry for a write merged with the disk's version (see writeOver): each field settled,
 * with our value, kept, and the disk's, set aside.
 */
export function decidedEntry(path: string, name: string, decided: string[], ours: Json, theirs: Json, at = new Date()): JournalEntry {
  const fields = [...new Set(decided)].map((p) => {
    const { field, item } = splitField(p);
    if (item === undefined) return { field, mine: ours[field], other: theirs[field] };
    const pick = (side: Json) => (isItem(side[field]) && !Array.isArray(side[field]) ? (side[field] as Json)[item] : itemIn(side[field], item));
    return { field, item, mine: pick(ours), other: pick(theirs) };
  });
  return { id: uid(), at: at.toISOString(), kind: "decided", path, name, fields };
}

export const undoEntry = (name: string, n: number, at = new Date()): JournalEntry => ({ id: uid(), at: at.toISOString(), kind: "undo", name, fields: [], n });

/** What an undo group is known by in the journal: its first card's title, else its board's name. */
function groupName(group: UndoGroup): string {
  const first = group.entries[0] as { before?: { title?: string; name?: string } | null; after?: { title?: string; name?: string } | null } | undefined;
  const named = first?.after ?? first?.before;
  return named?.title ?? named?.name ?? "";
}

/** The journal after an undo or redo: an entry when it left `stale` changes alone, else as it was. */
export const afterUndo = (journal: JournalEntry[], group: UndoGroup, stale: number, at = new Date()): JournalEntry[] =>
  stale > 0 ? addToJournal(journal, undoEntry(groupName(group), stale, at)) : journal;

/** The card a file path names: boards/<board>/cards/<card>.json. */
export function cardOfPath(path: string | undefined): { boardId: string; cardId: string } | null {
  const m = path ? /^boards\/([A-Za-z0-9_-]{1,128})\/cards\/([A-Za-z0-9_-]{1,128})\.json$/.exec(path) : null;
  return m ? { boardId: m[1], cardId: m[2] } : null;
}

const takeable = (field: string): field is Field => (EDITABLE as readonly string[]).includes(field);

/**
 * The card with the value set aside taken back: the whole field, or the one item of a list
 * (the others as they are now). Null for a field the card window doesn't edit (order, dates…)
 * or a value that isn't one.
 */
export function takeBack(card: Card | undefined, f: JournalField): Card | null {
  if (!card || !takeable(f.field)) return null;
  if (f.item === undefined) return { ...card, [f.field]: f.other ?? null };
  const list = card[f.field];
  if (!Array.isArray(list)) return null;
  const others = (list as unknown[]).filter((i) => !(isItem(i) && keyOf(i) === f.item));
  if (f.other === undefined) return { ...card, [f.field]: others };
  const at = (list as unknown[]).findIndex((i) => isItem(i) && keyOf(i) === f.item);
  const next = [...others];
  next.splice(at < 0 ? next.length : at, 0, f.other);
  return { ...card, [f.field]: next };
}

/** A Drive conflict copy of a card, put away in its board's conflicts/ folder, and the fields where it differs from the card now. */
export interface CardCopy {
  path: string;
  boardId: string;
  cardId: string;
  /** When it was put away (the millis in its name). */
  at: string;
  title: string;
  fields: JournalField[];
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The card copies among the files of the conflicts/ folders (« <card id> (n) <millis>.json »),
 * newest first, with the fields that differ from the card as it is: those can be taken back.
 * A copy of a card no longer found, or that differs in nothing editable, is left out.
 */
export function cardCopies(files: FileEntry[], cardOf: (boardId: string, cardId: string) => Card | undefined): CardCopy[] {
  const out: CardCopy[] = [];
  for (const file of files) {
    const m = /^boards\/([A-Za-z0-9_-]{1,128})\/conflicts\/([A-Za-z0-9_-]{1,128})(?: \(\d+\))? (\d{1,15})\.json$/.exec(file.path);
    if (!m) continue;
    const card = cardOf(m[1], m[2]);
    if (!card) continue;
    let copy: Json;
    try {
      copy = JSON.parse(file.content) as Json;
    } catch {
      continue;
    }
    if (!isItem(copy)) continue;
    const fields = EDITABLE.filter((f) => f !== "columnId" && !same(copy[f], card[f])).map((field) => ({ field, mine: card[field], other: copy[field] }));
    if (fields.length) out.push({ path: file.path, boardId: m[1], cardId: m[2], at: new Date(Number(m[3])).toISOString(), title: card.title, fields });
  }
  return out.sort((a, b) => b.at.localeCompare(a.at));
}

/** Entries and copies come after the journal was last opened: the counter in the sidebar. */
export const unseen = (journal: JournalEntry[], copies: Pick<CardCopy, "at">[], seenAt: string) =>
  journal.filter((e) => e.at > seenAt).length + copies.filter((c) => c.at > seenAt).length;

/** The journal with a write decided over another one (TOD-268), as a state update. */
export const recordDecided =
  (...args: Parameters<typeof decidedEntry>) =>
  (journal: JournalEntry[]): JournalEntry[] =>
    addToJournal(journal, decidedEntry(...args));

/** The journal after an undo or a redo, as a state update. */
export const undoneIn =
  (...args: Parameters<typeof afterUndo> extends [JournalEntry[], ...infer R] ? R : never) =>
  (journal: JournalEntry[]): JournalEntry[] =>
    afterUndo(journal, ...args);

