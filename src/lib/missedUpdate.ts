// An update that was started but not installed (TOD-198): on Windows the app closes
// as soon as the installer starts, and nobody is left to see it fail. The version is
// noted before (update_note.rs) and compared with the running one at the next start.

const numbers = (version: string) => version.split(".").map(Number);

/** The version noted when the app still runs an older one, else null: installed, or overtaken. */
export function missedUpdate(noted: string | null, running: string): string | null {
  if (!noted) return null;
  const [a, b] = [numbers(noted), numbers(running)];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i] ? noted : null;
  return null;
}

/** Where the installer of a version can be downloaded by hand. */
export const releasePage = (version: string) => `https://github.com/mehdiAberkane/Todoom/releases/tag/v${version}`;
