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

const ID = /^[A-Za-z0-9_-]{1,128}$/;
/** « <stem> (n).json » → « <stem> (n) », when <stem> is one of `stems` (or any id when null). */
function copyStem(name: string, stems: string[] | null): string | null {
  const m = /^([A-Za-z0-9_-]{1,128}) \([0-9]{1,4}\)\.json$/.exec(name);
  return m && (stems === null || stems.includes(m[1])) ? name.slice(0, -".json".length) : null;
}

/**
 * Where a Drive conflict copy goes once merged (TOD-151, TOD-227): a card's copy
 * (« boards/<b>/cards/<id> (n).json »), the board's (« board (n).json ») or its project
 * sheet's (« info (n).json ») into the board's conflicts/ folder; the shared settings'
 * (« settings (n).json ») into conflicts/ at the root. Kept there, never read again.
 * null: not a conflict copy, nothing to move.
 */
export function conflictDestination(path: string, millis: number): string | null {
  const p = path.split("/");
  if (p.length === 1) {
    const stem = copyStem(p[0], ["settings"]);
    return stem && `conflicts/${stem} ${millis}.json`;
  }
  if (p[0] !== "boards" || !ID.test(p[1])) return null;
  const stem = p.length === 4 && p[2] === "cards" ? copyStem(p[3], null) : p.length === 3 ? copyStem(p[2], ["board", "info"]) : null;
  return stem && `boards/${p[1]}/conflicts/${stem} ${millis}.json`;
}

/** A conflict copy that may be put away once merged (see conflictDestination). */
export const isConflictCopy = (path: string) => conflictDestination(path, 0) !== null;

/** The file a conflict copy is a copy of: « board (1).json » → « board.json »; the path itself otherwise. */
export const mainFileOf = (path: string) => path.replace(/ \([0-9]{1,4}\)\.json$/, ".json");

/** Of two files of one card: the one updated last (no date: the oldest), then the one properly named. */
export function isNewerFile(a: { name: string; updatedAt?: string }, b: { name: string; updatedAt?: string }): boolean {
  const [x, y] = [a.updatedAt ?? "", b.updatedAt ?? ""];
  return x !== y ? x > y : !a.name.includes(" (") && b.name.includes(" (");
}
