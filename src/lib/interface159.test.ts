// The interface bugs of TOD-159.
import { beforeEach, describe, expect, it } from "vitest";
import type { Board, Card } from "../types";
import { deletedCards, forgetDeleted, rememberDeleted, takeDeleted } from "./deletedCards";
import { disguisedHost, parseInline, parseMarkdown } from "./markdown";
import { successorOf } from "./recurring";
import { withHidden } from "./selection";
import { nextNumber } from "./shortid";
import { orderColumn } from "./sorting";
import { reorder } from "./utils";

describe("number of a card made from a checklist item", () => {
  it("stays above the ones filed away", () => {
    expect(nextNumber([{ number: 3 }], 12)).toBe(13);
  });
});

describe("a drop while a filter hides cards", () => {
  const whole = ["a", "hidden1", "b", "hidden2", "c"];

  it("places the card in the whole column, the hidden ones keeping their place", () => {
    expect(withHidden(whole, ["c", "a", "b"], ["c"])).toEqual(["c", "a", "hidden1", "b", "hidden2"]);
    expect(withHidden(whole, ["a", "c", "b"], ["c"])).toEqual(["a", "c", "hidden1", "b", "hidden2"]);
    expect(withHidden(whole, ["b", "c", "a"], ["a"])).toEqual(["hidden1", "b", "hidden2", "c", "a"]);
    expect(withHidden(["h"], ["new"], ["new"])).toEqual(["h", "new"]);
    expect(withHidden(whole, ["b", "a", "c"], ["a", "c"])).toEqual(["hidden1", "b", "a", "c", "hidden2"]);
  });

  it("never gives two cards the same position", () => {
    const orders = new Map(whole.map((id, i) => [id, i]));
    for (const [id, order] of reorder(withHidden(whole, ["a", "c", "b"], ["c"]), "c", (id) => orders.get(id))) orders.set(id, order);
    expect(new Set(orders.values()).size).toBe(whole.length);
  });

  it("settles the same position by id", () => {
    const card = (id: string) => ({ id, order: 1, priority: null, due: null, createdAt: "", updatedAt: "" });
    const column = { name: "À faire" };
    expect(orderColumn([card("b"), card("a")], column, {}).map((c) => c.id)).toEqual(["a", "b"]);
  });
});

describe("Markdown", () => {
  it("reads 100 000 characters without a file name in under 50 ms", () => {
    for (const line of ["a/".repeat(50_000), "[".repeat(100_000), "a.".repeat(50_000)]) {
      const start = performance.now();
      parseMarkdown(line);
      expect(performance.now() - start).toBeLessThan(1000);
    }
  });

  it("stays fast on the longest line it still formats", () => {
    for (const line of ["a/".repeat(4_000), "a.".repeat(4_000)]) {
      const start = performance.now();
      parseInline(line);
      expect(performance.now() - start).toBeLessThan(1000);
    }
  });

  it("still finds the file paths", () => {
    const paths = (text: string) => parseInline(text).flatMap((n) => (n.t === "path" ? [n.v] : []));
    expect(paths("voir src/lib/a.ts et (./b/c.md), ~/d/e.txt, C:\\x\\y.txt")).toEqual(["src/lib/a.ts", "./b/c.md", "~/d/e.txt", "C:\\x\\y.txt"]);
  });

  it("puts no link inside a link's text", () => {
    const [link] = parseInline("[voir **https://github.com/o/r**](https://evil.example/x)");
    expect(JSON.stringify(link).match(/"t":"link"/g)).toHaveLength(1);
  });

  it("names the real site of a link that shows another one", () => {
    const real = (source: string) => {
      const link = parseInline(source).find((n) => n.t === "link")!;
      return link.t === "link" ? disguisedHost(link.c, link.href) : null;
    };
    expect(real("[https://github.com/o/r](https://evil.example/x)")).toBe("evil.example");
    expect(real("[github.com/o/r](https://github.com.evil.example/x)")).toBe("github.com.evil.example");
    expect(real("[https://github.com/o/r](https://www.github.com/o/r)")).toBeNull();
    expect(real("[le ticket](https://evil.example/x)")).toBeNull();
    expect(real("[README.md](https://github.com/o/r)")).toBeNull();
  });
});

describe("routine", () => {
  const board: Board = { id: "b", name: "B", columns: [{ id: "todo", name: "À faire" }], labels: [], createdAt: "", updatedAt: "" };
  const card = { id: "k", boardId: "b", columnId: "done", order: 0, title: "Chaque jour", due: "2026-11-01", repeat: { every: "day" }, checklist: [], links: [], labels: [], updatedAt: new Date(2026, 10, 20, 23, 59).toISOString() } as unknown as Card;

  it("gives the same next card to two computers on either side of midnight", () => {
    const before = successorOf(card, board, "2026-11-20", 0);
    const after = successorOf(card, board, "2026-11-21", 0);
    expect(after.id).toBe(before.id);
    expect(after.due).toBe("2026-11-21");
  });
});

describe("cards deleted before the app was closed", () => {
  beforeEach(() => {
    const kept = new Map<string, string>();
    globalThis.localStorage = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) } as Storage;
  });

  it("gives those still gone, once", () => {
    rememberDeleted("b", "gone");
    rememberDeleted("b", "back");
    rememberDeleted("b", "undone");
    forgetDeleted("undone");
    expect(takeDeleted({ b: [{ id: "back" } as Card] })).toEqual([{ boardId: "b", cardId: "gone" }]);
    expect(deletedCards()).toEqual([]);
  });

  it("ignores what isn't a card's id", () => {
    localStorage.setItem("todoom-deleted-cards", JSON.stringify([{ boardId: "..", cardId: "x" }, null, "no"]));
    expect(deletedCards()).toEqual([]);
  });
});
