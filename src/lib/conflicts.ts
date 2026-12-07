// Google Drive conflict copies (TOD-151). When two computers write a file at once,
// Drive keeps both: « <id>.json » and « <id> (1).json ». The app, the todoom
// command and the agent follow the same rule: among the files named after a card,
// in its board's folder, the one updated last is the card. Any other name is not.

/** The card a file of cards/ is named after: <id>.json or « <id> (n).json ». */
export function cardFileId(name: string): string | null {
  return /^([A-Za-z0-9_-]{1,128})(?: \([0-9]{1,4}\))?\.json$/.exec(name)?.[1] ?? null;
}

/** board.json, or one of its conflict copies. */
export const isBoardFile = (name: string) => /^board(?: \([0-9]{1,4}\))?\.json$/.test(name);

/** « boards/<board>/cards/<id> (n).json »: what may be put away once merged. */
export function isConflictCopy(path: string): boolean {
  const p = path.split("/");
  return p.length === 4 && p[0] === "boards" && /^[A-Za-z0-9_-]{1,128}$/.test(p[1]) && p[2] === "cards" && p[3].includes(" (") && cardFileId(p[3]) !== null;
}

/** Of two files of one card: the one updated last (no date: the oldest), then the one properly named. */
export function isNewerFile(a: { name: string; updatedAt?: string }, b: { name: string; updatedAt?: string }): boolean {
  const [x, y] = [a.updatedAt ?? "", b.updatedAt ?? ""];
  return x !== y ? x > y : !a.name.includes(" (") && b.name.includes(" (");
}
