import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
let client: Client;
type Answer = { isError?: boolean; content: { text: string }[] };
const call = async (name: string, args: object) => (await client.callTool({ name, arguments: args as Record<string, unknown> })) as Answer;
const titles = () => store.cards(store.board("Todoom")).map((c) => c.title);

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "todoom-newcard-"));
  mkdirSync(join(dir, "boards", "b"), { recursive: true });
  const at = "2026-01-01T00:00:00.000Z";
  const labels = [{ id: "bug", name: "Bug", color: "#ff9f1c" }, { id: "sec", name: "Sécurité", color: "#ff4d2e" }];
  writeFileSync(join(dir, "boards", "b", "board.json"), JSON.stringify({ id: "b", name: "Todoom", key: "TOD", columns: [{ id: "todo", name: "À faire" }], labels, createdAt: at, updatedAt: at }));
  store = new Store(dir, identity("cli"), { dir });
  client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([createServer(dir).connect(a), client.connect(b)]);
});

afterEach(async () => {
  await client.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("a card created by an agent (TOD-283)", () => {
  it("needs a priority: the refusal gives the levels, and nothing is written", async () => {
    const refused = await call("create_card", { board: "Todoom", title: "Sans", labels: ["Neuve"], createLabels: true });
    expect(refused.isError).toBe(true);
    expect(refused.content[0].text).toMatch(/Priorité manquante.*P1, P2, P3/);
    expect(titles()).toEqual([]);
    expect(store.board("Todoom").labels.map((l) => l.name)).toEqual(["Bug", "Sécurité"]);

    const batch = await call("create_cards", { board: "Todoom", cards: [{ title: "Avec", priority: "P1" }, { title: "Sans" }] });
    expect(batch.isError).toBe(true);
    expect(batch.content[0].text).toMatch(/Carte 2 : Priorité manquante.*Rien n'a été écrit/);
    expect(titles()).toEqual([]);
  });

  it("takes the priority of its template, and none on a board without levels", async () => {
    store.saveCardTemplate("Urgence", { priority: "P1" });
    const made = await call("create_card", { board: "Todoom", title: "Du modèle", template: "Urgence" });
    expect(JSON.parse(made.content[0].text).priority).toBe("P1");

    const file = join(dir, "boards", "b", "board.json");
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), priorities: [] }));
    expect((await call("create_card", { board: "Todoom", title: "Sans niveau" })).isError).toBeFalsy();
  });

  it("without a label, comes back with those of the board; with one, as before", async () => {
    const bare = JSON.parse((await call("create_card", { board: "Todoom", title: "Nue", priority: "P2" })).content[0].text);
    expect(bare.suggestion).toMatchObject({ cards: ["TOD-1"], labels: ["Bug", "Sécurité"] });
    expect(bare.suggestion.how).toContain("addLabels");
    const labelled = JSON.parse((await call("create_card", { board: "Todoom", title: "Rangée", priority: "P2", labels: ["Bug"] })).content[0].text);
    expect(labelled).not.toHaveProperty("suggestion");

    // A batch: one suggestion for the cards that lack one, beside the list.
    const batch = await call("create_cards", { board: "Todoom", cards: [{ title: "A", priority: "P1" }, { title: "B", priority: "P1", labels: ["Bug"] }, { title: "C", priority: "P3" }] });
    expect(JSON.parse(batch.content[0].text)).toHaveLength(3);
    expect(JSON.parse(batch.content[1].text).suggestion.cards).toEqual(["TOD-3", "TOD-5"]);
    const all = await call("create_cards", { board: "Todoom", cards: [{ title: "D", priority: "P1", labels: ["Bug"] }] });
    expect(all.content).toHaveLength(1);
  });

  it("is announced to the agent before it creates one", async () => {
    const { tools } = await client.listTools();
    for (const name of ["create_card", "create_cards"]) expect(tools.find((t) => t.name === name)!.description).toMatch(/priority is required.*list_labels/);
    expect(client.getInstructions()).toMatch(/needs a priority/);
  });

  it("stays free for the user, who types the command", () => {
    expect(store.create("Todoom", "À la main").priority).toBeNull();
    expect(store.createMany("Todoom", [{ title: "Aussi" }])[0].priority).toBeNull();
  });
});
