import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ sent: [] as string[][], invoked: [] as string[] }));
vi.mock("./backend", () => ({ isTauri: true }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: async (cmd: string) => void calls.invoked.push(cmd) }));
vi.mock("@tauri-apps/api/event", () => ({
  emitTo: async (_to: string, _event: string, notices: { id: string }[]) => void calls.sent.push(notices.map((n) => n.id)),
  listen: async () => () => {},
}));

const { cardNotices } = await import("./popup");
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
