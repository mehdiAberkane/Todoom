// The cache of the long-running MCP server and the paged answers (TOD-157).
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "./mcp";
import { page } from "./page";
import { identity, reading, Store } from "./store";

process.env.TODOOM_LOCK_DIR = mkdtempSync(join(tmpdir(), "todoom-locks-"));
process.env.TODOOM_LOCAL_SETTINGS = join(mkdtempSync(join(tmpdir(), "todoom-local-")), "settings.json");

const at = "2026-01-01T00:00:00.000Z";
let dir: string;
let store: Store;

const cardPath = (id: string) => join(dir, "boards", "b1", "cards", `${id}.json`);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todoom-pages-"));
  mkdirSync(join(dir, "boards", "b1", "cards"), { recursive: true });
  writeFileSync(
    join(dir, "boards", "b1", "board.json"),
    JSON.stringify({ id: "b1", name: "Todoom", key: "TOD", columns: [{ id: "todo", name: "À faire" }], labels: [], createdAt: at, updatedAt: at }),
  );
  store = new Store(dir, identity("cli"));
  for (let i = 1; i <= 5; i++) store.create("Todoom", `Carte ${i}`);
});

afterEach(() => {
  reading.onDisk = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const cardReads = (op: () => unknown) => {
  const read: string[] = [];
  reading.onDisk = (path) => void (path.includes("cards") && read.push(path));
  op();
  reading.onDisk = undefined;
  return read;
};

describe("cache of the files read", () => {
  const board = () => store.board("Todoom");

  it("reads no card file again when nothing changed", () => {
    store.cards(board());
    expect(cardReads(() => store.cards(board()))).toEqual([]);
  });

  it("reads again the card another program changed, and only that one", () => {
    const [first] = store.cards(board());
    writeFileSync(cardPath(first.id), readFileSync(cardPath(first.id), "utf8").replace("Carte 1", "Renommée ailleurs"));
    let titles: string[] = [];
    expect(cardReads(() => (titles = store.cards(board()).map((c) => c.title)))).toEqual([cardPath(first.id)]);
    expect(titles).toContain("Renommée ailleurs");
  });

  it("gives each caller its own copy", () => {
    store.cards(board())[0].labels.push("changed by a caller");
    expect(store.cards(board())[0].labels).toEqual([]);
  });

  it("forgets a card removed", () => {
    const [first] = store.cards(board());
    rmSync(cardPath(first.id));
    expect(store.cards(board())).toHaveLength(4);
  });
});

describe("page", () => {
  const key = (s: string) => s;

  it("goes through the list, saying how many are left", () => {
    const list = ["a", "b", "c", "d", "e"];
    const first = page(list, key, 2)!;
    expect(first).toEqual({ items: ["a", "b"], total: 5, remaining: 3, nextCursor: "2:b" });
    const second = page(list, key, 2, first.nextCursor)!;
    expect(second.items).toEqual(["c", "d"]);
    expect(page(list, key, 2, second.nextCursor)).toEqual({ items: ["e"], total: 5, remaining: 0 });
  });

  it("neither repeats nor skips when an item is added or removed before", () => {
    expect(page(["new", "a", "b", "c"], key, 2, "2:b")!.items).toEqual(["c"]);
    expect(page(["b", "c", "d"], key, 2, "2:b")!.items).toEqual(["c", "d"]);
  });

  it("keeps its position when the last item left is gone or moved far away", () => {
    expect(page(["a", "c", "d"], key, 2, "2:b")!.items).toEqual(["d"]);
    expect(page(["a", "c", "d", "e", "f", "b"], key, 2, "2:b")!.items).toEqual(["d", "e"]);
  });

  it("refuses a cursor it did not give", () => {
    expect(page(["a"], key, 2, "nope")).toBeNull();
  });
});

describe("MCP answers in pages", () => {
  let client: Client;
  type Answer = { isError?: boolean; content: { text: string }[] };
  const call = (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args }) as Promise<Answer>;
  const nextCursor = (answer: Answer) => /cursor "([^"]+)"/.exec(answer.content[1].text)![1];
  const titles = (answer: Answer) => (JSON.parse(answer.content[0].text) as { title: string }[]).map((c) => c.title);

  beforeEach(async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(dir).connect(a);
    client = new Client({ name: "test", version: "1" });
    await client.connect(b);
  });
  afterEach(() => client.close());

  it("lists and searches page by page", async () => {
    for (const [name, args] of [["list_cards", { board: "Todoom" }], ["search_cards", { text: "carte" }]] as const) {
      const first = await call(name, { ...args, limit: 3 });
      expect(titles(first)).toEqual(["Carte 1", "Carte 2", "Carte 3"]);
      expect(first.content[1].text).toContain("2 more of 5");
      const rest = await call(name, { ...args, limit: 3, cursor: nextCursor(first) });
      expect(titles(rest)).toEqual(["Carte 4", "Carte 5"]);
      expect(rest.content).toHaveLength(1);
    }
    expect((await call("list_cards", { board: "Todoom", cursor: "x" })).isError).toBe(true);
  });

  it("pages the activity", async () => {
    const first = JSON.parse((await call("activity", { limit: 3 })).content[0].text);
    expect(first).toMatchObject({ total: 5, remaining: 2 });
    const rest = JSON.parse((await call("activity", { limit: 3, cursor: first.nextCursor })).content[0].text);
    expect(rest.items).toHaveLength(2);
    expect(rest.nextCursor).toBeUndefined();
    expect(new Set([...first.items, ...rest.items].map((i) => i.ref)).size).toBe(5);
  });
});
