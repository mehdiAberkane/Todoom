// How much a forge still answers (TOD-307): GitLab gives its count with each answer, shared by
// everything that uses the account (the other computers, the popups, the agents). glab writes
// those headers before the answer (--include); gh isn't asked for them.

export interface Quota {
  limit: number;
  remaining: number;
  /** Before the count starts again. */
  resetMs: number;
}

/** Below this share of what is allowed, looks wait for the count to start again: the rest is for the others. */
const LOW = 0.25;
export const isLow = (quota: Quota) => quota.remaining <= quota.limit * LOW;

/** What the tool wrote: the headers, when there are some, then the answer. */
export function splitAnswer(output: string): { body: string; quota: Quota | null } {
  if (!output.startsWith("HTTP/")) return { body: output, quota: null };
  const end = /\r?\n\r?\n/.exec(output);
  if (!end) return { body: output, quota: null };
  const headers = new Map(
    output
      .slice(0, end.index)
      .split(/\r?\n/)
      .slice(1)
      .map((line) => [line.slice(0, line.indexOf(":")).trim().toLowerCase(), line.slice(line.indexOf(":") + 1).trim()]),
  );
  const number = (name: string) => (/^\d{1,12}$/.test(headers.get(name) ?? "") ? Number(headers.get(name)) : null);
  const [limit, remaining, reset] = [number("ratelimit-limit"), number("ratelimit-remaining"), number("ratelimit-reset")];
  // By the forge's own clock: this computer's may be wrong.
  const now = Date.parse(headers.get("date") ?? "");
  const known = limit && remaining !== null && reset !== null && !Number.isNaN(now);
  return { body: output.slice(end.index + end[0].length), quota: known ? { limit, remaining, resetMs: Math.max(0, reset * 1000 - now) } : null };
}
