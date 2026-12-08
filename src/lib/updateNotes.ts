// What a release says to read before installing it (TOD-125): its notes, from
// docs/notes-de-version.md through release.yml. A release without notes says the
// usual sentence, which is not worth showing.

/** What release.yml writes for a version without notes: the two must stay the same. */
export const USUAL = "Mise à jour installable depuis le bouton de Todoom.";

/** The notes of an update to show before installing it, or null when it has none. */
export function updateNotes(body: string | null | undefined): string | null {
  const text = (body ?? "").trim();
  return text && text !== USUAL ? text : null;
}
