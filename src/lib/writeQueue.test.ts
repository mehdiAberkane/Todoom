import { afterEach, describe, expect, it, vi } from "vitest";
import type { Backend } from "./backend";
import type { IssueReason } from "./validate";
import { droppedWithMove, RETRY_DELAYS_MS, waits, WriteQueue, type PendingOp, type QueueEvents, type WriteFailure } from "./writeQueue";

/** A folder in memory, written as the real backends write (TOD-224 / TOD-225 conventions). */
function fakeFolder(files: Record<string, string> = {}) {
  const calls: string[] = [];
  let failing = new Set<string>();
  /** Writes of these paths wait until let go: to act while one is being written. */
  const gates = new Map<string, () => void>();
  const held = new Set<string>();
  const stampOf = (content: string) => (JSON.parse(content) as { updatedAt?: string }).updatedAt;
  const backend = {
    async write(path: string, content: string, expected?: string) {
      calls.push(`write ${path}`);
      if (held.has(path)) await new Promise<void>((go) => gates.set(path, go));
      if (failing.has(path)) throw new Error(`Drive a refusé ${path}`);
      const current = files[path];
      // As the backends do: a dated file gone is "", a file of another date is given back.
      if (current === undefined && expected) return "";
      if (current !== undefined && expected !== undefined && (stampOf(current) ?? "") !== expected) return current;
      files[path] = content;
      return null;
    },
    async remove(path: string) {
      calls.push(`remove ${path}`);
      for (const p of Object.keys(files)) if (p === path || p.startsWith(path + "/")) delete files[p];
    },
    async archiveCardFiles(boardId: string, cardId: string, back: boolean) {
      calls.push(`archive ${boardId}/${cardId} ${back ? "back" : "away"}`);
    },
    async moveCardToBoard(from: string, to: string, cardId: string, content: string, expected: string) {
      calls.push(`relocate ${from}->${to} ${cardId}`);
      const src = `boards/${from}/cards/${cardId}.json`;
      if (files[src] !== undefined && stampOf(files[src]) !== expected) return files[src];
      delete files[src];
      files[`boards/${to}/cards/${cardId}.json`] = content;
      return null;
    },
  };
  return {
    files,
    calls,
    backend: backend as unknown as Backend,
    fail: (...paths: string[]) => (failing = new Set(paths)),
    hold: (path: string) => held.add(path),
    letGo: (path: string) => {
      held.delete(path);
      gates.get(path)?.();
      gates.delete(path);
    },
  };
}

function listener() {
  const seen = {
    statuses: [] as string[],
    unsaved: [] as string[][],
    failures: [] as WriteFailure[][],
    nextRetry: [] as (number | null)[],
    refused: [] as IssueReason[],
    reloads: 0,
  };
  const events: QueueEvents = {
    status: (s) => seen.statuses.push(s),
    unsaved: (paths) => seen.unsaved.push(paths),
    failed: (failures, next) => (seen.failures.push(failures), seen.nextRetry.push(next)),
    refused: (reason) => seen.refused.push(reason),
    reload: () => seen.reloads++,
  };
  return { seen, events };
}

const card = (title: string, updatedAt: string, extra: object = {}) => JSON.stringify({ id: "c1", title, columnId: "todo", updatedAt, ...extra });
const write = (content: string, base?: string): PendingOp => ({ kind: "write", content, ...(base ? { base } : {}) });
const CARD = "boards/b1/cards/c1.json";
const settle = async (q: WriteQueue) => {
  await Promise.resolve();
  await q.idle();
};

afterEach(() => vi.useRealTimers());
const last = <T,>(list: readonly T[]): T | undefined => list[list.length - 1];

describe("the write queue (TOD-240)", () => {
  it("writes the changes in order, then says it is synced and nothing is left", async () => {
    const folder = fakeFolder();
    const { seen, events } = listener();
    const q = new WriteQueue(folder.backend, events);
    q.enqueue("boards/b1/board.json", write(JSON.stringify({ id: "b1", name: "Todoom" })));
    q.enqueue(CARD, write(card("Carte", "2026-01-01T00:00:00.000Z")));
    await settle(q);
    expect(folder.calls).toEqual(["write boards/b1/board.json", `write ${CARD}`]);
    expect(JSON.parse(folder.files[CARD]).title).toBe("Carte");
    expect(q.ops.size).toBe(0);
    expect(last(seen.statuses)).toBe("synced");
    expect(last(seen.unsaved)).toEqual([]);
    expect(seen.unsaved[0]).toEqual(["boards/b1/board.json"]);
  });

  it("keeps a failed change and tries it again later, sooner after a success", async () => {
    vi.useFakeTimers();
    const folder = fakeFolder();
    const { seen, events } = listener();
    const q = new WriteQueue(folder.backend, events, () => 1_000);
    folder.fail(CARD);
    q.enqueue(CARD, write(card("Carte", "2026-01-01T00:00:00.000Z")));
    await vi.advanceTimersByTimeAsync(0);
    expect(q.ops.has(CARD)).toBe(true);
    expect(last(seen.statuses)).toBe("error");
    expect(last(seen.failures)).toEqual([{ path: CARD, error: `Drive a refusé ${CARD}` }]);
    expect(last(seen.nextRetry)).toBe(1_000 + RETRY_DELAYS_MS[0]);

    // Still failing: the next wait is longer.
    await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]);
    expect(last(seen.nextRetry)).toBe(1_000 + RETRY_DELAYS_MS[1]);

    folder.fail();
    await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[1]);
    expect(q.ops.size).toBe(0);
    expect(last(seen.failures)).toEqual([]);
    expect(last(seen.nextRetry)).toBeNull();
    expect(last(seen.statuses)).toBe("synced");
  });

  it("retries at once when asked, from the first delay again", async () => {
    vi.useFakeTimers();
    const folder = fakeFolder();
    const { seen, events } = listener();
    const q = new WriteQueue(folder.backend, events, () => 0);
    folder.fail(CARD);
    q.enqueue(CARD, write(card("Carte", "2026-01-01T00:00:00.000Z")));
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0]);
    expect(last(seen.nextRetry)).toBe(RETRY_DELAYS_MS[1]);
    const again = q.retryNow();
    await vi.advanceTimersByTimeAsync(50);
    await again;
    expect(last(seen.nextRetry)).toBe(RETRY_DELAYS_MS[0]);
  });

  it("bases a second change of a file on the first one: on what the disk had, or on what is being written", async () => {
    const folder = fakeFolder({ [CARD]: card("Carte", "2026-01-01T00:00:00.000Z") });
    const { events } = listener();
    const q = new WriteQueue(folder.backend, events);
    const original = folder.files[CARD];
    const first = card("Titre 1", "2026-01-02T00:00:00.000Z");
    folder.hold(CARD);
    q.enqueue(CARD, write(first, original));
    await Promise.resolve();
    expect(q.busy).toBe(true);
    // Being written now: the disk will have the first change.
    q.enqueue(CARD, write(card("Titre 2", "2026-01-03T00:00:00.000Z"), "ignored"));
    expect((q.ops.get(CARD) as { base?: string }).base).toBe(first);
    // Not written yet: the disk is where it was.
    q.enqueue(CARD, write(card("Titre 3", "2026-01-04T00:00:00.000Z"), "ignored too"));
    expect((q.ops.get(CARD) as { base?: string }).base).toBe(first);
    folder.letGo(CARD);
    await settle(q);
    expect(JSON.parse(folder.files[CARD]).title).toBe("Titre 3");
    expect(q.ops.size).toBe(0);
  });

  it("merges with an agent's change and reads the folder again once through", async () => {
    const before = card("Carte", "2026-01-01T00:00:00.000Z");
    const folder = fakeFolder({ [CARD]: card("Carte", "2026-01-02T00:00:00.000Z", { branch: "feat/x" }) });
    const { seen, events } = listener();
    const q = new WriteQueue(folder.backend, events);
    q.enqueue(CARD, write(card("Carte", "2026-01-03T00:00:00.000Z", { columnId: "doing" }), before));
    await settle(q);
    expect(JSON.parse(folder.files[CARD])).toMatchObject({ columnId: "doing", branch: "feat/x" });
    expect(seen.reloads).toBe(1);
    expect(seen.refused).toEqual([]);
  });

  it("says when the same field changed on both sides, and when the card is gone", async () => {
    const before = card("Carte", "2026-01-01T00:00:00.000Z");
    const folder = fakeFolder({ [CARD]: card("Le leur", "2026-01-02T00:00:00.000Z") });
    const { seen, events } = listener();
    const q = new WriteQueue(folder.backend, events);
    q.enqueue(CARD, write(card("Le mien", "2026-01-03T00:00:00.000Z"), before));
    await settle(q);
    expect(seen.refused).toEqual([{ code: "decided", field: "Le mien\u0000title" }]);

    const gone = "boards/b1/cards/c2.json";
    q.enqueue(gone, write(JSON.stringify({ id: "c2", name: "Partie", updatedAt: "2026-01-02T00:00:00.000Z" }), JSON.stringify({ id: "c2", updatedAt: "2026-01-01T00:00:00.000Z" })));
    await settle(q);
    expect(last(seen.refused)).toEqual({ code: "gone", field: "Partie" });
    expect(folder.files[gone]).toBeUndefined();
  });

  it("adds history to the file on disk instead of replacing it", async () => {
    const path = "boards/b1/history/c1/PC.json";
    const event = (at: string) => ({ at, by: { host: "PC" }, field: "column", from: "todo", to: "doing" });
    const folder = fakeFolder({ [path]: JSON.stringify({ cardId: "c1", writer: "PC", events: [event("2026-01-01T00:00:00.000Z")] }) });
    const q = new WriteQueue(folder.backend, listener().events);
    q.enqueue(path, { kind: "write", append: true, content: JSON.stringify({ cardId: "c1", writer: "PC", events: [event("2026-01-02T00:00:00.000Z")] }) });
    await settle(q);
    expect(JSON.parse(folder.files[path]).events).toHaveLength(2);
  });

  it("drops the writes inside a removed folder, and removes only once what it waits for is written", async () => {
    const folder = fakeFolder();
    const q = new WriteQueue(folder.backend, listener().events);
    const target = "boards/b2/cards/c1.json";
    folder.fail(target);
    q.enqueue(target, write(card("Carte", "2026-01-01T00:00:00.000Z")));
    q.enqueue(CARD, { kind: "remove", after: [target] });
    await settle(q);
    expect(waits(q.ops.get(CARD)!, q.ops)).toBe(true);
    expect(folder.calls).not.toContain(`remove ${CARD}`);
    folder.fail();
    await q.retryNow();
    expect(last(folder.calls)).toBe(`remove ${CARD}`);

    q.enqueue("boards/b3/board.json", write(JSON.stringify({ id: "b3" })));
    folder.hold("boards/b3/board.json");
    q.enqueue("boards/b4/cards/x.json", write(card("x", "2026-01-01T00:00:00.000Z")));
    q.enqueue("boards/b4", { kind: "remove" });
    expect([...q.ops.keys()]).not.toContain("boards/b4/cards/x.json");
    folder.letGo("boards/b3/board.json");
    await settle(q);
  });

  it("moves a card to its archive and back", async () => {
    const folder = fakeFolder();
    const q = new WriteQueue(folder.backend, listener().events);
    q.enqueue("boards/b1/archive/c1/away", { kind: "move", boardId: "b1", cardId: "c1", back: false });
    await settle(q);
    expect(folder.calls).toEqual(["archive b1/c1 away"]);
  });

  it("gives up a move to another board changed meanwhile, with its history there, and reads again", async () => {
    const folder = fakeFolder({ [CARD]: card("Carte", "2026-01-05T00:00:00.000Z") });
    const { seen, events } = listener();
    const q = new WriteQueue(folder.backend, events);
    const history = "boards/b2/history/c1/PC.json";
    folder.hold("first");
    q.enqueue("first", write(JSON.stringify({ id: "x" })));
    await Promise.resolve();
    q.enqueue("boards/b1/archive/c1/to-b2", {
      kind: "relocate",
      from: "b1",
      to: "b2",
      cardId: "c1",
      content: card("Carte", "2026-01-06T00:00:00.000Z"),
      expected: "2026-01-01T00:00:00.000Z",
      title: "Carte",
      boardName: "Autre",
    });
    q.enqueue(history, { kind: "write", append: true, content: JSON.stringify({ cardId: "c1", writer: "PC", events: [] }) });
    expect(droppedWithMove(q.ops, "b2", "c1")).toEqual([history]);
    folder.letGo("first");
    await settle(q);
    expect(seen.refused).toEqual([{ code: "move_changed", field: "Carte\u0000Autre" }]);
    expect(folder.files[history]).toBeUndefined();
    expect(folder.files["boards/b2/cards/c1.json"]).toBeUndefined();
    expect(seen.reloads).toBe(1);
  });

  it("reads the folder again after a write in progress when a read was asked meanwhile", async () => {
    const folder = fakeFolder();
    const { seen, events } = listener();
    const q = new WriteQueue(folder.backend, events);
    folder.hold(CARD);
    q.enqueue(CARD, write(card("Carte", "2026-01-01T00:00:00.000Z")));
    await Promise.resolve();
    expect(q.busy).toBe(true);
    q.askReload();
    expect(seen.reloads).toBe(0);
    folder.letGo(CARD);
    await settle(q);
    expect(q.busy).toBe(false);
    expect(seen.reloads).toBe(1);
  });

  it("writes nothing while held, everything once released, and nothing after it is disposed", async () => {
    vi.useFakeTimers();
    const folder = fakeFolder();
    const q = new WriteQueue(folder.backend, listener().events);
    await q.hold();
    q.enqueue(CARD, write(card("Carte", "2026-01-01T00:00:00.000Z")));
    await vi.advanceTimersByTimeAsync(0);
    expect(folder.calls).toEqual([]);
    q.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(folder.calls).toEqual([`write ${CARD}`]);

    // A failure waiting for its retry when the app lets the queue go: no retry comes.
    folder.fail(CARD);
    q.enqueue(CARD, write(card("Carte 2", "2026-01-02T00:00:00.000Z")));
    await vi.advanceTimersByTimeAsync(0);
    q.dispose();
    await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[4] * 2);
    expect(folder.calls.filter((c) => c === `write ${CARD}`)).toHaveLength(2);
    q.open();
    folder.fail();
    await q.retryNow();
    expect(q.ops.size).toBe(0);
  });

  it("holds a round asked while writing for when the current one is through", async () => {
    const folder = fakeFolder();
    const { seen, events } = listener();
    const q = new WriteQueue(folder.backend, events);
    folder.hold("a");
    q.enqueue("a", write(JSON.stringify({ id: "a" })));
    await Promise.resolve();
    q.enqueue("b", write(JSON.stringify({ id: "b" })));
    folder.letGo("a");
    await settle(q);
    await settle(q);
    expect(folder.calls).toEqual(["write a", "write b"]);
    expect(q.ops.size).toBe(0);
    expect(last(seen.statuses)).toBe("synced");
  });
});
