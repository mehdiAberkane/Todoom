import { describe, expect, it } from "vitest";
import { approvalFingerprint, approvalState, approve, MAX_APPROVALS, parseApprovals, revoke } from "./agentApproval";

describe("cards approved for the agent (TOD-261)", () => {
  it("fingerprints as the Python agent does", async () => {
    // test_todoom_agent.py ApprovalTest: the same three fields, the same hash.
    expect(await approvalFingerprint("Corriger", "Le bug", "Règles")).toBe("453e1fc37fe52857d66a1be61efdcde873c8fe78af0868423875f197580ac13d");
    expect(await approvalFingerprint("Corriger", undefined, null)).toBe(await approvalFingerprint("Corriger", "", ""));
    // A field moved into another one is another card.
    expect(await approvalFingerprint("a", "b", "")).not.toBe(await approvalFingerprint("a", "", "b"));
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
