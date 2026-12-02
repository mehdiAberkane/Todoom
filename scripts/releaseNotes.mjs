// The release notes (docs/notes-de-version.md): one « ## » section per version,
// « ## Prochaine version » for the one being written. Plain functions, used by
// scripts/release.mjs and tested in releaseNotes.test.mjs.

export const NOTES_FILE = "docs/notes-de-version.md";
export const NEXT_TITLE = "Prochaine version";

/** The text of the section titled `title` (« ## title »), trimmed; null when absent or empty. */
export function sectionOf(text, title) {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => l.trim() === `## ${title}`);
  if (start < 0) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => l.startsWith("## "));
  const body = (end < 0 ? rest : rest.slice(0, end)).join("\n").trim();
  return body || null;
}

/**
 * The notes with « Prochaine version » named after the version released (v1.2.3);
 * null when there is nothing to name (no such section, or an empty one).
 */
export function nameNext(text, version) {
  if (!sectionOf(text, NEXT_TITLE)) return null;
  return text.replace(/^## Prochaine version[ \t]*$/m, `## v${version}`);
}
