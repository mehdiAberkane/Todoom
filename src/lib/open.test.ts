import { beforeEach, describe, expect, it, vi } from "vitest";

const ask = vi.fn<(message: string) => Promise<boolean>>();
const openUrl = vi.fn(async (_url: string) => {});
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args: { message: string; url: string }) => (cmd === "ask_user" ? ask(args.message) : cmd === "open_web_address" ? openUrl(args.url) : undefined),
}));
vi.mock("./backend", () => ({ isTauri: true }));

const { openExternal } = await import("./open");

describe("opening a link from the app", () => {
  beforeEach(() => {
    ask.mockReset();
    openUrl.mockClear();
  });

  it("opens an https address at once", async () => {
    await openExternal("https://example.org/a");
    expect(ask).not.toHaveBeenCalled();
    expect(openUrl).toHaveBeenCalledWith("https://example.org/a");
  });

  it("asks before an http address, and only opens on a yes", async () => {
    ask.mockResolvedValueOnce(false);
    await openExternal("http://example.org/a");
    expect(openUrl).not.toHaveBeenCalled();
    ask.mockResolvedValueOnce(true);
    await openExternal("http://example.org/a");
    expect(ask.mock.calls[1][0]).toContain("http://example.org/a");
    expect(openUrl).toHaveBeenCalledWith("http://example.org/a");
  });

  it("opens nothing when the question cannot be asked, nor another kind of address", async () => {
    ask.mockRejectedValueOnce(new Error("no dialog"));
    await openExternal("http://example.org/a");
    await openExternal("file:///etc/passwd");
    expect(openUrl).not.toHaveBeenCalled();
  });
});
