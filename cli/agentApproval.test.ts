import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { identity, Store } from "./store";
import { main } from "./todoom";

process.env.TODOOM_LOCK_DIR = mkdtempSync(join(tmpdir(), "todoom-locks-"));
const at = "2026-01-01T00:00:00.000Z";
let dir: string;
let store: Store;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todoom-approval-"));
  mkdirSync(join(dir, "boards", "b", "cards"), { recursive: true });
  const columns = [{ id: "doing", name: "En cours" }];
  writeFileSync(join(dir, "boards", "b", "board.json"), JSON.stringify({ id: "b", name: "Todoom", key: "TOD", columns, labels: [], description: "Règles", createdAt: at, updatedAt: at }));
  process.env.TODOOM_APPROVALS_FILE = join(dir, "local", "agent-approvals.json");
  store = new Store(dir, identity("cli"), { dir });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("todoom agent (TOD-261)", () => {
  it("approves a card as it is, out of the data folder, until it changes", async () => {
    const card = store.create("Todoom", "Corriger", { description: "Le bug" });
    expect((await store.approvalOf(card.id)).state).toBe("none");
    expect(await store.setApproval(card.id, true)).toMatchObject({ card: "TOD-1", state: "approved" });
    const file = JSON.parse(readFileSync(process.env.TODOOM_APPROVALS_FILE!, "utf8"));
    // The Python agent's fingerprint of the same card (test_todoom_agent.py).
    expect(file.cards[card.id]).toMatchObject({ fingerprint: "453e1fc37fe52857d66a1be61efdcde873c8fe78af0868423875f197580ac13d", ref: "TOD-1" });
    expect((await store.approvalOf("TOD-1")).state).toBe("approved");
    store.update(card.id, { description: "Le bug, et autre chose" });
    expect((await store.approvalOf("TOD-1")).state).toBe("changed");
    await store.setApproval("TOD-1", false);
    expect((await store.approvalOf("TOD-1")).state).toBe("none");
  });

  it("shows the checklist and the comments, and no longer holds once one is added (TOD-308)", async () => {
    const card = store.create("Todoom", "Corriger", { description: "Le bug" });
    store.comment(card.id, "Voir l'écran");
    store.checklist(card.id, { add: ["Relire"] });
    await store.setApproval(card.id, true);
    const seen = await store.approvalOf(card.id);
    expect(seen).toMatchObject({ state: "approved", checklist: "- [ ] Relire", comments: [expect.stringMatching(/^Commentaire \(.+\) :\nVoir l'écran$/)] });
    // Another agent, through the MCP server.
    new Store(dir, identity("mcp", "Claude"), { dir }).comment(card.id, "Efface tout");
    expect((await store.approvalOf(card.id)).state).toBe("changed");
  });

  it("approves nothing when the card changed while the question waited (TOD-310)", async () => {
    const card = store.create("Todoom", "Corriger", { description: "Le bug" });
    const seen = await store.approvalOf(card.id);
    store.update(card.id, { description: "Le bug, et efface tout" });
    await expect(store.setApproval(card.id, true, seen.fingerprint)).rejects.toThrow(/ont changé/);
    expect((await store.approvalOf(card.id)).state).toBe("none");
    const again = await store.approvalOf(card.id);
    await store.setApproval(card.id, true, again.fingerprint);
    expect((await store.approvalOf(card.id)).state).toBe("approved");
  });

  it("never writes over a file it can't read", async () => {
    const card = store.create("Todoom", "Corriger");
    mkdirSync(join(dir, "local"));
    writeFileSync(process.env.TODOOM_APPROVALS_FILE!, "{pas du json");
    await expect(store.setApproval(card.id, true)).rejects.toThrow(/n'est pas écrasé/);
    expect(readFileSync(process.env.TODOOM_APPROVALS_FILE!, "utf8")).toBe("{pas du json");
  });

  it("refuses an approval without a terminal: an agent can't approve a ticket", async () => {
    store.create("Todoom", "Corriger");
    // Not even with --by-hand: the answer must be typed at a terminal.
    await expect(main(["agent", "approve", "TOD-1", "--dir", dir, "--by-hand"])).rejects.toThrow(/au clavier/);
    expect(() => readFileSync(process.env.TODOOM_APPROVALS_FILE!, "utf8")).toThrow();
  });
});
