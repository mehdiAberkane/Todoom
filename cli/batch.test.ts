import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "./mcp";
import { identity, Store } from "./store";

process.env.TODOOM_LOCK_DIR = mkdtempSync(join(tmpdir(), "todoom-locks-"));

let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todoom-batch-"));
  mkdirSync(join(dir, "boards", "b"), { recursive: true });
  const columns = [{ id: "todo", name: "À faire" }, { id: "doing", name: "En cours" }];
  writeFileSync(join(dir, "boards", "b", "board.json"), JSON.stringify({ id: "b", name: "Todoom", key: "TOD", columns, labels: [], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }));
  store = new Store(dir, identity("cli"), { dir });
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("batches (TOD-164)", () => {
  it("creates several cards at once, numbered and ordered as one by one, with their new labels", () => {
    const made = store.createMany("Todoom", [{ title: "Un", labels: ["Audit"] }, { title: "Deux", labels: ["Audit"], column: "En cours" }, { title: "Trois" }], { createLabels: true });
    expect(made.map((c) => [c.ref, c.column, c.labels])).toEqual([["TOD-1", "À faire", ["Audit"]], ["TOD-2", "En cours", ["Audit"]], ["TOD-3", "À faire", []]]);
    expect(store.board("Todoom").labels.map((l) => l.name)).toEqual(["Audit"]);
    expect(store.cards(store.board("Todoom")).filter((c) => c.columnId === "todo").map((c) => c.title)).toEqual(["Un", "Trois"]);
  });

  it("writes nothing when one card or link is refused", () => {
    expect(() => store.createMany("Todoom", [{ title: "Un" }, { title: "Deux", column: "Nulle part" }])).toThrow(/Carte 2 : .*Rien n'a été écrit/);
    expect(() => store.createMany("Todoom", Array.from({ length: 51 }, () => ({ title: "x" })))).toThrow(/50 au plus/);
    expect(store.cards(store.board("Todoom"))).toEqual([]);
    store.createMany("Todoom", [{ title: "Un" }, { title: "Deux" }, { title: "Trois" }]);
    // The third link closes a cycle with the two before it, none of them written yet.
    const loop = [["TOD-2", "TOD-1"], ["TOD-3", "TOD-2"], ["TOD-1", "TOD-3"]].map(([card, other]) => ({ card, type: "dependsOn", other }));
    expect(() => store.linkMany(loop)).toThrow(/Lien 3 : Lien refusé/);
    expect(store.cards(store.board("Todoom")).flatMap((c) => c.links)).toEqual([]);
    expect(store.linkMany(loop.slice(0, 2))).toEqual([{ card: "TOD-2", type: "dependsOn", other: "TOD-1" }, { card: "TOD-3", type: "dependsOn", other: "TOD-2" }]);
    expect(store.card("TOD-2").card.links.map((l) => l.type).sort()).toEqual(["blocks", "dependsOn"]);
  });
});

describe("a batch with a parent and checklists (TOD-326)", () => {
  it("creates the cards linked to their parent, each with its checklist, in one call", () => {
    store.createMany("Todoom", [{ title: "Audit" }, { title: "Autre" }]);
    const made = store.createMany("Todoom", [{ title: "Un", checklist: ["Lire", " Écrire ", ""] }, { title: "Deux", parent: "TOD-2" }, { title: "Trois", checklist: [] }], { parent: "TOD-1" });
    expect(made.map((c) => c.ref)).toEqual(["TOD-3", "TOD-4", "TOD-5"]);
    const { card: one, board } = store.card("TOD-3");
    expect(one.checklist.map((i) => [i.text, i.done])).toEqual([["Lire", false], ["Écrire", false]]);
    expect(store.detail(one, board).links).toMatchObject([{ type: "partOf", ref: "TOD-1" }]);
    expect(store.detail(store.card("TOD-1").card, board)).toMatchObject({ parts: { done: 0, total: 2 }, links: [{ ref: "TOD-3" }, { ref: "TOD-5" }] });
    expect(store.detail(store.card("TOD-2").card, board).links).toMatchObject([{ type: "hasPart", ref: "TOD-4" }]);
    // The parent was written once, not once per part.
    expect(store.detail(store.card("TOD-1").card, board).history).toHaveLength(1);
  });

  it("creates nothing under a parent that is missing or archived, or with a checklist that isn't one", () => {
    store.create("Todoom", "Audit");
    expect(() => store.createMany("Todoom", [{ title: "Un" }, { title: "Deux", parent: "TOD-99" }], { parent: "TOD-1" })).toThrow(/Carte 2 : .*Rien n'a été écrit/);
    expect(() => store.createMany("Todoom", [{ title: "Un", checklist: "Lire" as unknown as string[] }])).toThrow(/liste de textes/);
    store.archive("TOD-1");
    expect(() => store.createMany("Todoom", [{ title: "Un" }], { parent: "TOD-1" })).toThrow(/archivée/);
    expect(store.cards(store.board("Todoom"))).toHaveLength(1);
    expect(store.board("Todoom").columns).toHaveLength(2);
  });

  it("takes them through the MCP server", async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(dir, {}).connect(a);
    const client = new Client({ name: "test", version: "1" });
    await client.connect(b);
    const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await client.callTool({ name, arguments: args })) as { content: { text: string }[] }).content[0].text);
    await call("create_card", { board: "Todoom", title: "Audit", priority: "P1", checklist: ["Relire"] });
    await call("create_cards", { board: "Todoom", parent: "TOD-1", cards: ["Un", "Deux", "Trois"].map((title) => ({ title, priority: "P2", checklist: ["Fait"] })) });
    const parent = await call("get_card", { card: "TOD-1" });
    expect(parent).toMatchObject({ parts: { done: 0, total: 3 }, checklist: [{ text: "Relire", done: false }] });
    expect((await call("get_card", { card: "TOD-4" })).checklist).toMatchObject([{ text: "Fait" }]);
    await client.close();
  });
});

describe("search (TOD-164)", () => {
  it("looks in checklists and comments too, and filters", () => {
    const [a, b] = store.createMany("Todoom", [{ title: "Un", labels: ["Audit"] }, { title: "Deux", column: "En cours" }], { createLabels: true });
    store.checklist(a.id, { add: ["Vérifier le verrou"] });
    store.comment(b.id, "Le verrou est tenu");
    expect(store.search("verrou").map((c) => [c.title, "foundIn" in c && c.foundIn])).toEqual([["Un", "checklist"], ["Deux", "comment"]]);
    expect(store.search("verrou", { column: "en cours" }).map((c) => c.title)).toEqual(["Deux"]);
    expect(store.search("", { label: "aud" }).map((c) => c.title)).toEqual(["Un"]);
    store.claim(b.id, { conversation: "essai" });
    expect(store.search("", { claimedBy: "essai" }).map((c) => c.title)).toEqual(["Deux"]);
    expect(store.search("", { since: "2000-01-01" })).toHaveLength(2);
    expect(store.search("", { since: "2999-01-01" })).toEqual([]);
    expect(() => store.search("", { since: "hier" })).toThrow(/Date invalide/);
  });
});

describe("an idea already there (TOD-327)", () => {
  const columns = ["À faire", "Terminé", "Abandonné"].map((name, i) => ({ id: `c${i}`, name }));
  const board = (id: string, name: string, key: string) => {
    mkdirSync(join(dir, "boards", id), { recursive: true });
    writeFileSync(join(dir, "boards", id, "board.json"), JSON.stringify({ id, name, key, columns, labels: [], createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }));
  };
  beforeEach(() => {
    board("b", "Todoom", "TOD");
    board("o", "Autre", "AUT");
    store.createMany("Todoom", [{ title: "Compresser les instantanés" }, { title: "Compresser les images", column: "Terminé" }, { title: "Compresser le journal", column: "Abandonné" }, { title: "Rien à voir" }]);
    store.create("Autre", "Compresser ailleurs");
    store.archive("TOD-1");
  });

  it("searches one board, its archives included, and says where each card stands", () => {
    const found = (opts: object) => store.search("compresser", opts).map((c) => [c.ref, c.state]);
    expect(found({ board: "todoom", withArchived: true }).sort()).toEqual([["TOD-1", "archived"], ["TOD-2", "done"], ["TOD-3", "abandoned"]]);
    expect(found({ board: "Todoom" })).toHaveLength(2);
    expect(found({ board: "Todoom", archived: true })).toEqual([["TOD-1", "archived"]]);
    expect(found({})).toHaveLength(3);
    expect(() => found({ board: "Nulle part" })).toThrow(/introuvable/);
  });

  it("names the cards with a near title in the answer to a creation, which goes ahead", async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(dir, {}).connect(a);
    const client = new Client({ name: "test", version: "1" });
    await client.connect(b);
    const call = async (name: string, args: Record<string, unknown>) => ((await client.callTool({ name, arguments: args })) as { content: { text: string }[] }).content.map((c) => JSON.parse(c.text));
    const [one] = await call("create_card", { board: "Todoom", title: "[Idée] Compresser chaque instantané", priority: "P2" });
    expect(one).toMatchObject({ ref: "TOD-5", similar: { cards: [{ card: "TOD-5", near: [{ ref: "TOD-1", state: "archived" }] }] } });
    const [made, ...beside] = await call("create_cards", { board: "Todoom", cards: [{ title: "Journal : le compresser", priority: "P2" }, { title: "Tout autre chose", priority: "P2" }] });
    expect(made).toHaveLength(2);
    expect(beside.find((n) => n.similar).similar.cards).toMatchObject([{ card: "TOD-6", near: [{ ref: "TOD-3", column: "Abandonné", state: "abandoned" }] }]);
    expect(await call("create_card", { board: "Todoom", title: "Imprimer", priority: "P2" })).not.toMatchObject([{ similar: {} }]);
    await client.close();
  });
});

describe("waiting for a change (TOD-164)", () => {
  const wait = (opts: { since?: string; signal?: AbortSignal } = {}) => store.waitForChange("Todoom", { timeoutSeconds: 1, everyMs: 20, ...opts });

  it("gives a card made, changed or commented, and times out when nothing moves", async () => {
    expect(await wait()).toMatchObject({ timedOut: true, changes: [] });
    const made = wait();
    setTimeout(() => store.create("Todoom", "Nouvelle"), 50);
    expect((await made).changes.map((c) => [c.change, c.title])).toEqual([["created", "Nouvelle"]]);
    const commented = wait();
    setTimeout(() => store.comment("TOD-1", "Vu"), 50);
    const answer = await commented;
    expect(answer.changes.map((c) => c.change)).toEqual(["commented"]);
    await new Promise((r) => setTimeout(r, 5));
    store.update("TOD-1", { title: "Renommée" });
    // Changed between two calls: given at once.
    expect((await wait({ since: answer.at })).changes.map((c) => [c.change, c.title])).toEqual([["updated", "Renommée"]]);
  });

  it("stops when cancelled, and asks for a delay within bounds", async () => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 30);
    const started = Date.now();
    expect((await store.waitForChange("Todoom", { timeoutSeconds: 30, signal: stop.signal })).timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(3000);
    await expect(store.waitForChange("Todoom", { timeoutSeconds: 0 })).rejects.toThrow(/Délai/);
  });
});

describe("the same by the MCP server (TOD-164)", () => {
  it("creates, links one pair or a list, searches and waits", async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(dir).connect(a);
    const client = new Client({ name: "test", version: "1" });
    await client.connect(b);
    const call = async (name: string, args: Record<string, unknown>) => {
      const answer = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
      return { isError: !!answer.isError, text: answer.content[0].text };
    };
    expect(JSON.parse((await call("create_cards", { board: "Todoom", cards: [{ title: "Un", priority: "P1" }, { title: "Deux", priority: "P3" }] })).text).map((c: { ref: string }) => c.ref)).toEqual(["TOD-1", "TOD-2"]);
    expect((await call("link_cards", { links: [{ card: "TOD-2", type: "dependsOn", other: "TOD-1" }] })).isError).toBe(false);
    expect((await call("link_cards", { card: "TOD-2", type: "relatesTo", other: "TOD-1" })).isError).toBe(false);
    expect((await call("link_cards", { card: "TOD-2" })).isError).toBe(true);
    expect(JSON.parse((await call("search_cards", { column: "À faire" })).text)).toHaveLength(2);
    expect(JSON.parse((await call("wait_for_change", { board: "Todoom", timeoutSeconds: 1, since: "2000-01-01" })).text).changes).toHaveLength(2);
    expect((await call("wait_for_change", { board: "Todoom" })).isError).toBe(true);
    await client.close();
  });
});
