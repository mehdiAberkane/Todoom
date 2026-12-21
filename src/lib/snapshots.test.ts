import { describe, expect, it } from "vitest";
import cases from "./snapshot.cases.json";
import { needsDaily, parseName, restorePlan, snapshotName, snapshotOf, toPrune, attemptOf, backupAlert, checkSnapshot, healthOf, newestSnapshots, openSnapshot, snapshotDate, SnapshotRefused } from "./snapshots";
import { checkSnapshotData, checkSnapshotFile, MAX_DATA_BYTES, MAX_SNAPSHOT_BYTES, snapshotDataBytes } from "./snapshots";

describe("snapshots", () => {
  it("are the same as the app's, which each side restores (TOD-253)", () => {
    const made = snapshotOf(cases.folder, "PC", new Date("2026-11-22T08:00:00Z"));
    expect(made).toEqual(cases.snapshot);
    // One made by the app, opened as the command and the server do before a restore.
    const opened = openSnapshot(JSON.stringify(cases.snapshot));
    expect(Object.fromEntries(opened.entries)).toEqual(cases.snapshot.files);
    expect(opened.skipped).toEqual([]);
  });

  it("keep the data files that read well, not presence, the agent's state nor broken ones", () => {
    const s = snapshotOf(
      [
        { path: "settings.json", content: "{}" },
        { path: "boards/b/board.json", content: '{"id":"b"}' },
        { path: "boards/b/cards/c.json", content: "{ broken" },
        { path: ".presence/PC.json", content: "{}" },
        { path: "boards/b/agents/PC-agent.json", content: "{}" },
      ],
      "PC",
      new Date("2026-11-22T08:00:00Z"),
    );
    expect(Object.keys(s.files)).toEqual(["settings.json", "boards/b/board.json"]);
    expect(s).toMatchObject({ version: 1, host: "PC", createdAt: "2026-11-22T08:00:00.000Z" });
  });

  it("are named by day, or by time with their kind", () => {
    const at = new Date(2026, 10, 22, 9, 5, 7);
    expect(snapshotName("daily", at)).toBe("2026-11-22");
    expect(snapshotName("manual", at)).toBe("2026-11-22_09-05-07_manual");
    expect(parseName("2026-11-22_09-05-07_before-restore")).toEqual({ kind: "before-restore", day: "2026-11-22", time: "09:05" });
    expect(parseName("2026-11-22")).toEqual({ kind: "daily", day: "2026-11-22", time: null });
    expect(needsDaily(["2026-11-21", "2026-11-22_09-05-07_manual"], "2026-11-22")).toBe(true);
    expect(needsDaily(["2026-11-22"], "2026-11-22")).toBe(false);
  });

  it("keep the last N daily ones, and a few of the others", () => {
    const daily = Array.from({ length: 10 }, (_, i) => `2026-11-1${i}`);
    const manual = Array.from({ length: 7 }, (_, i) => `2026-11-1${i}_10-00-00_manual`);
    const later = new Date(2026, 11, 20);
    expect(toPrune([...daily, ...manual], 8, later)).toEqual(["2026-11-11", "2026-11-10", "2026-11-11_10-00-00_manual", "2026-11-10_10-00-00_manual"]);
    // Seven at least, whatever the setting says (TOD-188).
    for (const keep of [1, 0, -3]) expect(toPrune(daily, keep, later)).toEqual(["2026-11-12", "2026-11-11", "2026-11-10"]);
  });

  it("never prune a recent one, nor the last made before a restore", () => {
    const old = Array.from({ length: 7 }, (_, i) => `2026-11-1${i}_10-00-00_manual`);
    const names = [...old, "2026-11-01_08-00-00_before-restore", "2026-10-01_08-00-00_before-restore"];
    const pruned = toPrune(names, 1, new Date(2026, 11, 20));
    expect(pruned).not.toContain("2026-11-01_08-00-00_before-restore");
    expect(pruned).toContain("2026-10-01_08-00-00_before-restore");
    // Seven days, today included.
    const week = Array.from({ length: 10 }, (_, i) => `2026-11-1${i}_08-00-00_manual`);
    expect(toPrune(week, 1, new Date(2026, 10, 20)).map((n) => parseName(n).day)).toEqual(["2026-11-13", "2026-11-12", "2026-11-11", "2026-11-10"]);
    expect(toPrune(week, 1, new Date(2026, 10, 18)).map((n) => parseName(n).day)).toEqual(["2026-11-11", "2026-11-10"]);
  });

  it("restore the files, and remove the data files made since", () => {
    const plan = restorePlan({ files: { "settings.json": "{}", "boards/b/cards/old.json": "{}" } }, [
      "settings.json",
      "boards/b/cards/new.json",
      ".presence/PC.json",
    ]);
    expect(plan.write.map(([p]) => p)).toEqual(["settings.json", "boards/b/cards/old.json"]);
    expect(plan.remove).toEqual(["boards/b/cards/new.json"]);
  });

  it("leave out a file with an unexpected name, and refuse a path that leaves the folder (TOD-216)", () => {
    const plan = restorePlan({ files: { "boards/b/board.json": "{}", "boards/b/board (1).json": "{}", "boards/b/cards/c1 (1).json": "{}", "boards/b/archive/c1/x.json": "{}" } }, ["boards/b/cards/c1.json"]);
    expect(plan.write.map(([p]) => p)).toEqual(["boards/b/board.json"]);
    expect(plan.skipped).toEqual(["boards/b/archive/c1/x.json", "boards/b/board (1).json", "boards/b/cards/c1 (1).json"]);
    expect(plan.remove).toEqual(["boards/b/cards/c1.json"]);
    expect(() => restorePlan({ files: { "../out.json": "{}" } }, [])).toThrow(/sort du dossier/);
  });

  it("take only the files a restore puts back (TOD-216)", () => {
    const files = ["settings.json", "boards/b/board.json", "boards/b/board (1).json", "boards/b/cards/c1 (1).json", "boards/b/archive/c1/x.json", "boards/b/agents/PC-agent.json", "boards/b/conflicts/c1 1.json", ".presence/PC.json"];
    const snap = snapshotOf(files.map((path) => ({ path, content: "{}" })), "PC");
    expect(Object.keys(snap.files)).toEqual(["settings.json", "boards/b/board.json"]);
  });

  it("write the archive kept apart back, and never empty it (TOD-122)", () => {
    const plan = restorePlan({ files: { "boards/b/archive/c1/card.json": "{}" } }, ["boards/b/archive/c2/card.json", "boards/b/archive/c2/comments/m.json"]);
    expect(plan.write.map(([p]) => p)).toEqual(["boards/b/archive/c1/card.json"]);
    expect(plan.remove).toEqual([]);
  });
});

describe("the backups' witness (TOD-259)", () => {
  const good = JSON.stringify({ version: 1, createdAt: "2026-12-21T08:00:00.000Z", files: { "boards/b1/board.json": "{}", "boards/b1/board (1).json": "{}" } });

  it("does a dry run of a restore, and says why it would be refused", () => {
    expect(checkSnapshot(good)).toEqual({ createdAt: "2026-12-21T08:00:00.000Z", files: 1, skipped: ["boards/b1/board (1).json"] });
    for (const bad of ["{", "null", '{"files":[]}', '{"files":{"../x.json":"{}"}}', '{"files":{"boards/b1/board.json":"{"}}', '{"files":{"boards/b1/board.json":3}}'])
      expect(() => checkSnapshot(bad)).toThrow(SnapshotRefused);
  });

  it("alerts past 48 hours, or when the newest one would be refused though an older one is good", () => {
    const now = Date.parse("2026-12-21T12:00:00.000Z");
    const at = (hours: number) => new Date(now - hours * 3600_000).toISOString();
    const fine = healthOf([{ name: "a", at: at(5) }], null, now);
    expect([fine.stale, fine.problem, backupAlert(fine)]).toEqual([false, null, false]);
    expect(backupAlert(healthOf([{ name: "a", at: at(49) }], null, now))).toBe(true);
    expect(backupAlert(healthOf([], null, now))).toBe(true);
    const damaged = healthOf([{ name: "b", error: "abîmé" }, { name: "a", at: at(20) }], null, now);
    expect(damaged).toEqual({ last: { name: "a", at: at(20) }, problem: "b : abîmé", stale: false });
    expect(backupAlert(damaged)).toBe(true);
    expect(healthOf([{ name: "a", at: at(5) }], "disque plein", now).problem).toBe("disque plein");
  });

  it("tries the newest first, and dates one without a date by its name", () => {
    expect(newestSnapshots(["2026-12-20", "2026-12-21", "2026-12-21_09-30-00_manual"])).toEqual(["2026-12-21_09-30-00_manual", "2026-12-21", "2026-12-20"]);
    expect(newestSnapshots(["2026-12-20", "2026-12-21"], 1)).toEqual(["2026-12-21"]);
    expect(snapshotDate("2026-12-21_09-30-00_manual", null)).toBe(new Date("2026-12-21T09:30:00").toISOString());
    expect(attemptOf("x", () => ({ createdAt: at0, files: 1, skipped: [] }))).toEqual({ name: "x", at: at0 });
    expect(attemptOf("x", () => checkSnapshot("{"))).toHaveProperty("error");
  });
});
const at0 = "2026-12-21T08:00:00.000Z";

describe("one data limit for a load and a snapshot (TOD-270)", () => {
  const files = [
    { path: "settings.json", content: '{"a":"é"}' },
    { path: "boards/b1/board.json", content: "{}" },
  ];

  it("counts the data as on the disk, and keeps room to read the file back", () => {
    const snap = snapshotOf(files, "PC");
    expect(snapshotDataBytes(snap)).toBe(12);
    expect(MAX_DATA_BYTES).toBe(200 * 1024 * 1024);
    expect(MAX_SNAPSHOT_BYTES).toBeGreaterThanOrEqual(2 * MAX_DATA_BYTES);
    // The longest string V8 holds: a snapshot file must stay readable by the command and the server.
    expect(MAX_SNAPSHOT_BYTES).toBeLessThan(2 ** 29 - 24);
  });

  it("saves and restores a folder just under the limit, and says why past it", () => {
    const snap = snapshotOf(files, "PC");
    const bytes = snapshotDataBytes(snap);
    expect(() => checkSnapshotData(snap, bytes)).not.toThrow();
    expect(openSnapshot(JSON.stringify(snap)).entries).toHaveLength(2);
    let refused: unknown;
    try {
      checkSnapshotData(snap, bytes - 1);
    } catch (e) {
      refused = e;
    }
    expect(refused).toBeInstanceOf(SnapshotRefused);
    expect((refused as SnapshotRefused).message).toMatch(/1 Mo de données, plus que la limite de 1 Mo/);
    expect((refused as SnapshotRefused).en).toMatch(/MB of data/);
    expect(() => checkSnapshotFile(MAX_SNAPSHOT_BYTES)).not.toThrow();
    expect(() => checkSnapshotFile(MAX_SNAPSHOT_BYTES + 1)).toThrow(/481 Mo, plus que la limite de 480 Mo/);
  });
});

