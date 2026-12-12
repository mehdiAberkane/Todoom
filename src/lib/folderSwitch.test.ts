import { describe, expect, it } from "vitest";
import { switchFolder, type Waiting } from "./folderSwitch";

/** A queue of `left` changes, of which a retry writes `written`; `log` keeps what was asked, in order. */
function queue(left: number, written = 0) {
  const log: string[] = [];
  const waiting: Waiting = {
    count: () => left,
    retry: async () => void (log.push("retry"), (left -= written)),
    hold: async () => void log.push("hold"),
    release: () => void log.push("release"),
  };
  return { waiting, log, change: async () => void log.push("change") };
}

describe("changing the data folder", () => {
  it("stops writing before the switch, so nothing of the old folder goes to the new one", async () => {
    const { waiting, log, change } = queue(0);
    expect(await switchFolder(waiting, false, change)).toBe(0);
    expect(log).toEqual(["hold", "change"]);
  });

  it("writes what was waiting first, when the disk takes it again", async () => {
    const { waiting, log, change } = queue(2, 2);
    expect(await switchFolder(waiting, false, change)).toBe(0);
    expect(log).toEqual(["retry", "hold", "change"]);
  });

  it("stays on the folder while changes would be lost, unless the user agreed", async () => {
    const { waiting, log, change } = queue(2, 1);
    expect(await switchFolder(waiting, false, change)).toBe(1);
    expect(log).toEqual(["retry"]);
    const agreed = queue(2);
    expect(await switchFolder(agreed.waiting, true, agreed.change)).toBe(0);
    expect(agreed.log).toEqual(["retry", "hold", "change"]);
  });

  it("goes back to writing when the new folder is refused", async () => {
    const { waiting, log } = queue(2);
    await expect(switchFolder(waiting, true, async () => Promise.reject(new Error("refusé")))).rejects.toThrow("refusé");
    expect(log).toEqual(["retry", "hold", "release"]);
  });

  it("asks again about a change made while the last write ended", async () => {
    let left = 0;
    const { log, waiting, change } = queue(0);
    const late: Waiting = { ...waiting, count: () => left, hold: async () => void (left = 1) };
    expect(await switchFolder(late, false, change)).toBe(1);
    expect(log).toEqual(["release"]);
  });

  it("just changes when no folder was in use", async () => {
    const { log, change } = queue(0);
    expect(await switchFolder(null, false, change)).toBe(0);
    expect(log).toEqual(["change"]);
  });
});
