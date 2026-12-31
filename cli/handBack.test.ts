import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer } from "./mcp";
import { identity, Store } from "./store";

process.env.TODOOM_LOCK_DIR = mkdtempSync(join(tmpdir(), "todoom-locks-"));
process.env.TODOOM_LOCAL_SETTINGS = join(mkdtempSync(join(tmpdir(), "todoom-settings-")), "settings.json");
let dir: string;
let store: Store;
const url = "https://github.com/a/b/pull/1";
const all = { done: "Le code (abc123)", tested: "Tests", toCheck: "rien", conversation: "c1" };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todoom-hand-"));
  mkdirSync(join(dir, "boards", "b"), { recursive: true });
  writeFileSync(join(dir, "settings.json"), JSON.stringify({ language: "fr" }));
  const columns = [{ id: "todo", name: "À faire" }, { id: "doing", name: "En cours" }, { id: "mac", name: "A verifier MacOs", role: "review" }, { id: "win", name: "A verifier Windows", role: "review" }, { id: "failed", name: "Echec" }];
  writeFileSync(join(dir, "boards", "b", "board.json"), JSON.stringify({ id: "b", name: "Todoom", key: "TOD", columns, labels: [], repo: "https://github.com/a/b", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }));
  store = new Store(dir, identity("mcp", "Claude"), { dir });
  store.create("Todoom", "Carte");
  store.claim("TOD-1", { column: "En cours", conversation: "c1" });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const detail = () => store.detail(store.card("TOD-1").card, store.board("Todoom"));

describe("handing a card back (TOD-328)", () => {
  it("writes the report, the pull request, the column and the release in one call", async () => {
    store.timer("TOD-1", "start");
    expect(store.card("TOD-1").card.time).toHaveLength(1);
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(dir, {}).connect(a);
    const client = new Client({ name: "test", version: "1" });
    await client.connect(b);
    const answer = (await client.callTool({ name: "hand_back", arguments: { card: "TOD-1", ...all, mergeRequestUrl: url } })) as { content: { text: string }[] };
    expect(JSON.parse(answer.content[0].text)).toMatchObject({ column: "A verifier MacOs", claimedBy: null, mergeRequest: { url, state: "open" } });
    expect(JSON.parse(answer.content[0].text).note).toBeUndefined();
    expect(detail().comments.map((c) => c.text)).toEqual(["**Fait**\nLe code (abc123)\n\n**Testé**\nTests\n\n**À vérifier**\nrien"]);
    expect((store.card("TOD-1").card.time ?? []).filter((e) => !e.end)).toEqual([]);
    await client.close();
  });

  it("goes to « Echec » when it failed, or to the column named", () => {
    expect(store.handBack("TOD-1", { ...all, failed: true })).toMatchObject({ column: "Echec", claimedBy: null });
    expect(store.handBack("TOD-1", { ...all, column: "A verifier Windows" })).toMatchObject({ column: "A verifier Windows", note: expect.stringContaining("mergeRequestUrl") });
  });

  it("writes nothing when a part is missing, the address is wrong, or someone else holds the card", () => {
    expect(() => store.handBack("TOD-1", { ...all, tested: " " })).toThrow(/tested manque/);
    expect(() => store.handBack("TOD-1", { ...all, mergeRequestUrl: "nulle part" })).toThrow(/invalide/);
    expect(() => store.handBack("TOD-1", { ...all, conversation: "c2" })).toThrow(/pas par toi/);
    expect(() => store.handBack("TOD-1", { ...all, column: "Ailleurs" })).toThrow(/introuvable/);
    expect(detail()).toMatchObject({ column: "En cours", comments: [] });
  });

  it("move_card for review says what is missing: no comment since the card was taken, no pull request", () => {
    expect(store.move("TOD-1", "A verifier MacOs").note).toMatch(/no comment since.*and no pull/);
    store.move("TOD-1", "En cours");
    store.comment("TOD-1", "Fait");
    store.update("TOD-1", { mrUrl: url });
    expect(store.move("TOD-1", "A verifier MacOs").note).toBeUndefined();
    expect(store.move("TOD-1", "En cours").note).toBeUndefined();
  });
});
