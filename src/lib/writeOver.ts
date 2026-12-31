// A change made on a copy that is no longer the one on disk (an agent wrote the
// card meanwhile, Drive brought another computer's version) is applied onto the
// disk's version, field by field, instead of replacing it (TOD-154).

import type { HistoryEvent } from "../types";
import { capped } from "./activity";
import type { Backend } from "./backend";
import { nextUpdatedAt } from "./utils";

type Json = Record<string, unknown>;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The disk's version with the fields changed from `base` to `ours`. `decided` gets the
 * fields changed both here and on disk, to different values: ours is kept (TOD-226).
 */
export function threeWay(base: Json, ours: Json, theirs: Json, decided?: string[]): Json {
  const out = { ...theirs };
  for (const key of new Set([...Object.keys(base), ...Object.keys(ours)])) {
    if (same(base[key], ours[key])) continue;
    if (decided && !same(base[key], theirs[key]) && !same(ours[key], theirs[key])) decided.push(key);
    if (ours[key] === undefined) delete out[key];
    else out[key] = ours[key];
  }
  return out;
}

type Item = Record<string, unknown>;

/**
 * A list of named things (the sidebar's categories, the card templates) merged item by
 * item instead of replaced whole: the items we added, changed or removed since `base`
 * are applied onto the disk's list, so another computer's new item stays. The order is
 * ours when we changed it, the disk's otherwise; the disk's new items come last.
 */
export function mergeList(base: unknown, ours: unknown, theirs: unknown, key: string | ((item: Item) => string), decided?: string[], field = ""): unknown {
  if (!Array.isArray(ours)) return ours;
  const list = (v: unknown): Item[] => (Array.isArray(v) ? v.filter((i): i is Item => typeof i === "object" && i !== null) : []);
  const id = typeof key === "function" ? key : (i: Item) => String(i[key]);
  const [b, o, t] = [list(base), list(ours), list(theirs)];
  const inBase = new Map(b.map((i) => [id(i), i]));
  const inOurs = new Map(o.map((i) => [id(i), i]));
  const inTheirs = new Map(t.map((i) => [id(i), i]));
  /** Our version when we changed or added it, else the disk's. */
  const pick = (k: string) => {
    const mine = inOurs.get(k);
    const before = inBase.get(k);
    const disk = inTheirs.get(k);
    if (decided && mine && before && disk && !same(before, mine) && !same(before, disk) && !same(mine, disk)) decided.push(`${field}[${k}]`);
    if (mine && (!before || !same(before, mine))) return mine;
    return inTheirs.get(k) ?? mine;
  };
  const removedByUs = (k: string) => inBase.has(k) && !inOurs.has(k);
  const removedByThem = (k: string) => inBase.has(k) && !inTheirs.has(k) && same(inBase.get(k), inOurs.get(k));
  const kept = (k: string) => !removedByUs(k) && !removedByThem(k);
  const common = (l: Item[]) => l.map(id).filter((k) => inBase.has(k) && inOurs.has(k));
  const reordered = !same(common(o), common(b).filter((k) => inOurs.has(k)));
  const order = reordered ? [...o.map(id), ...t.map(id).filter((k) => !inOurs.has(k))] : [...t.map(id), ...o.map(id).filter((k) => !inTheirs.has(k))];
  const out: Item[] = [];
  for (const k of new Set(order)) {
    if (!kept(k)) continue;
    const item = pick(k);
    if (item) out.push(item);
  }
  return out;
}

/** A list of strings (a card's labels) merged as a set: what we added or removed, on the disk's list. */
function mergeStrings(base: unknown[], ours: unknown[], theirs: unknown[]): unknown[] {
  const added = ours.filter((v) => !base.includes(v));
  const removed = base.filter((v) => !ours.includes(v));
  const out = theirs.filter((v) => !removed.includes(v));
  for (const v of added) if (!out.includes(v)) out.push(v);
  return out;
}

const isItemList = (v: unknown, key: (i: Item) => string | undefined) => Array.isArray(v) && v.every((i) => typeof i === "object" && i !== null && typeof key(i as Item) === "string");
const byId = (i: Item) => (typeof i.id === "string" ? i.id : undefined);
/** A card's links: a type and a card, no id of their own. */
const byLink = (i: Item) => (typeof i.type === "string" && typeof i.cardId === "string" ? `${i.type}:${i.cardId}` : undefined);
const isPlain = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * A card, a board or a project sheet (TOD-226): by key, as threeWay, but a list of things
 * with an id (labels, columns, priorities, checklist) or of links merged item by item, a
 * list of strings (a card's labels) as a set, and the sheet's `sections` section by
 * section: a label added on disk and one renamed here are both kept.
 */
export function mergeFile(base: Json, ours: Json, theirs: Json, decided?: string[]): Json {
  const plain: string[] = [];
  const out = threeWay(base, ours, theirs, plain);
  /** A field merged deeper: what was decided is said inside it instead. */
  const instead = (key: string, inner: string[]) => {
    const at = plain.indexOf(key);
    if (at >= 0) plain.splice(at, 1);
    plain.push(...inner);
  };
  for (const key of Object.keys(ours)) {
    const [b, o, t] = [base[key], ours[key], theirs[key]];
    if (same(b, o)) continue;
    if (key === "sections" && isPlain(o) && isPlain(t)) {
      const inner: string[] = [];
      out[key] = threeWay(isPlain(b) ? b : {}, o, t, inner);
      instead(key, inner.map((s) => `${key}.${s}`));
      continue;
    }
    const idOf = isItemList(o, byId) && isItemList(t ?? [], byId) ? byId : isItemList(o, byLink) && isItemList(t ?? [], byLink) ? byLink : null;
    if (idOf) {
      const inner: string[] = [];
      out[key] = mergeList(b, o, t, (i) => idOf(i)!, inner, key);
      instead(key, inner);
      continue;
    }
    if (Array.isArray(o) && o.every((v) => typeof v === "string") && Array.isArray(t) && Array.isArray(b ?? [])) {
      out[key] = mergeStrings((b as unknown[] | undefined) ?? [], o, t);
      instead(key, []);
    }
  }
  decided?.push(...plain.filter((k) => k !== "updatedAt"));
  return out;
}

/** settings.json: by key, and its lists of named things item by item (TOD-217). */
export function mergeSettings(base: Json, ours: Json, theirs: Json, decided?: string[]): Json {
  const plain: string[] = [];
  const out = threeWay(base, ours, theirs, plain);
  for (const [field, key] of [
    ["boardCategories", "id"],
    ["ciMachines", "id"],
    ["savedViews", "id"],
    ["cardTemplates", "name"],
  ] as const) {
    if (same(base[field], ours[field]) || ours[field] === undefined) continue;
    const inner: string[] = [];
    out[field] = mergeList(base[field], ours[field], theirs[field], key, inner, field);
    const at = plain.indexOf(field);
    if (at >= 0) plain.splice(at, 1);
    plain.push(...inner);
  }
  decided?.push(...plain.filter((k) => k !== "updatedAt"));
  return out;
}

export type Merge = (base: Json, ours: Json, theirs: Json, decided?: string[]) => Json;

const stamp = (file: Json) => (typeof file.updatedAt === "string" ? file.updatedAt : "");

/**
 * Writes `content`, made from `base` (the file as it was then). True when the
 * file had changed since and the two were merged: what is shown is then behind.
 */
export async function writeOver(
  backend: Pick<Backend, "write">,
  path: string,
  content: string,
  base?: string,
  merge: Merge = mergeFile,
  /** The fields changed both here and on disk: ours was kept (TOD-226), with both versions for the journal (TOD-268). */
  onDecided?: (fields: string[], ours: Json, theirs: Json) => void,
  /** The file is gone since (moved, archived, deleted elsewhere): nothing written (TOD-224). */
  onGone?: () => void,
): Promise<boolean> {
  if (base === undefined) {
    await backend.write(path, content);
    return false;
  }
  const from = JSON.parse(base) as Json;
  const ours = JSON.parse(content) as Json;
  let expected = stamp(from);
  let next = content;
  for (let attempt = 0; attempt < 5; attempt++) {
    // The backend writes only if the file still has that date, else gives it back.
    const current = await backend.write(path, next, expected);
    if (typeof current !== "string") return attempt > 0;
    if (current === "") {
      onGone?.();
      return true;
    }
    const theirs = JSON.parse(current) as Json;
    const later = stamp(ours) > stamp(theirs) ? stamp(ours) : stamp(theirs);
    const decided: string[] = [];
    next = JSON.stringify({ ...merge(from, ours, theirs, decided), updatedAt: nextUpdatedAt(later) }, null, 2);
    if (decided.length) onDecided?.(decided, ours, theirs);
    expected = stamp(theirs);
  }
  throw new Error(`${path} change sans cesse : écriture reportée.`);
}

/** An updatedAt no file has: the backend gives back what the file holds instead of writing. */
const READ_FIRST = "\u0000todoom: read it first";

/** The events of both, once each, in time order, capped as the app caps them. */
export function unionEvents(theirs: HistoryEvent[], ours: HistoryEvent[]): HistoryEvent[] {
  const seen = new Set(theirs.map((e) => JSON.stringify(e)));
  const all = [...theirs, ...ours.filter((e) => !seen.has(JSON.stringify(e)))];
  return capped(all.map((e, i) => [e, i] as const).sort(([a, i], [b, j]) => (a.at < b.at ? -1 : a.at > b.at ? 1 : i - j)).map(([e]) => e));
}

/**
 * Writes this computer's history file of a card (TOD-225) without trusting what the app
 * has of it: the file may not be read yet (downloading, ⚠ left out) and must not be
 * replaced by the few events made since. It is read back first, and the events are
 * added to those there. A file whose events aren't a list is never written over.
 */
export async function appendOver(backend: Pick<Backend, "write">, path: string, content: string): Promise<void> {
  const ours = JSON.parse(content) as { events: HistoryEvent[] };
  let next = content;
  let expected: string | undefined = READ_FIRST;
  for (let attempt = 0; attempt < 5; attempt++) {
    const current = await backend.write(path, next, expected);
    if (typeof current !== "string") return;
    if (current === "") {
      // Not there (yet): written as it is.
      expected = undefined;
      continue;
    }
    const theirs = JSON.parse(current) as Json;
    if (!Array.isArray(theirs.events)) throw new Error(`${path} : l'historique sur le disque n'est pas lisible, il n'est pas écrasé.`);
    next = JSON.stringify({ ...ours, events: unionEvents(theirs.events as HistoryEvent[], ours.events) }, null, 2);
    expected = stamp(theirs);
  }
  throw new Error(`${path} change sans cesse : écriture reportée.`);
}
