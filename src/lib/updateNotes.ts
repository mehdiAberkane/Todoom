// What a release says to read before installing it (TOD-125): its notes, from
// docs/notes-de-version.md through release.yml. A release without notes says the
// usual sentence, which is not worth showing.

import { isNewer } from "./missedUpdate";

/** What release.yml writes for a version without notes: the two must stay the same. */
export const USUAL = "Mise à jour installable depuis le bouton de Todoom.";

/** The notes of an update to show before installing it, or null when it has none. */
export function updateNotes(body: string | null | undefined): string | null {
  const text = (body ?? "").trim();
  return text && text !== USUAL ? text : null;
}

type Release = { version: string; body?: string; rawJson?: Record<string, unknown> };

/** The notes of earlier versions, which release.yml adds to latest.json; none in an old one. */
function historyOf(raw: Record<string, unknown> | undefined): { version: string; notes: string }[] {
  if (!Array.isArray(raw?.history)) return [];
  return raw.history.filter(
    (v): v is { version: string; notes: string } => typeof v?.version === "string" && /^\d+\.\d+\.\d+$/.test(v.version) && typeof v.notes === "string",
  );
}

/**
 * The notes to read before going from version `since` to this release (TOD-304): its own,
 * then those of each version skipped, newest first, under the number of each.
 */
export function notesSince(release: Release, since: string | undefined): string | null {
  const own = updateNotes(release.body);
  const skipped = since
    ? historyOf(release.rawJson)
        .filter((v) => isNewer(v.version, since) && isNewer(release.version, v.version) && updateNotes(v.notes))
        .sort((a, b) => (isNewer(a.version, b.version) ? -1 : 1))
    : [];
  if (skipped.length === 0) return own;
  return [...(own ? [{ version: release.version, notes: own }] : []), ...skipped].map((v) => `# v${v.version}\n\n${v.notes.trim()}`).join("\n\n");
}
