import { describe, expect, it } from "vitest";
import { DRIVE_GRACE_MS, DRIVE_LOOK_MS, driveState, lastSeen, look, NO_MEMORY, remembered, toTell, type DriveReport } from "./driveStatus";

const on: DriveReport = { folder: true, running: true, installed: true };
const off: DriveReport = { ...on, running: false };
const MIN = 60_000;

/** Looks every 30 s from `from` to `to`, and what the light says at the end. */
function watch(memory: typeof NO_MEMORY, report: DriveReport, from: number, to: number) {
  let m = memory;
  for (let now = from; now <= to; now += DRIVE_LOOK_MS) m = look(m, report, now);
  return { memory: m, state: driveState(m, report, true, to) };
}

const storage = () => {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), removeItem: (k: string) => void map.delete(k) };
};

describe("Google Drive's light", () => {
  it("is on while Drive runs, and warns without a network", () => {
    const { memory, state } = watch(NO_MEMORY, on, 0, 10 * MIN);
    expect(state).toEqual({ kind: "active" });
    expect(driveState(memory, on, false, 10 * MIN)).toEqual({ kind: "offline" });
  });

  it("waits a few minutes before saying that Drive has stopped, then since when", () => {
    const { memory } = watch(NO_MEMORY, on, 0, 5 * MIN);
    expect(watch(memory, off, 6 * MIN, 7 * MIN).state).toEqual({ kind: "quiet", since: 6 * MIN });
    expect(watch(memory, off, 6 * MIN, 6 * MIN + DRIVE_GRACE_MS).state).toEqual({ kind: "stopped", since: 6 * MIN });
    const long = watch(memory, off, 6 * MIN, 18 * MIN);
    expect(long.state).toEqual({ kind: "stopped", since: 6 * MIN });
    // Started again: on at once, and the next outage counts from its own start.
    const back = watch(long.memory, on, 19 * MIN, 19 * MIN);
    expect(back.state).toEqual({ kind: "active" });
    expect(watch(back.memory, off, 30 * MIN, 30 * MIN).state).toEqual({ kind: "quiet", since: 30 * MIN });
  });

  it("doesn't turn red when the computer wakes up, but stays red if it was", () => {
    const night = 8 * 60 * MIN;
    const running = watch(NO_MEMORY, on, 0, 5 * MIN);
    expect(watch(running.memory, off, night, night).state.kind).toBe("quiet");
    const briefly = watch(running.memory, off, 6 * MIN, 7 * MIN);
    expect(watch(briefly.memory, off, night, night).state).toEqual({ kind: "quiet", since: night });
    const stopped = watch(running.memory, off, 6 * MIN, 20 * MIN);
    expect(watch(stopped.memory, off, night, night).state).toEqual({ kind: "stopped", since: 6 * MIN });
  });

  it("says nothing of a folder that isn't in Drive, or where Drive can't be watched", () => {
    expect(watch(NO_MEMORY, { ...off, folder: false }, 0, 20 * MIN).state).toEqual({ kind: "local" });
    expect(watch(NO_MEMORY, { ...on, running: null }, 0, 20 * MIN).state).toEqual({ kind: "local" });
    expect(driveState(NO_MEMORY, null, true, 0)).toEqual({ kind: "unknown" });
  });

  it("still knows the folder is in Drive once the virtual drive is gone", () => {
    const store = storage();
    expect(remembered({ ...off, folder: false }, "G:\\Meine Ablage\\Todoom", store).folder).toBe(false);
    remembered(on, "G:\\Meine Ablage\\Todoom", store);
    expect(remembered({ ...off, folder: false }, "G:\\Meine Ablage\\Todoom", store).folder).toBe(true);
    expect(remembered({ ...off, folder: false }, "C:\\Todoom", store).folder).toBe(false);
    // Drive runs and the folder isn't in it: it was moved out.
    expect(remembered({ ...on, folder: false }, "G:\\Meine Ablage\\Todoom", store).folder).toBe(false);
  });

  it("tells an outage once, even across a restart of Todoom", () => {
    const store = storage();
    expect(toTell({ kind: "quiet", since: 0 }, store)).toBe(false);
    expect(toTell({ kind: "stopped", since: 0 }, store)).toBe(true);
    expect(toTell({ kind: "stopped", since: 0 }, store)).toBe(false);
    expect(toTell({ kind: "quiet", since: 9 }, store)).toBe(false);
    expect(toTell({ kind: "stopped", since: 9 }, store)).toBe(false);
    expect(toTell({ kind: "active" }, store)).toBe(false);
    expect(toTell({ kind: "stopped", since: 20 }, store)).toBe(true);
  });

  it("lists the other computers, the last one seen first", () => {
    const seen = [
      { host: "old", at: "2026-12-01T00:00:00Z" },
      { host: "me", at: "2026-12-29T00:00:00Z" },
      { host: "mac", at: "2026-12-26T00:00:00Z" },
      { host: "broken", at: "yesterday" },
    ];
    expect(lastSeen(seen, "me").map((p) => p.host)).toEqual(["mac", "old"]);
  });
});
