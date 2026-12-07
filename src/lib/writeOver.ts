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

const stamp = (file: Json) => (typeof file.updatedAt === "string" ? file.updatedAt : "");

/**
 * Writes `content`, made from `base` (the file as it was then). True when the
 * file had changed since and the two were merged: what is shown is then behind.
 */
export async function writeOver(backend: Pick<Backend, "write">, path: string, content: string, base?: string): Promise<boolean> {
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
    next = JSON.stringify({ ...threeWay(from, ours, theirs), updatedAt: nextUpdatedAt(later) }, null, 2);
    expected = stamp(theirs);
  }
  throw new Error(`${path} change sans cesse : écriture reportée.`);
}
