import { describe, expect, it } from "vitest";
import type { Card } from "../types";
import { afterLoad, expiredBoards, idOfPath, isHeartbeat, overlay, parse, pendingRetryDelay, fileWritable, forgetGone, settingsWritable, type PendingOp, waits } from "./store";
import { undoPlan } from "./undo";

const board = { id: "b1", name: "Tableau", columns: [{ id: "todo", name: "À faire" }], labels: [], updatedAt: "1" };
const card = (patch: Record<string, unknown> = {}) => JSON.stringify({ id: "c1", columnId: "todo", title: "Carte", updatedAt: "1", ...patch });
const files = (extra: Record<string, string>) =>
  Object.entries({ "boards/b1/board.json": JSON.stringify(board), ...extra }).map(([path, content]) => ({ path, content }));

describe("loading the data folder", () => {
  it("loads valid files without issues", () => {
    const data = parse(files({ "boards/b1/cards/c1.json": card() }));
    expect(data.cards.b1.map((c) => c.title)).toEqual(["Carte"]);
    expect(data.issues).toEqual([]);
  });

  it("shows a card whose due date or link type it can't read, without the date and keeping the link (TOD-94)", () => {
    const data = parse(files({ "boards/b1/cards/c1.json": card({ due: "abc", links: [{ type: "supersedes", cardId: "c2" }] }) }));
    expect(data.issues).toEqual([]);
    expect(data.cards.b1[0]).toMatchObject({ title: "Carte", due: null, links: [{ type: "supersedes", cardId: "c2" }] });
  });

  it("waits silently for a board Google Drive is still downloading, but reports a board really missing", () => {
    const cardsOnly = [
      { path: "boards/b2/cards/c2.json", content: card({ id: "c2" }) },
      { path: "boards/b3/cards/c3.json", content: card({ id: "c3" }) },
    ];
    const data = parse(cardsOnly, ["boards/b2/board.json"]);
    expect(data.issues.map((i) => i.path)).toEqual(["boards/b3/cards/c3.json"]);
  });

  it("keeps fields it doesn't know, so saving doesn't erase what a newer version wrote", () => {
    const data = parse(
      Object.entries({
        "boards/b1/board.json": JSON.stringify({ ...board, futureBoardField: { a: 1 } }),
        "boards/b1/cards/c1.json": card({ futureCardField: "x" }),
      }).map(([path, content]) => ({ path, content })),
    );
    expect((data.boards[0] as unknown as Record<string, unknown>).futureBoardField).toEqual({ a: 1 });
    expect((data.cards.b1[0] as unknown as Record<string, unknown>).futureCardField).toBe("x");
  });

  it("keeps the most recent of the Drive conflict copies of a card and a board", () => {
    const data = parse(
      files({
        "boards/b1/cards/c1.json": card({ title: "ancienne", updatedAt: "2026-11-01T10:00:00Z" }),
        "boards/b1/cards/c1 (1).json": card({ title: "récente", updatedAt: "2026-11-02T10:00:00Z" }),
        "boards/b1/board (1).json": JSON.stringify({ ...board, name: "Renommé", updatedAt: "2" }),
      }),
    );
    expect(data.cards.b1.map((c) => c.title)).toEqual(["récente"]);
    expect(data.boards.map((b) => b.name)).toEqual(["Renommé"]);
    expect(data.issues).toEqual([]);
  });

  it("reports a half-synced file instead of dropping it silently", () => {
    const data = parse(files({ "boards/b1/cards/c1.json": '{"id":"c1","title":"Car' }));
    expect(data.cards.b1).toEqual([]);
    expect(data.issues).toEqual([{ path: "boards/b1/cards/c1.json", reason: { code: "invalid_json" } }]);
  });

  it("rejects a field of the wrong type, which used to crash the board", () => {
    const data = parse(files({ "boards/b1/cards/c1.json": card({ labels: "urgent" }) }));
    expect(data.cards.b1).toEqual([]);
    expect(data.issues[0].reason).toEqual({ code: "bad_field", field: "labels" });
  });

  it("reports cards without an id, without a board, or in an unknown column", () => {
    const data = parse(
      files({
        "boards/b1/cards/a.json": JSON.stringify({ title: "sans id" }),
        "boards/b2/cards/c2.json": card({ id: "c2", boardId: "b2" }),
        "boards/b1/cards/c3.json": card({ id: "c3", columnId: "disparue" }),
      }),
    );
    expect(data.issues.map((i) => [i.path, i.reason.code])).toEqual([
      ["boards/b1/cards/a.json", "missing_id"],
      ["boards/b1/cards/c3.json", "unknown_column"],
      ["boards/b2/cards/c2.json", "missing_board"],
    ]);
    // The unknown-column card is still shown, the others are not.
    expect(data.cards.b1.map((c) => c.id)).toEqual(["c3"]);
  });

  it("accepts missing optional fields and ignores files Todoom doesn't own", () => {
    const data = parse(
      files({
        "boards/b1/cards/c1.json": JSON.stringify({ id: "c1", columnId: "todo" }),
        "notes.json": "pas du json",
        ".presence/PC.json": "{coupé",
      }),
    );
    expect(data.cards.b1[0]).toMatchObject({ id: "c1", title: "", labels: [], archivedAt: null });
    expect(data.issues).toEqual([]);
  });

  it("only accepts a base64 image as background, so nothing can break out of url()", () => {
    const ok = "data:image/jpeg;base64,/9j/4AAQSkZJRg==";
    expect(parse(files({ "settings.json": JSON.stringify({ background: ok, updatedAt: "1" }) })).settings.background).toBe(ok);
    for (const trap of [
      'data:image/png;base64,AAAA"), url("https://evil.example/x.png',
      "https://evil.example/tracker.png",
      "javascript:alert(1)",
      "data:text/html;base64,PHNjcmlwdD4=",
    ]) {
      const data = parse(files({ "settings.json": JSON.stringify({ background: trap, updatedAt: "1" }) }));
      expect(data.settings.background).toBeNull();
      expect(data.issues[0].reason).toEqual({ code: "bad_field", field: "background" });
    }
  });

  it("refuses an id that isn't one (« ../x »): it would be a path out of the data folder", () => {
    const data = parse(files({ "boards/b1/cards/c1.json": card({ id: "../../outside/x" }) }));
    expect(data.cards.b1).toEqual([]);
    expect(data.issues[0].reason).toEqual({ code: "bad_field", field: "id" });
  });

  it("ignores « __proto__ » or « constructor » used as an id, without breaking the load (TOD-153)", () => {
    const comment = (cardId: string) => JSON.stringify({ id: "m" + cardId.length, cardId, author: { host: "h" }, text: "t", createdAt: "1" });
    const data = parse(
      files({
        "boards/b1/cards/c1.json": card(),
        "boards/b1/comments/constructor/m.json": comment("constructor"),
        "boards/b1/history/__proto__/w.json": JSON.stringify({ cardId: "__proto__", writer: "polluted", events: [] }),
        "boards/__proto__/agents/a.json": JSON.stringify({ host: "h", agent: "a", state: "idle", card: null, since: "1", heartbeat: "1" }),
      }),
    );
    expect(data.cards.b1.map((c) => c.id)).toEqual(["c1"]);
    expect(Object.keys(data.comments)).toEqual([]);
    expect(data.issues.map((i) => i.path)).toContain("boards/b1/comments/constructor/m.json");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("reports a field past its limit, and a file too big to be read", () => {
    const data = parse(
      files({ "boards/b1/cards/c1.json": card({ title: "x".repeat(501) }), "boards/b1/cards/c2.json": card({ id: "c2", description: "ok" }) }),
      [],
      [{ path: "boards/b1/cards/huge.json", size: 6 * 1024 * 1024 }],
    );
    expect(data.cards.b1.map((c) => c.id)).toEqual(["c2"]);
    expect(data.issues).toContainEqual({ path: "boards/b1/cards/c1.json", reason: { code: "too_long", field: "title", max: 500 } });
    expect(data.issues).toContainEqual({ path: "boards/b1/cards/huge.json", reason: { code: "too_big", size: 6 * 1024 * 1024 } });
  });

  it("reports an unreadable settings file and keeps the defaults", () => {
    const data = parse(files({ "settings.json": JSON.stringify({ backgroundDim: "fort" }) }));
    expect(data.settings.background).toBeNull();
    expect(data.issues[0]).toEqual({ path: "settings.json", reason: { code: "bad_field", field: "backgroundDim" } });
  });
});

describe("a read where only heartbeats changed (TOD-106)", () => {
  const agent = (state: string) => JSON.stringify({ host: "PC", agent: "Claude", state, card: null, since: "1", heartbeat: state, pollSeconds: 30 });
  const disk = files({
    "boards/b1/cards/c1.json": card(),
    "boards/b1/cards/bad.json": "{ abîmé",
    "boards/b1/agents/PC-agent.json": agent("idle"),
    "boards/b1/history/c1/PC.json": JSON.stringify({ cardId: "c1", writer: "PC", events: [] }),
    ".presence/PC.json": JSON.stringify({ host: "PC", at: "1" }),
  });
  const none = new Map<string, PendingOp>();

  it("knows the heartbeats", () => {
    expect(isHeartbeat(".presence/PC.json")).toBe(true);
    expect(isHeartbeat("boards/b1/agents/PC-agent.json")).toBe(true);
    expect(isHeartbeat("boards/b1/cards/c1.json")).toBe(false);
    expect(isHeartbeat("settings.json")).toBe(false);
  });

  it("keeps the rest as it was, the same objects, and takes the new heartbeats", () => {
    const prev = afterLoad(parse([]), { files: disk, pending: [], revision: "r1" }, none);
    const beats = [
      { path: "boards/b1/agents/PC-agent.json", content: agent("working") },
      { path: ".presence/PC.json", content: JSON.stringify({ host: "PC", at: "2" }) },
      { path: ".presence/Mac.json", content: JSON.stringify({ host: "Mac", at: "2" }) },
    ];
    const next = afterLoad(prev, { files: beats, pending: [], revision: "r1", unchanged: true }, none);
    expect(next.cards).toBe(prev.cards);
    expect(next.boards).toBe(prev.boards);
    expect(next.history).toBe(prev.history);
    expect(next.comments).toBe(prev.comments);
    expect(next.agents.b1.map((a) => a.state)).toEqual(["working"]);
    expect(next.presence.map((p) => p.host).sort()).toEqual(["Mac", "PC"]);
    // The broken card is still reported; the heartbeats' own issues follow the new files.
    expect(next.issues.map((i) => i.path)).toEqual(["boards/b1/cards/bad.json"]);
    const broken = afterLoad(prev, { files: [{ path: "boards/b1/agents/PC-agent.json", content: "{" }], pending: [], unchanged: true }, none);
    expect(broken.issues.map((i) => i.path)).toEqual(["boards/b1/agents/PC-agent.json", "boards/b1/cards/bad.json"]);
    expect(broken.agents.b1).toBeUndefined();
  });

  it("parses everything again when the data changed, with the changes still to write", () => {
    const prev = afterLoad(parse([]), { files: disk, pending: [], revision: "r1" }, none);
    const queue = new Map<string, PendingOp>([["boards/b1/cards/c2.json", { kind: "write", content: card({ id: "c2", title: "Pas encore écrite" }) }]]);
    const next = afterLoad(prev, { files: disk, pending: [], revision: "r2" }, queue);
    expect(next.cards).not.toBe(prev.cards);
    expect(next.cards.b1.map((c) => c.title).sort()).toEqual(["Carte", "Pas encore écrite"]);
  });
});

describe("changes the disk hasn't accepted yet", () => {
  const disk = [
    { path: "boards/b1/board.json", content: "board" },
    { path: "boards/b1/cards/c1.json", content: "ancienne" },
    { path: "boards/b2/board.json", content: "b2" },
    { path: "boards/b2/cards/c9.json", content: "c9" },
  ];
  const view = (queue: [string, PendingOp][]) =>
    Object.fromEntries(overlay(disk, new Map(queue)).map((f) => [f.path, f.content]));

  it("stay on screen over what the disk still holds, instead of reverting on reload", () => {
    const shown = view([
      ["boards/b1/cards/c1.json", { kind: "write", content: "modifiée" }],
      ["boards/b1/cards/c2.json", { kind: "write", content: "nouvelle" }],
    ]);
    expect(shown["boards/b1/cards/c1.json"]).toBe("modifiée");
    expect(shown["boards/b1/cards/c2.json"]).toBe("nouvelle");
    expect(shown["boards/b2/cards/c9.json"]).toBe("c9");
  });

  it("hide a card going to the archive kept apart, with what follows it (TOD-122)", () => {
    const shown = Object.fromEntries(
      overlay(
        [...disk, { path: "boards/b1/comments/c1/m1.json", content: "m" }, { path: "boards/b1/history/c1/PC.json", content: "h" }],
        new Map<string, PendingOp>([
          ["boards/b1/archive/c1/away", { kind: "move", boardId: "b1", cardId: "c1", back: false }],
          ["boards/b2/archive/c9/back", { kind: "move", boardId: "b2", cardId: "c9", back: true }],
        ]),
      ).map((f) => [f.path, f.content]),
    );
    expect(Object.keys(shown).sort()).toEqual(["boards/b1/board.json", "boards/b2/board.json", "boards/b2/cards/c9.json"]);
  });

  it("hide a card or a whole board whose removal is still pending", () => {
    const shown = view([
      ["boards/b1/cards/c1.json", { kind: "remove" }],
      ["boards/b2", { kind: "remove" }],
    ]);
    expect(Object.keys(shown)).toEqual(["boards/b1/board.json"]);
  });

  it("map a pending path to the card or board it marks as unsaved", () => {
    expect(idOfPath("boards/b1/cards/c1.json")).toBe("c1");
    expect(idOfPath("boards/b1/board.json")).toBe("b1");
    expect(idOfPath("boards/b1")).toBe("b1");
    expect(idOfPath("settings.json")).toBeNull();
    expect(idOfPath(".presence/PC.json")).toBeNull();
  });
});

describe("the trash of boards", () => {
  const trashed = (archivedAt: string | null) => ({ ...board, id: archivedAt ?? "active", archivedAt, createdAt: "1", updatedAt: "1" });

  it("deletes for good only the boards trashed more than 30 days ago", () => {
    const now = Date.parse("2026-12-31T12:00:00Z");
    const boards = [trashed(null), trashed("2026-12-01T13:00:00Z"), trashed("2026-12-01T11:00:00Z"), trashed("2026-10-01T00:00:00Z")];
    expect(expiredBoards(boards, now).map((b) => b.id)).toEqual(["2026-12-01T11:00:00Z", "2026-10-01T00:00:00Z"]);
  });

  it("loads a trashed board with its date, and rejects a malformed one", () => {
    const ok = parse([{ path: "boards/b1/board.json", content: JSON.stringify({ ...board, archivedAt: "2026-11-20T10:00:00Z" }) }]);
    expect(ok.boards[0].archivedAt).toBe("2026-11-20T10:00:00Z");
    const bad = parse([{ path: "boards/b1/board.json", content: JSON.stringify({ ...board, archivedAt: true }) }]);
    expect(bad.issues[0].reason).toEqual({ code: "bad_field", field: "archivedAt" });
  });
});

describe("a move to another board (TOD-156)", () => {
  it("removes the old files only once the new ones are written", () => {
    const remove: PendingOp = { kind: "remove", after: ["boards/b/cards/c.json"] };
    expect(waits(remove, new Map<string, PendingOp>([["boards/b/cards/c.json", { kind: "write", content: "{}" }]]))).toBe(true);
    expect(waits(remove, new Map())).toBe(false);
    expect(waits({ kind: "remove" }, new Map([["boards/b/cards/c.json", remove]]))).toBe(false);
  });
});

describe("a file that isn't UTF-8 text (TOD-219)", () => {
  it("is listed as ignored, and the load is complete", () => {
    const data = afterLoad(parse([]), { files: files({}), pending: [], notUtf8: ["boards/b1/cards/c1.json"], revision: "r", unchanged: false }, new Map());
    expect(data.issues).toEqual([{ path: "boards/b1/cards/c1.json", reason: { code: "not_utf8" } }]);
  });

  it("a file still pending is read again less and less often, up to once a minute", () => {
    expect([1, 2, 3, 4, 5, 6, 50].map(pendingRetryDelay)).toEqual([3_000, 6_000, 12_000, 24_000, 48_000, 60_000, 60_000]);
  });
});

describe("the shared settings (TOD-217)", () => {
  it("are never written while settings.json is left out or not downloaded yet", () => {
    // Valid JSON the check refuses: the app shows the defaults, and must not write them.
    const loaded = parse(files({ "settings.json": JSON.stringify({ updatedAt: "1", boardCategories: "pas une liste" }) }), [], []);
    expect(loaded.issues.map((i) => i.path)).toContain("settings.json");
    expect(settingsWritable(loaded.issues, [])).toBe(false);
    expect(settingsWritable([], ["settings.json"])).toBe(false);
    expect(settingsWritable([{ path: "settings (1).json" }], ["boards/b1/board.json"])).toBe(true);
  });
});

describe("a project sheet the app couldn't read (TOD-226)", () => {
  it("is never written without a base while info.json is left out or downloading", () => {
    expect(fileWritable("boards/b1/info.json", [{ path: "boards/b1/info.json" }], [])).toBe(false);
    expect(fileWritable("boards/b1/info.json", [], ["boards/b1/info.json"])).toBe(false);
    expect(fileWritable("boards/b1/info.json", [{ path: "boards/b2/info.json" }], ["boards/b1/board.json"])).toBe(true);
  });
});

describe("a card moved to another board elsewhere, after a change here (TOD-224)", () => {
  it("is forgotten once a complete read no longer has it, so undoing the change doesn't bring it back", () => {
    const before = { id: "c1", boardId: "a", columnId: "todo", title: "Carte", updatedAt: "1" } as unknown as Card;
    const after = { ...before, title: "Changée", updatedAt: "2" };
    const saved = new Map([["c1", after]]);
    // The agent moved it to board b meanwhile.
    forgetGone(saved, { cards: { a: [], b: [{ ...after, boardId: "b", updatedAt: "3" }] } });
    expect(saved.size).toBe(0);
    const plan = undoPlan({ entries: [{ kind: "card", id: "c1", before, after }] } as unknown as Parameters<typeof undoPlan>[0], () => saved.get("c1"), () => undefined);
    expect(plan.save).toEqual([]);
    expect(plan.stale).toBe(1);
    // Still where it was saved: kept.
    const here = new Map([["c1", after]]);
    forgetGone(here, { cards: { a: [after] } });
    expect(here.size).toBe(1);
  });
});
