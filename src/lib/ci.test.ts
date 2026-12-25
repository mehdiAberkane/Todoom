import { describe, expect, it, vi } from "vitest";
import cases from "./ciArgs.cases.json";
import QUERIES from "./ciQueries.json";
import { byStage, causeOf, clock, elapsed, finishedRuns, githubStatus, gitlabStatus, isGoing, parseJobs, parseRuns, progressOf, standingFailures } from "./ci";
import { ciArgs } from "./ciArgs";
import { CI_FAST_MS, CI_LIMITED_MS, CI_SLOW_MS, CiWatch, jobsKey, nextCiLook } from "./ciWatch";
import type { Repo } from "./reviews";

const GH: Repo = { forge: "github", host: "github.com", path: "o/r" };
const GL: Repo = { forge: "gitlab", host: "gitlab.com", path: "g/p" };
const T = "2026-12-25T10:00:00Z";
const at = (min: number) => new Date(Date.parse(T) + min * 60_000).toISOString();

const ghRun = (id: number, status: string, conclusion: string | null = null, more = {}) => ({
  id, name: "CI", workflow_id: 7, run_number: id, display_title: "Fix", event: "push", head_branch: "main", head_sha: "abcdef123456", status, conclusion,
  created_at: at(id), run_started_at: at(id), updated_at: at(id + 5), html_url: `https://github.com/o/r/actions/runs/${id}`, pull_requests: [], ...more,
});
const ghRuns = (...runs: unknown[]) => JSON.stringify({ total_count: runs.length, workflow_runs: runs });
const ghJobs = (...jobs: unknown[]) => JSON.stringify({ total_count: jobs.length, jobs });
/** Where the past runs go, in a test. */
const memory = (text: string | null = null) => ({ load: () => text, save: vi.fn((t: string) => void (text = t)) });
const gl = (project: unknown) => JSON.stringify({ data: { project } });

describe("the CI of a repository, whatever the forge (TOD-285)", () => {
  it("asks what the application asks", () => {
    for (const c of cases) {
      const got = ciArgs(c.forge, c.host, c.path, c.what, c.id);
      const want = c.args?.map((a) => (a.startsWith("query=@") ? `query=${QUERIES[a.slice(7) as keyof typeof QUERIES]}` : a)) ?? null;
      expect(got?.args ?? null, JSON.stringify(c)).toEqual(want);
      expect(got?.tool ?? null).toBe(c.tool);
    }
  });

  it("reads GitHub's runs, newest first", () => {
    const runs = parseRuns("github", ghRuns(ghRun(1, "completed", "success"), ghRun(2, "in_progress", null, { pull_requests: [{ number: 12 }] }), ghRun(3, "queued")), "github.com");
    expect(runs.map((r) => [r.id, r.status, r.review])).toEqual([["3", "waiting", null], ["2", "running", 12], ["1", "success", null]]);
    // Waiting: GitHub gives a start already, it hasn't started.
    expect(elapsed(runs[0], Date.parse(at(9)))).toBeNull();
    expect(runs[1].finishedAt).toBeNull();
    expect(runs[2]).toMatchObject({ commit: "abcdef1", workflow: "7/push", finishedAt: at(6) });
    expect(() => parseRuns("github", "{}", "github.com")).toThrow();
  });

  it("never opens an address that isn't a web one, nor asks a run whose id isn't a number", () => {
    const runs = parseRuns("github", ghRuns(ghRun(1, "queued", null, { html_url: "file:///c:/x" }), { ...ghRun(2, "queued"), id: "../x" }), "github.com");
    expect(runs.map((r) => r.url)).toEqual([""]);
  });

  it("reads GitLab's pipelines, with the merge request they run for", () => {
    const p = (iid: string, status: string, more = {}) => ({ iid, name: null, status, source: "push", ref: "main", refPath: "refs/heads/main", sha: "1234567890", path: `/g/p/-/pipelines/${iid}`, createdAt: at(Number(iid)), startedAt: at(Number(iid)), finishedAt: null, updatedAt: at(20), mergeRequest: null, commit: { title: "Fix" }, ...more });
    const runs = parseRuns("gitlab", gl({ pipelines: { nodes: [p("2", "RUNNING", { refPath: "refs/merge-requests/45/head", source: "MERGE_REQUEST_EVENT" }), p("1", "FAILED")] } }), "gitlab.com");
    expect(runs[0]).toMatchObject({ id: "2", status: "running", review: 45, name: "merge_request_event", url: "https://gitlab.com/g/p/-/pipelines/2" });
    expect(runs[1]).toMatchObject({ status: "failure", finishedAt: at(20), review: null });
    expect(parseRuns("gitlab", gl({ pipelines: null }), "gitlab.com")).toEqual([]);
    expect(() => parseRuns("gitlab", gl(null), "gitlab.com")).toThrow("notfound");
    expect(() => parseRuns("gitlab", JSON.stringify({ errors: [{ message: "no" }] }), "gitlab.com")).toThrow("no");
  });

  it("knows each state of both forges", () => {
    expect(["queued", "requested", "pending", "waiting"].map((s) => githubStatus(s, null))).toEqual(Array(4).fill("waiting"));
    expect(["success", "neutral", "skipped", "cancelled", "action_required", "timed_out", "startup_failure"].map((c) => githubStatus("completed", c))).toEqual(["success", "success", "skipped", "canceled", "manual", "failure", "failure"]);
    expect(["CREATED", "PENDING", "RUNNING", "SUCCESS", "FAILED", "CANCELED", "SKIPPED", "MANUAL", "SCHEDULED"].map(gitlabStatus)).toEqual(["waiting", "waiting", "running", "success", "failure", "canceled", "skipped", "manual", "waiting"]);
    expect(isGoing("manual")).toBe(false);
  });

  it("says where a GitHub run is: its jobs done, the step under way", () => {
    const step = (name: string, status: string, conclusion: string | null = null) => ({ name, status, conclusion, started_at: status === "queued" ? null : T, completed_at: status === "completed" ? at(1) : null });
    const jobs = parseJobs("github", ghJobs(
      { id: 1, name: "lint", status: "completed", conclusion: "success", created_at: T, started_at: T, completed_at: at(2), html_url: "https://x", steps: [] },
      { id: 2, name: "test", status: "in_progress", conclusion: null, created_at: T, started_at: at(1), completed_at: null, steps: [step(`Run actions/checkout@${"a".repeat(40)}`, "completed", "success"), step("Run tests", "in_progress"), step("Post", "queued")] },
      { id: 3, name: "mac", status: "queued", conclusion: null, created_at: T, started_at: T, completed_at: null, steps: [] },
    ), "github.com");
    expect(progressOf(jobs)).toEqual({ done: 1, total: 3, queued: 1, now: [{ job: "test", step: "Run tests" }] });
    expect(jobs.jobs[1].steps[0].name).toBe("Run actions/checkout");
    expect(jobs.jobs[2].startedAt).toBeNull();
    expect(byStage(jobs.jobs)).toHaveLength(1);
  });

  it("puts GitLab's jobs under their stages, in the order of the file", () => {
    const job = (id: number, name: string, stage: string, status: string, allowFailure = false) => ({ id: `gid://gitlab/Ci::Build/${id}`, name, status, stage: { name: stage }, createdAt: T, queuedAt: T, startedAt: T, finishedAt: T, webPath: `/g/p/-/jobs/${id}`, allowFailure });
    const jobs = parseJobs("gitlab", gl({ pipeline: { stages: { nodes: [{ name: "build" }, { name: "test" }] }, jobs: { count: 120, nodes: [job(4, "sast", "test", "FAILED", true), job(3, "unit", "test", "RUNNING"), job(1, "compile", "build", "SUCCESS")] } } }), "gitlab.com");
    expect(byStage(jobs.jobs).map((g) => [g.stage, g.jobs.map((j) => j.name)])).toEqual([["build", ["compile"]], ["test", ["unit", "sast"]]]);
    expect(jobs.jobs[2]).toMatchObject({ id: "4", status: "failure", optional: true, steps: [] });
    // Over a hundred: those not read count in the progress.
    expect(progressOf(jobs)).toMatchObject({ done: 2, total: 120 });
  });

  it("counts the time spent", () => {
    expect(elapsed({ startedAt: T, finishedAt: null }, Date.parse(at(3)))).toBe(180_000);
    expect(elapsed({ startedAt: T, finishedAt: at(1) }, Date.parse(at(3)))).toBe(60_000);
    // A clock behind the forge's.
    expect(elapsed({ startedAt: T, finishedAt: null }, Date.parse(at(-1)))).toBe(0);
    expect(elapsed({ startedAt: null, finishedAt: null }, 0)).toBeNull();
    // GitHub dates a run that still waits.
    expect(elapsed({ status: "waiting", startedAt: T, finishedAt: null }, Date.parse(at(3)))).toBeNull();
    expect([7000, 760_000, 3_725_000].map(clock)).toEqual(["0:07", "12:40", "1:02:05"]);
  });
});

describe("the finished runs (TOD-287)", () => {
  const read = (...runs: unknown[]) => parseRuns("github", ghRuns(...runs), "github.com");
  const now = Date.parse(at(60));

  it("puts first the failures nobody has fixed since, on the same branch", () => {
    const failed = (id: number, more = {}) => ghRun(id, "completed", "failure", more);
    const ok = (id: number, more = {}) => ghRun(id, "completed", "success", more);
    const ids = (...runs: unknown[]) => standingFailures(read(...runs), now).map((r) => r.id);
    expect(ids(failed(1), ok(2))).toEqual([]);
    expect(ids(ok(1), failed(2), failed(3))).toEqual(["3"]);
    // Elsewhere, another CI, still running, canceled: none of them fixes it.
    expect(ids(failed(1), ok(2, { head_branch: "feat" }), ok(3, { workflow_id: 8 }), ghRun(4, "in_progress"), ghRun(5, "completed", "cancelled"))).toEqual(["1"]);
    // Old news.
    expect(standingFailures(read(failed(1)), now + 8 * 86_400_000)).toEqual([]);
  });

  it("lists what finished, latest first, without what was skipped as a whole", () => {
    expect(finishedRuns(read(ghRun(1, "completed", "success"), ghRun(2, "completed", "skipped"), ghRun(3, "completed", "cancelled"), ghRun(4, "queued"))).map((r) => r.id)).toEqual(["3", "1"]);
  });

  it("names the job and the step that broke", () => {
    const j = (name: string, conclusion: string, end: number, steps: unknown[] = []) => ({ id: end, name, status: "completed", conclusion, started_at: T, completed_at: at(end), steps });
    const jobs = parseJobs("github", ghJobs(j("checks", "failure", 9), j("test", "failure", 4, [{ name: "Tests", status: "completed", conclusion: "failure" }]), j("lint", "success", 1)), "github.com");
    expect(causeOf(jobs)).toEqual({ job: "test", step: "Tests" });
    expect(causeOf({ jobs: jobs.jobs.map((x) => ({ ...x, optional: true })), total: 3 })).toBeNull();
    // No machine came: GitHub stops the job, and the run fails.
    expect(causeOf({ jobs: jobs.jobs.map((x) => ({ ...x, status: x.name === "test" ? "canceled" : "success", steps: [] })), total: 3 })).toEqual({ job: "test", step: null });
  });

  it("reads the jobs of a finished run once, and again only later when that failed", async () => {
    const readCi = vi.fn().mockRejectedValueOnce(new Error("failed:x")).mockResolvedValue(ghJobs());
    const watch = new CiWatch({ readCi }, memory());
    const wanted = [{ repo: GH, run: { id: "1" } }];
    await watch.showJobs(wanted);
    await watch.showJobs(wanted);
    expect(readCi).toHaveBeenCalledTimes(1);
    await watch.showJobs(wanted, true);
    await watch.showJobs(wanted, true);
    expect(readCi).toHaveBeenCalledTimes(2);
  });
});

describe("when the repositories are asked (TOD-285)", () => {
  it("often where a CI runs, slowly elsewhere, hardly once the forge says stop", async () => {
    const answers: Record<string, string> = { "o/r": ghRuns(ghRun(1, "completed", "success"), ghRun(2, "in_progress")), "o/r#2": ghJobs(), "o/r@7": ghRuns(ghRun(1, "completed", "success")), "o/r#1": ghJobs() };
    const readCi = vi.fn(async (_f: string, _h: string, path: string, what: string, id?: string) => {
      const answer = answers[what === "runs" ? path : `${path}${what === "jobs" ? "#" : "@"}${id}`];
      if (!answer) throw new Error("failed:HTTP 403: API rate limit exceeded");
      return answer;
    });
    const watch = new CiWatch({ readCi }, memory());
    const changed = vi.fn();
    const stop = watch.onChange(changed);
    await watch.look([GH, GL]);
    // Only the run under way has its jobs read.
    expect(readCi.mock.calls.map((c) => [c[2], c[3], c[4]])).toEqual(expect.arrayContaining([["o/r", "runs", undefined], ["o/r", "jobs", "2"], ["g/p", "runs", undefined]]));
    // And the last successful run of the same CI, for its usual times.
    expect(readCi).toHaveBeenCalledTimes(5);
    expect(watch.state.jobs[jobsKey(GH, { id: "2" })]).toEqual({ jobs: [], total: 0 });
    const { "github:github.com/o/r": gh, "gitlab:gitlab.com/g/p": limited } = watch.state.repos;
    expect(nextCiLook(gh) - gh.at).toBe(CI_FAST_MS);
    expect(nextCiLook(limited) - limited.at).toBe(CI_LIMITED_MS);
    expect(nextCiLook({ ...gh, runs: gh.runs.slice(1) }) - gh.at).toBe(CI_SLOW_MS);
    expect(nextCiLook(undefined)).toBe(0);

    // Nothing is due yet; asked by hand, everything is.
    await watch.look([GH, GL]);
    expect(readCi).toHaveBeenCalledTimes(5);
    // Finished since: its jobs are read a last time, then no more.
    answers["o/r"] = ghRuns(ghRun(2, "completed", "success"));
    await watch.look([GH], true);
    expect(readCi).toHaveBeenLastCalledWith("github", "github.com", "o/r", "jobs", "2");
    expect(readCi).toHaveBeenCalledTimes(7);
    await watch.look([GH], true);
    expect(readCi).toHaveBeenCalledTimes(8);

    // An error keeps what was known.
    delete answers["o/r"];
    await watch.look([GH], true);
    expect(watch.state.repos["github:github.com/o/r"]).toMatchObject({ error: { code: "failed" }, runs: [{ id: "2" }] });
    changed.mockClear();
    stop();
    await watch.look([GH], true);
    expect(changed).not.toHaveBeenCalled();
  });
});
