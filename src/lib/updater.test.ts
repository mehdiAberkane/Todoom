import { beforeEach, describe, expect, it, vi } from "vitest";
import { readMissed, runUpdate } from "./updater";

const calls = vi.hoisted(() => ({ list: [] as string[], note: null as string | null, refuse: false }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args?: { version: string | null }) => {
    if (cmd === "update_note") return calls.note;
    calls.list.push(`note ${args!.version}`);
    if (calls.refuse) throw new Error("disk full");
    calls.note = args!.version;
  },
}));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: async () => void calls.list.push("relaunch") }));

const step = (name: string, error?: string) => async () => {
  calls.list.push(name);
  if (error) throw new Error(error);
};

beforeEach(() => Object.assign(calls, { list: [], note: null, refuse: false }));

describe("installing an update (TOD-198)", () => {
  it("notes the version before the installer starts: on Windows nothing runs after", async () => {
    await runUpdate({ version: "0.31.1", download: step("download"), install: step("install") }, () => {});
    expect(calls.list).toEqual(["download", "note 0.31.1", "install", "relaunch"]);
    expect(await readMissed("0.31.0")).toBe("0.31.1");
    // Still told at the next start, until it is installed.
    expect(await readMissed("0.31.0")).toBe("0.31.1");
    expect(await readMissed("0.31.1")).toBeNull();
    expect(calls.note).toBeNull();
  });

  it("leaves no note of a failure the app already told", async () => {
    await expect(runUpdate({ version: "0.31.1", download: step("download", "offline"), install: step("install") }, () => {})).rejects.toThrow("offline");
    await expect(runUpdate({ version: "0.31.1", download: step("download"), install: step("install", "refused") }, () => {})).rejects.toThrow("refused");
    expect(await readMissed("0.31.0")).toBeNull();
  });

  it("installs even when the version can't be noted", async () => {
    calls.refuse = true;
    await runUpdate({ version: "0.31.1", download: step("download"), install: step("install") }, () => {});
    expect(calls.list).toContain("install");
  });
});
