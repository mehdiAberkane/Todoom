import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "./mcp";
import { identity, reading, Store, watchFolder } from "./store";

process.env.TODOOM_LOCK_DIR = mkdtempSync(join(tmpdir(), "todoom-locks-"));

let dir: string;
let store: Store;
const under = (...parts: string[]) => join(dir, "boards", "b", ...parts);
const outside = () => mkdtempSync(join(tmpdir(), "todoom-outside-"));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todoom-warm-"));
  mkdirSync(under(), { recursive: true });
  const at = "2026-01-01T00:00:00.000Z";
  writeFileSync(under("board.json"), JSON.stringify({ id: "b", name: "Todoom", key: "TOD", columns: [{ id: "todo", name: "À faire" }], labels: [], createdAt: at, updatedAt: at }));
  store = new Store(dir, identity("cli"), { dir });
});

afterEach(() => {
  reading.onDisk = undefined;
  rmSync(dir, { recursive: true, force: true });
});

describe("reading many files at once (TOD-249)", () => {
  it("gives the same answers, without opening a file again", async () => {
    const card = store.create("Todoom", "Une carte");
    store.comment(card.id, "Le verrou");
    const plain = [store.search("verrou"), store.activity().items, store.allMetrics(), store.checkFolder().findings];
    const read: string[] = [];
    await store.warm({ comments: true });
    reading.onDisk = (path) => read.push(path);
    expect(store.search("verrou")).toEqual(plain[0]);
    await store.warmActivity();
    expect(store.activity().items).toEqual(plain[1]);
    await store.warm({ history: true });
    expect(store.allMetrics()).toEqual(plain[2]);
    expect(read).toEqual([]);
    await store.warmFolder();
    expect(store.checkFolder().findings).toEqual(plain[3]);
  });

  it("is only for the operation that comes next: later, the disk is read", async () => {
    const card = store.create("Todoom", "Avant");
    await store.warm({ comments: true });
    await new Promise((done) => setTimeout(done, 5));
    const path = under("cards", `${card.id}.json`);
    writeFileSync(path, JSON.stringify({ ...JSON.parse(readFileSync(path, "utf8")), title: "Après, plus long" }));
    expect(store.search("après")).toHaveLength(1);
  });

  it("follows no link, for a folder or a file, warmed or not", async () => {
    const card = store.create("Todoom", "Dedans");
    store.comment(card.id, "ordinaire");
    const elsewhere = outside();
    const at = "2026-01-01T00:00:00.000Z";
    writeFileSync(join(elsewhere, "c1.json"), JSON.stringify({ id: "c1", cardId: card.id, createdAt: at, author: { host: "x" }, text: "secret" }));
    const found = async () => {
      const cold = store.search("secret").length;
      await store.warm({ comments: true, history: true });
      return [cold, store.search("secret").length];
    };
    // The card's folder of comments, then the board's.
    renameSync(under("comments", card.id), under("put-away"));
    symlinkSync(elsewhere, under("comments", card.id), "junction");
    expect(await found()).toEqual([0, 0]);
    rmSync(under("comments"), { recursive: true });
    const whole = outside();
    mkdirSync(join(whole, card.id));
    writeFileSync(join(whole, card.id, "c1.json"), readFileSync(join(elsewhere, "c1.json")));
    symlinkSync(whole, under("comments"), "junction");
    expect(await found()).toEqual([0, 0]);
    // The folder of cards.
    renameSync(under("cards"), under("cards-away"));
    symlinkSync(under("cards-away"), under("cards"), "junction");
    await store.warm();
    expect(store.search("dedans")).toEqual([]);
  });

  it("leaves the old history aside, but not that of a card someone holds", async () => {
    const [free, held] = [store.create("Todoom", "Libre"), store.create("Todoom", "Tenue")];
    store.claim(held.id);
    const long = new Date(Date.now() - 40 * 24 * 3600 * 1000);
    for (const id of [free.id, held.id]) {
      const file = under("history", id, `${identity("cli").author.host}-cli.json`);
      utimesSync(file, long, long);
    }
    const read: string[] = [];
    reading.onDisk = (path) => read.push(path);
    // Another store on the same files: only what it opens counts, the cache is shared.
    await store.warmActivity("today");
    const seen = store.activity().items.map((i) => i.title);
    // What a file last written 40 days ago tells is not today's; the held card's is read whole.
    expect(seen).not.toContain("Libre");
    expect(seen).toContain("Tenue");
  });

  it("searches the comments of a card filed away", () => {
    const card = store.create("Todoom", "Rangée");
    store.comment(card.id, "Le verrou");
    store.archive(card.id);
    const cold = under("archive", card.id);
    mkdirSync(cold, { recursive: true });
    renameSync(under("cards", `${card.id}.json`), join(cold, "card.json"));
    renameSync(under("comments", card.id), join(cold, "comments"));
    expect(store.search("verrou", { archived: true })).toMatchObject([{ title: "Rangée", foundIn: "comment" }]);
  });
});

describe("the next pages of a search (TOD-249)", () => {
  it("come from the same search, even if the folder moved", async () => {
    store.createMany("Todoom", ["Un", "Deux", "Trois"].map((title) => ({ title: `Carte ${title}` })));
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(dir).connect(a);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(b);
    const ask = async (args: object) => {
      const { content } = (await client.callTool({ name: "search_cards", arguments: { text: "carte", limit: 1, ...args } })) as { content: { text: string }[] };
      return { titles: (JSON.parse(content[0]!.text) as { title: string }[]).map((c) => c.title), cursor: /cursor "([^"]+)"/.exec(content[1]?.text ?? "")?.[1] };
    };
    const first = await ask({});
    store.create("Todoom", "Carte nouvelle", { top: true } as never);
    const second = await ask({ cursor: first.cursor });
    const third = await ask({ cursor: second.cursor });
    expect([first.titles, second.titles, third.titles]).toEqual([["Carte Un"], ["Carte Deux"], ["Carte Trois"]]);
    expect(third.cursor).toBeUndefined();
    // A search asked anew sees the new card.
    expect((await ask({ limit: 10 })).titles).toHaveLength(4);
    await client.close();
  });
});

describe("waiting for a change (TOD-249)", () => {
  it("answers as soon as the system tells of it, long before the next sweep", async () => {
    store.create("Todoom", "Déjà là");
    const started = Date.now();
    const waiting = store.waitForChange("Todoom", { timeoutSeconds: 20 });
    setTimeout(() => store.create("Todoom", "Nouvelle"), 100);
    const { changes, timedOut } = await waiting;
    expect(timedOut).toBe(false);
    expect(changes).toMatchObject([{ change: "created", title: "Nouvelle" }]);
    // 5 s is the pace where the system tells nothing.
    expect(Date.now() - started).toBeLessThan(4500);
  });

  it("still waits its time where a folder can't be followed", async () => {
    const folder = watchFolder(join(dir, "nowhere"));
    const started = Date.now();
    await folder.moved(30);
    expect(Date.now() - started).toBeGreaterThanOrEqual(25);
    folder.close();
  });
});
