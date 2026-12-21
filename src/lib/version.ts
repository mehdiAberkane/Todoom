// The installed todoom command against the app of the same computer (TOD-263). The app
// writes its version in its presence file (.presence/<computer>.json, every minute);
// the command reads the one of its own computer and says when it is older. That file
// is in the shared folder: a version read there only ever makes a warning.

/** The presence file of a computer, in the data folder. */
export const presencePath = (host: string) => `.presence/${host.replace(/[^\w-]/g, "_")}.json`;

const parts = (v: string) => (/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(v) ? v.split(".").map(Number) : null);

/** Whether `a` is a later version than `b` (x.y.z); false when either isn't one. */
export function isNewer(a: unknown, b: unknown): boolean {
  const pa = typeof a === "string" ? parts(a) : null;
  const pb = typeof b === "string" ? parts(b) : null;
  if (!pa || !pb) return false;
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] > pb[i];
  return false;
}

/** The app's version when the command is older (from a presence file's content), else null. */
export function appAhead(presence: unknown, command: string): string | null {
  const version = (presence as { version?: unknown } | null)?.version;
  return isNewer(version, command) ? (version as string) : null;
}
