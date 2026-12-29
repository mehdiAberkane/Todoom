import { beforeEach, describe, expect, it, vi } from "vitest";
import { readMissed, runUpdate, updateKeeper, type UpdateState } from "./updater";

const calls = vi.hoisted(() => ({ list: [] as string[], note: null as string | null, refuse: false }));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string, args?: { version: string | null }) => {
    if (cmd === "update_note") return calls.note;
    if (cmd === "restart_app") return void calls.list.push("restart");
    calls.list.push(`note ${args!.version}`);
    if (calls.refuse) throw new Error("disk full");
    calls.note = args!.version;
  },
}));

const step = (name: string, error?: string) => async () => {
  calls.list.push(name);
  if (error) throw new Error(error);
};

beforeEach(() => Object.assign(calls, { list: [], note: null, refuse: false }));

describe("installing an update (TOD-198)", () => {
  it("notes the version before the installer starts: on Windows nothing runs after", async () => {
    await runUpdate({ version: "0.31.1", download: step("download"), install: step("install") }, () => {});
    expect(calls.list).toEqual(["download", "note 0.31.1", "install", "restart"]);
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

describe("the version installed is the last one (TOD-303)", () => {
  const release = (version: string, error?: string) => ({ version, body: `notes ${version}`, download: step(`download ${version}`, error), install: step(`install ${version}`) });
  type Answer = ReturnType<typeof release> | null | Error;
  const MIN = 60_000;

  function setup(...answers: Answer[]) {
    const seen: UpdateState[] = [{ kind: "idle" }];
    const clock = { now: 1_000 * MIN };
    const look = vi.fn(async () => {
      const answer = answers.length > 1 ? answers.shift()! : answers[0];
      if (answer instanceof Error) throw answer;
      return answer;
    });
    const keeper = updateKeeper(look, (next) => seen.push(next(seen[seen.length - 1])), () => clock.now);
    return { keeper, seen, look, clock, last: () => seen[seen.length - 1] };
  }

  it("takes a version out since the one offered, once, and notes that one", async () => {
    const { keeper, seen, last } = setup(release("0.40.0"), release("0.41.0"));
    await keeper.lookup();
    expect(last()).toEqual({ kind: "available", version: "0.40.0", notes: "notes 0.40.0" });
    await Promise.all([keeper.install(), keeper.install()]);
    expect(calls.list).toEqual(["download 0.41.0", "note 0.41.0", "install 0.41.0", "restart"]);
    expect(seen).toContainEqual({ kind: "installing", progress: null, newer: { version: "0.41.0", notes: "notes 0.41.0" } });
  });

  it("shows the notes of every version skipped, then only what came out since (TOD-304)", async () => {
    const history = ["0.41.0", "0.40.0", "0.39.0"].map((version) => ({ version, notes: `notes ${version}` }));
    const from = (version: string) => ({ ...release(version), currentVersion: "0.38.0", rawJson: { history } });
    const { keeper, seen, last } = setup(from("0.40.0"), from("0.41.0"));
    await keeper.lookup();
    expect(last()).toHaveProperty("notes", "# v0.40.0\n\nnotes 0.40.0\n\n# v0.39.0\n\nnotes 0.39.0");
    await keeper.install();
    expect(seen).toContainEqual({ kind: "installing", progress: null, newer: { version: "0.41.0", notes: "notes 0.41.0" } });
  });

  it("says nothing more when it is still the same", async () => {
    const { keeper, seen } = setup(release("0.40.0"));
    await keeper.lookup();
    await keeper.install();
    expect(calls.list).toContain("install 0.40.0");
    expect(seen.some((s) => s.kind === "installing" && s.newer)).toBe(false);
  });

  it("installs the one it knows when GitHub doesn't answer", async () => {
    const { keeper } = setup(release("0.40.0"), new Error("offline"));
    await keeper.lookup();
    await keeper.install();
    expect(calls.list).toContain("install 0.40.0");
  });

  it("tells a download that fails, and can be asked again", async () => {
    const { keeper, last } = setup(release("0.40.0", "offline"), new Error("offline"), release("0.40.0"));
    await keeper.lookup();
    await keeper.install();
    expect(last()).toEqual({ kind: "error", message: "Error: offline" });
    await keeper.install();
    expect(calls.list).toContain("install 0.40.0");
  });

  it("installs nothing when the version was taken back", async () => {
    const { keeper, last } = setup(release("0.40.0"), null);
    await keeper.lookup();
    await keeper.install();
    expect(last()).toEqual({ kind: "gone", version: "0.40.0" });
    expect(calls.list).toEqual([]);
  });

  it("no longer offers a version taken back, seen by a later check", async () => {
    const { keeper, last } = setup(release("0.40.0"), null);
    await keeper.lookup();
    await keeper.lookup();
    expect(last()).toEqual({ kind: "idle" });
  });

  it("keeps an installation under way when a check ends meanwhile", async () => {
    let finish = () => {};
    const slow = { ...release("0.40.0"), download: () => new Promise<void>((done) => (finish = done)) };
    const { keeper, last } = setup(slow, slow, release("0.41.0"));
    await keeper.lookup();
    const installing = keeper.install();
    await vi.waitFor(() => expect(last()).toHaveProperty("newer", undefined));
    await keeper.lookup();
    expect(last().kind).toBe("installing");
    finish();
    await installing;
    expect(calls.list).toEqual(["note 0.40.0", "install 0.40.0", "restart"]);
  });

  it("checks again on coming back after half an hour, not before", async () => {
    const { keeper, look, clock } = setup(null);
    await keeper.lookup();
    clock.now += 29 * MIN;
    await keeper.lookupIfOld();
    expect(look).toHaveBeenCalledTimes(1);
    clock.now += MIN;
    await keeper.lookupIfOld();
    expect(look).toHaveBeenCalledTimes(2);
  });
});
