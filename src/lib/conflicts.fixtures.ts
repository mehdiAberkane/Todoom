// The folder both sides of TOD-151's tests read: the app (src/lib) and the command (cli).
export const board = (id: string, name: string, key: string) =>
  JSON.stringify({ id, name, key, columns: [{ id: "todo", name: "À faire" }, { id: "doing", name: "En cours" }], labels: [], updatedAt: "2026-01-01T00:00:00.000Z" });
export const card = (id: string, boardId: string, title: string, updatedAt: string | undefined, more: object = {}) =>
  JSON.stringify({ id, boardId, columnId: "todo", number: 1, title, createdAt: "2026-01-01T00:00:00.000Z", ...(updatedAt ? { updatedAt } : {}), ...more });

export const files: Record<string, string> = {
  "boards/a/board.json": board("a", "Alpha", "ALP"),
  "boards/b/board.json": board("b", "Beta", "BET"),
  "boards/a/cards/c1.json": card("c1", "a", "Ancienne", "2026-01-02T00:00:00.000Z"),
  "boards/a/cards/c1 (1).json": card("c1", "a", "La plus récente", "2026-01-03T00:00:00.000Z"),
  // Another board's folder, and a name that isn't the card's: neither may hide c1.
  "boards/b/cards/c1.json": card("c1", "a", "Intruse", "2026-12-01T00:00:00.000Z"),
  "boards/a/cards/nimporte.json": card("c1", "a", "Mal nommée", "2026-12-01T00:00:00.000Z"),
};
