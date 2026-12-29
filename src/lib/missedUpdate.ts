// An update that was started but not installed (TOD-198): on Windows the app closes
// as soon as the installer starts, and nobody is left to see it fail. The version is
// noted before (update_note.rs) and compared with the running one at the next start.

const numbers = (version: string) => version.split(".").map(Number);

/** Whether version `a` comes after `b`. */
export function isNewer(a: string, b: string): boolean {
  const [x, y] = [numbers(a), numbers(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/** The version noted when the app still runs an older one, else null: installed, or overtaken. */
export const missedUpdate = (noted: string | null, running: string): string | null => (noted && isNewer(noted, running) ? noted : null);

/** Where the installer of a version can be downloaded by hand. */
export const releasePage = (version: string) => `https://github.com/mehdiAberkane/Todoom/releases/tag/v${version}`;
