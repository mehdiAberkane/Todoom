import { describe, expect, it, vi } from "vitest";
import type { CiJob, CiJobs, CiRun } from "./ci";
import { forecast, isLate, jobLate, keptPast, PAST_RUNS, pastOf, readPast, withPast, type PastRun } from "./ciPast";
import { CiWatch } from "./ciWatch";

const T0 = Date.parse("2026-12-25T10:00:00Z");
const MIN = 60_000;
const at = (min: number) => new Date(T0 + min * MIN).toISOString();

const run = (more: Partial<CiRun> = {}): CiRun => ({ id: "9", number: 9, name: "CI", workflow: "7/push", title: "", ref: "main", review: null, commit: "", status: "running", url: "", createdAt: at(0), startedAt: at(0), finishedAt: null, ...more });
/** ready, start, end in minutes; no end: running; no start: waiting. */
const job = (name: string, ready: number | null, start: number | null = null, end: number | null = null, more: Partial<CiJob> = {}): CiJob => ({
  id: name, name, stage: null, status: end !== null ? "success" : start !== null ? "running" : "waiting", optional: false, url: "", steps: [],
  queuedAt: ready === null ? null : at(ready), startedAt: start === null ? null : at(start), finishedAt: end === null ? null : at(end), ...more,
});
const jobs = (...list: CiJob[]): CiJobs => ({ jobs: list, total: list.length });
const past = (id: string, list: CiJob[], more: Partial<CiRun> = {}): PastRun =>
  pastOf(run({ id, status: "success", createdAt: at(-Number(id) * 100), finishedAt: at(Math.max(...list.map((j) => (Date.parse(j.finishedAt!) - T0) / MIN))), ...more }), jobs(...list))!;

// lint (2 min) and test (10 min) side by side, then deploy (3 min) once both are done.
const usual = (id: string, test = 10) => past(id, [job("lint", 0, 0, 2), job("test", 0, 0, test), job("deploy", test, test, test + 3)]);
const left = (f: ReturnType<typeof forecast>) => f!.left / MIN;

describe("the usual time of a CI and what it has left (TOD-286)", () => {
  it("takes the median: a very slow run doesn't count", () => {
    const f = forecast(run(), jobs(job("lint", 0, 0), job("test", 0, 0)), [usual("1"), usual("2", 11), usual("3", 200)], T0, false)!;
    expect(f.usual / MIN).toBe(14);
    expect(f.jobs["/test"].ms / MIN).toBe(11);
  });

  it("counts jobs side by side once, and those still to come after them", () => {
    const history = [usual("1")];
    const f = forecast(run(), jobs(job("lint", 0, 0), job("test", 0, 0)), history, T0 + MIN, false)!;
    expect(left(f)).toBe(12);
    expect(f.coming.map((j) => j.name)).toEqual(["deploy"]);
    // Announced from the start, as on GitLab: the same, and nothing is added.
    const gitlab = forecast(run(), jobs(job("lint", 0, 0), job("test", 0, 0), job("deploy", null)), history, T0 + MIN, true)!;
    expect(left(gitlab)).toBe(12);
    expect(gitlab.coming).toEqual([]);
    // The last one under way.
    expect(left(forecast(run(), jobs(job("lint", 0, 0, 2), job("test", 0, 0, 10), job("deploy", 10, 10)), history, T0 + 12 * MIN, false))).toBe(1);
  });

  it("keeps the wait for a machine apart from the work, and counts it in what is left", () => {
    const mac = [past("1", [job("lint", 0, 0, 2), job("mac", 2, 12, 20)])];
    const f = forecast(run(), jobs(job("lint", 0, 0, 2), job("mac", 2)), mac, T0 + 4 * MIN, false)!;
    expect(f.jobs["/mac"]).toMatchObject({ ms: 8 * MIN, wait: 10 * MIN });
    expect(left(f)).toBe(16);
    expect(f.atLeast).toBe(false);
    // Longer than usual: nobody knows until when.
    const stuck = forecast(run(), jobs(job("lint", 0, 0, 2), job("mac", 2)), mac, T0 + 30 * MIN, false)!;
    expect(left(stuck)).toBe(8);
    expect(stuck.atLeast).toBe(true);
    expect(stuck.late).toBe(true);
  });

  it("follows a CI changed since: a new job counts for nothing, a job gone is no longer expected", () => {
    const now = jobs(job("lint", 0, 0, 2), job("test", 0, 0, 10), job("audit", 0, 0));
    const f = forecast(run(), now, [usual("1")], T0 + 10.5 * MIN, false)!;
    // Just ended: GitHub is about to make deploy.
    expect(f.coming.map((j) => j.name)).toEqual(["deploy"]);
    const later = forecast(run(), now, [usual("1")], T0 + 14 * MIN, false)!;
    expect(later.coming).toEqual([]);
    expect(left(later)).toBe(0);
  });

  it("expects nothing after a job that failed", () => {
    const f = forecast(run(), jobs(job("lint", 0, 0), job("test", 0, 0, 10, { status: "failure" })), [usual("1")], T0 + 10.1 * MIN, false)!;
    expect(f.coming).toEqual([]);
  });

  it("gives no estimate without a successful run of the same CI, nor for a finished one", () => {
    expect(forecast(run(), jobs(), [], T0, false)).toBeNull();
    expect(forecast(run({ workflow: "8/push" }), jobs(), [usual("1")], T0, false)).toBeNull();
    expect(forecast(run({ status: "success" }), jobs(), [usual("1")], T0, false)).toBeNull();
    expect(pastOf(run({ status: "failure", finishedAt: at(3) }), jobs())).toBeNull();
  });

  it("leaves out a run launched again in part: the jobs of its first attempt are dated before it", () => {
    const again = run({ status: "success", startedAt: at(30), finishedAt: at(32) });
    expect(pastOf(again, jobs(job("test", 0, 0, 10), job("mac", 30, 30, 32)))).toBeNull();
    // A few seconds of difference are the forge's own.
    expect(pastOf(again, jobs(job("mac", 30, 29.9, 32)))).not.toBeNull();
  });

  it("looks first at the last run of the same branch", () => {
    const branch = past("5", [job("lint", 0, 0, 2)], { ref: "feat" });
    const f = forecast(run({ ref: "feat" }), jobs(job("lint", 0, 0)), [usual("1"), branch], T0 + MIN, false)!;
    expect(f.coming).toEqual([]);
    expect(left(f)).toBe(1);
  });

  it("doesn't go round in circles when times cut to the second cross", () => {
    const odd = past("1", [job("a", 0.01, 0.02, 0.03), job("b", 0.02, 0.03, 0.03), job("c", 0.03, 0.03, 0.03)]);
    expect(forecast(run(), jobs(), [odd], T0, false)!.left).toBeGreaterThanOrEqual(0);
  });

  it("calls late what is clearly over", () => {
    expect([isLate(70_000, 30_000), isLate(95_000, 30_000), isLate(12 * MIN, 10 * MIN), isLate(14 * MIN, 10 * MIN)]).toEqual([false, true, false, true]);
    const f = forecast(run(), jobs(job("test", 0, 0)), [usual("1")], T0, false)!;
    expect(jobLate(job("test", 0, 0), f.jobs["/test"], T0 + 14 * MIN)).toBe(true);
    expect(jobLate(job("new", 0, 0), undefined, T0 + 14 * MIN)).toBe(false);
  });

  it("keeps the steps that take time", () => {
    const step = (name: string, start: number, end: number) => ({ name, status: "success" as const, startedAt: at(start), finishedAt: at(end) });
    expect(past("1", [job("t", 0, 0, 5, { steps: [step("Set up", 0, 0.01), step("Tests", 0, 4)] })]).jobs[0].steps).toEqual({ Tests: 4 * MIN });
  });
});

describe("the past runs kept on this computer", () => {
  it("keeps the latest of each CI, and the most recent repositories within the limit", () => {
    const many = Array.from({ length: 8 }, (_, i) => usual(String(i + 1)));
    const other = past("20", [job("x", 0, 0, 1)], { workflow: "8/push" });
    const kept = withPast(many, [other, many[0]]);
    expect(kept.map((p) => p.id)).toEqual([...["1", "2", "3", "4", "5"].slice(0, PAST_RUNS), "20"]);
    const both = { old: [usual("9")], recent: [usual("1")] };
    expect(Object.keys(readPast(keptPast(both)))).toEqual(["recent", "old"]);
    expect(Object.keys(readPast(keptPast(both, 500)))).toEqual(["recent"]);
    for (const bad of [null, "", "{", "[]", '{"a":[{"id":1}]}', "3"]) expect(readPast(bad)).toEqual({});
  });

  it("reads each finished run once, asks for older ones when few are recent, and learns from the one that ends", async () => {
    const gh = (id: number, status: string, conclusion: string | null, day: number) => ({ id, name: "Release", workflow_id: 7, event: "push", run_number: id, status, conclusion, created_at: at(day), run_started_at: at(day), updated_at: at(day + 20) });
    const list = (...runs: unknown[]) => JSON.stringify({ workflow_runs: runs });
    const done = JSON.stringify({ jobs: [{ id: 1, name: "build", status: "completed", conclusion: "success", created_at: at(0), started_at: at(0), completed_at: at(9), steps: [] }] });
    let now = gh(5, "in_progress", null, 0);
    const readCi = vi.fn(async (_f: string, _h: string, _p: string, what: string) => (what === "runs" ? list(now) : what === "past" ? list(gh(1, "completed", "success", -500), gh(2, "completed", "success", -400)) : done));
    const store = { load: () => null, save: vi.fn() };
    const watch = new CiWatch({ readCi }, store);
    const repo = { forge: "github", host: "github.com", path: "o/r" } as const;
    const ids = () => watch.state.past["github:github.com/o/r"].map((p) => p.id);
    await watch.look([repo], true);
    expect(readCi).toHaveBeenCalledWith("github", "github.com", "o/r", "past", "7");
    expect(ids()).toEqual(["2", "1"]);
    readCi.mockClear();
    await watch.look([repo], true);
    expect(readCi.mock.calls.map((c) => c[3])).toEqual(["runs", "jobs"]);
    // GitHub still says « queued » while a job waits for a machine: the others tell it runs.
    now = gh(5, "queued", null, 0);
    await watch.look([repo], true);
    expect(watch.state.repos["github:github.com/o/r"].runs[0].status).toBe("running");
    now = gh(5, "completed", "success", 0);
    await watch.look([repo], true);
    expect(ids()).toEqual(["5", "2", "1"]);
    expect(Object.keys(readPast(store.save.mock.lastCall![0]))).toEqual(["github:github.com/o/r"]);
  });
});
