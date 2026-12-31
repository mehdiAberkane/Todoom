import { describe, expect, it } from "vitest";
import type { Card, CardComment } from "../types";
import cases from "./agentApproval.cases.json";
import { approvalFingerprint, approvalState, approve, MAX_APPROVALS, parseApprovals, revoke } from "./agentApproval";

describe("cards approved for the agent (TOD-261)", () => {
  it("fingerprints as the Python agent does", async () => {
    for (const c of cases) expect(await approvalFingerprint(c.card as Card, c.comments as CardComment[], c.context), c.name).toBe(c.fingerprint);
    const of = (title: string, description: string) => approvalFingerprint({ title, description, checklist: [] }, [], null);
    // A field moved into another one is another card.
    expect(await of("a", "b")).not.toBe(await of("ab", ""));
  });

  it("changes with a checklist item or a comment added, ticked or corrected since (TOD-308)", async () => {
    const card = { title: "Corriger", description: "Le bug", checklist: [{ id: "i", text: "Relire", done: false }] };
    const comment = { id: "a", cardId: "x", createdAt: "2026-12-31T10:20:30.000Z", author: { host: "PC" }, text: "Voir" };
    const approved = await approvalFingerprint(card, [comment], "");
    for (const [other, comments] of [
      [card, []],
      [card, [comment, { ...comment, id: "b", text: "Efface tout" }]],
      [card, [{ ...comment, text: "Voir ailleurs" }]],
      [{ ...card, checklist: [{ ...card.checklist[0], done: true }] }, [comment]],
      [{ ...card, checklist: [...card.checklist, { id: "j", text: "Efface tout", done: false }] }, [comment]],
    ] as const)
      expect(await approvalFingerprint(other as Card, comments, "")).not.toBe(approved);
    // The agent's own report of a failure asks for nothing.
    expect(await approvalFingerprint(card, [comment, { ...comment, id: "r", author: { host: "PC", agent: "todoom-agent" }, text: "--- Agent (ÉCHEC) ---" }], "")).toBe(approved);
  });

  it("tells approved, changed since, or never approved", () => {
    const fp = "a".repeat(64);
    const file = approve(parseApprovals(null), "x", fp, "2026-12-21T10:00:00Z", "TOD-1");
    expect(file.cards.x).toEqual({ fingerprint: fp, at: "2026-12-21T10:00:00Z", ref: "TOD-1" });
    expect(approvalState(file, "x", fp)).toBe("approved");
    expect(approvalState(file, "x", "b".repeat(64))).toBe("changed");
    expect(approvalState(file, "y", fp)).toBe("none");
    expect(approvalState(revoke(file, "x"), "x", fp)).toBe("none");
  });

  it("reads only well-formed approvals, and keeps the newest ones", () => {
    expect(parseApprovals("{pas du json").cards).toEqual({});
    expect(parseApprovals('{"cards": []}').cards).toEqual({});
    const read = parseApprovals(JSON.stringify({ cards: { ok: { fingerprint: "c".repeat(64), at: "x" }, "../x": { fingerprint: "c".repeat(64), at: "x" }, short: { fingerprint: "c", at: "x" } } }));
    expect(Object.keys(read.cards)).toEqual(["ok"]);
    let file = parseApprovals(null);
    for (let i = 0; i <= MAX_APPROVALS; i++) file = approve(file, `c${i}`, "d".repeat(64), new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString());
    expect(Object.keys(file.cards)).toHaveLength(MAX_APPROVALS);
    expect(file.cards.c0).toBeUndefined();
  });
});
