// A change made on a copy that is no longer the one on disk (an agent wrote the
// card meanwhile, Drive brought another computer's version) is applied onto the
// disk's version, field by field, instead of replacing it (TOD-154).

import type { Backend } from "./backend";
import { nextUpdatedAt } from "./utils";

type Json = Record<string, unknown>;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The disk's version with the fields changed from `base` to `ours`. */
export function threeWay(base: Json, ours: Json, theirs: Json): Json {
  const out = { ...theirs };
  for (const key of new Set([...Object.keys(base), ...Object.keys(ours)])) {
    if (same(base[key], ours[key])) continue;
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
export function mergeList(base: unknown, ours: unknown, theirs: unknown, key: string): unknown {
  if (!Array.isArray(ours)) return ours;
  const list = (v: unknown): Item[] => (Array.isArray(v) ? v.filter((i): i is Item => typeof i === "object" && i !== null) : []);
  const id = (i: Item) => String(i[key]);
  const [b, o, t] = [list(base), list(ours), list(theirs)];
  const inBase = new Map(b.map((i) => [id(i), i]));
  const inOurs = new Map(o.map((i) => [id(i), i]));
  const inTheirs = new Map(t.map((i) => [id(i), i]));
  /** Our version when we changed or added it, else the disk's. */
  const pick = (k: string) => {
    const mine = inOurs.get(k);
    const before = inBase.get(k);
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

/** settings.json: by key, and its lists of named things item by item (TOD-217). */
export function mergeSettings(base: Json, ours: Json, theirs: Json): Json {
  const out = threeWay(base, ours, theirs);
  for (const [field, key] of [
    ["boardCategories", "id"],
    ["cardTemplates", "name"],
  ] as const) {
    if (same(base[field], ours[field]) || ours[field] === undefined) continue;
    out[field] = mergeList(base[field], ours[field], theirs[field], key);
  }
  return out;
}

export type Merge = (base: Json, ours: Json, theirs: Json) => Json;

const stamp = (file: Json) => (typeof file.updatedAt === "string" ? file.updatedAt : "");

/**
 * Writes `content`, made from `base` (the file as it was then). True when the
 * file had changed since and the two were merged: what is shown is then behind.
 */
export async function writeOver(backend: Pick<Backend, "write">, path: string, content: string, base?: string, merge: Merge = threeWay): Promise<boolean> {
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
    const theirs = JSON.parse(current) as Json;
    const later = stamp(ours) > stamp(theirs) ? stamp(ours) : stamp(theirs);
    next = JSON.stringify({ ...merge(from, ours, theirs), updatedAt: nextUpdatedAt(later) }, null, 2);
    expected = stamp(theirs);
  }
  throw new Error(`${path} change sans cesse : écriture reportée.`);
}
