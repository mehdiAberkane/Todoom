import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ sent: [] as string[][], invoked: [] as string[] }));
vi.mock("./backend", () => ({ isTauri: true }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: async (cmd: string) => void calls.invoked.push(cmd) }));
vi.mock("@tauri-apps/api/event", () => ({
  emitTo: async (_to: string, _event: string, notices: { id: string }[]) => void calls.sent.push(notices.map((n) => n.id)),
  listen: async () => () => {},
}));

const { cardNotices, noticesAt, shownFrom, SHOW_MS } = await import("./popup");
const { ensurePermission, notifyPermission, show } = await import("./notifier");

describe("the app's notifications, all in its popup (TOD-212)", () => {
  beforeEach(() => Object.assign(calls, { sent: [], invoked: [] }));
  const notice = { tone: "info" as const, title: "Todoom", body: "x" };

  it("open the window, then send what it hasn't acknowledged yet", async () => {
    expect([await ensurePermission(), await notifyPermission()]).toEqual([true, "granted"]);
    await show([notice]);
    await show([notice]);
    expect(calls.invoked).toEqual(["open_pr_popup", "open_pr_popup"]);
    // The first one is sent again with the second: the popup may still be loading.
    expect(calls.sent.map((s) => s.length)).toEqual([1, 2]);
    expect(calls.sent[1]![0]).toBe(calls.sent[0]![0]);
    await show([]);
    expect(calls.invoked).toHaveLength(2);
  });

  it("have an id each, even with the same text", () => {
    const [a, b] = cardNotices([notice, notice]);
    expect(a!.id).not.toBe(b!.id);
  });
});

describe("when notices go (TOD-296)", () => {
  const card = (id: string, stays = false) => ({ id, kind: "card" as const, tone: "info" as const, title: "Todoom", body: id, stays });
  const ids = (list: { id: string }[]) => list.map((n) => n.id);
  const at = 1_000_000;

  it("each after its time, a reminder only when it is closed", () => {
    const shown = [shownFrom(card("a"), at), shownFrom(card("rappel", true), at), shownFrom(card("b"), at + 2_000)];
    expect(noticesAt(shown, at + SHOW_MS - 1, false)).toBe(shown);
    expect(ids(noticesAt(shown, at + SHOW_MS, false))).toEqual(["rappel", "b"]);
    // Hours later, a locked screen between: all at once.
    expect(ids(noticesAt(shown, at + 5 * 3_600_000, false))).toEqual(["rappel"]);
  });

  it("none under the mouse, and a few seconds more once it has left", () => {
    const shown = [shownFrom(card("a"), at), shownFrom(card("rappel", true), at)];
    expect(noticesAt(shown, at, true)).toBe(shown);
    const held = noticesAt(shown, at + 60_000, true);
    expect(held.map((n) => n.until)).toEqual([at + 63_000, Infinity]);
    expect(ids(noticesAt(held, at + 62_999, false))).toEqual(["a", "rappel"]);
    expect(ids(noticesAt(held, at + 63_000, false))).toEqual(["rappel"]);
  });
});
