import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import cases from "./ciArgs.cases.json";
import QUERIES from "./ciQueries.json";
import { byStage, causeOf, clock, elapsed, finishedRuns, githubStatus, gitlabStatus, isGoing, githubJobs, gitlabJobs, mainSteps, parseBranches, parseRuns, progressOf, settledFailures, standingFailures } from "./ci";
import { ciArgs } from "./ciArgs";
import { splitAnswer } from "./ciQuota";
import { CI_FAST_MS, CI_LIMITED_MS, CI_SLOW_MS, CiWatch, jobsKey, nextCiLook } from "./ciWatch";
import { setLang } from "./i18n";
import { reviewErrorText } from "./reviewErrorText";
import { reviewError, type Repo } from "./reviews";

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
      const want = c.args?.map((a) => a.replace(/@(\w+)$/, (_, name: string) => QUERIES[name as keyof typeof QUERIES])) ?? null;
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
    expect(["queued", "requested", "pending"].map((s) => githubStatus(s, null))).toEqual(Array(3).fill("waiting"));
    // Held by an environment's rules, with a machine or not.
    expect(githubStatus("waiting", null)).toBe("approval");
    expect(["success", "neutral", "skipped", "cancelled", "action_required", "timed_out", "startup_failure"].map((c) => githubStatus("completed", c))).toEqual(["success", "success", "skipped", "canceled", "manual", "failure", "failure"]);
    expect(["CREATED", "PENDING", "RUNNING", "SUCCESS", "FAILED", "CANCELED", "SKIPPED", "MANUAL", "SCHEDULED"].map(gitlabStatus)).toEqual(["waiting", "waiting", "running", "success", "failure", "canceled", "skipped", "manual", "waiting"]);
    expect(isGoing("manual")).toBe(false);
  });

  it("says where a GitHub run is: its jobs done, the step under way", () => {
    const step = (name: string, status: string, conclusion: string | null = null) => ({ name, status, conclusion, started_at: status === "queued" ? null : T, completed_at: status === "completed" ? at(1) : null });
    const jobs = githubJobs(ghJobs(
      { id: 1, name: "lint", status: "completed", conclusion: "success", created_at: T, started_at: T, completed_at: at(2), html_url: "https://x", steps: [] },
      { id: 2, name: "test", status: "in_progress", conclusion: null, created_at: T, started_at: at(1), completed_at: null, steps: [step(`Run actions/checkout@${"a".repeat(40)}`, "completed", "success"), step("Run tests", "in_progress"), step("Post", "queued")] },
      { id: 3, name: "mac", status: "queued", conclusion: null, created_at: T, started_at: T, completed_at: null, steps: [] },
    ));
    expect(progressOf(jobs)).toEqual({ done: 1, total: 3, queued: 1, now: [{ job: "test", step: "Run tests" }] });
    expect(jobs.jobs[1].steps[0].name).toBe("Run actions/checkout");
    expect(jobs.jobs[2].startedAt).toBeNull();
    expect(byStage(jobs.jobs)).toHaveLength(1);
  });

  it("puts GitLab's jobs under their stages, in the order of the file", () => {
    const job = (id: number, name: string, stage: string, status: string, allowFailure = false) => ({ id: `gid://gitlab/Ci::Build/${id}`, name, status, stage: { name: stage }, createdAt: T, queuedAt: T, startedAt: T, finishedAt: T, webPath: `/g/p/-/jobs/${id}`, allowFailure });
    const jobs = gitlabJobs(gl({ r0: { iid: "7", stages: { nodes: [{ name: "build" }, { name: "test" }] }, jobs: { count: 120, nodes: [job(4, "sast", "test", "FAILED", true), job(3, "unit", "test", "RUNNING"), job(1, "compile", "build", "SUCCESS")] } } }), "gitlab.com")["7"];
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

describe("a run held until someone approves (TOD-290)", () => {
  const j = (name: string, status: string, more = {}) => ({ id: name.length, name, status, conclusion: status === "completed" ? "success" : null, created_at: T, started_at: T, completed_at: status === "completed" ? at(5) : null, steps: [], ...more });
  const pending = (...of: unknown[]) => JSON.stringify(of);
  const release = { environment: { name: "release" }, wait_timer: 0, reviewers: [{ type: "User" }], current_user_can_approve: true };
  const look = async (jobs: unknown[], answer: string | Error) => {
    const readCi = vi.fn(async (_f: string, _h: string, _p: string, what: string) => {
      if (what === "runs") return ghRuns(ghRun(1, "waiting"));
      if (what === "jobs") return ghJobs(...jobs);
      if (what === "approvals" && typeof answer === "string") return answer;
      throw answer;
    });
    const watch = new CiWatch({ readCi }, memory());
    await watch.look([GH], true);
    return { run: watch.state.repos["github:github.com/o/r"].runs[0], jobs: watch.state.jobs[jobsKey(GH, { id: "1" })], asked: readCi.mock.calls.map((c) => c[3]) };
  };

  it("isn't under way, and says for what and whether it is for this user", async () => {
    const held = await look([j("build", "completed"), j("publish", "waiting")], pending(release));
    expect(held.run.status).toBe("approval");
    expect(isGoing(held.run.status)).toBe(false);
    expect(elapsed(held.run, Date.parse(at(9)))).toBeNull();
    expect(held.jobs.approval).toEqual({ environments: ["release"], mine: true });
    // Its past isn't asked: there is no time left to give.
    expect(held.asked).toEqual(["runs", "jobs", "approvals"]);
    // Not said for what: it waits all the same.
    const unsaid = await look([j("publish", "waiting")], new Error("failed:x"));
    expect([unsaid.run.status, unsaid.jobs.approval]).toEqual(["approval", undefined]);
  });

  it("is under way while another job works, or when the environment only counts down", async () => {
    expect((await look([j("build", "in_progress"), j("publish", "waiting")], pending(release))).run.status).toBe("running");
    expect((await look([j("build", "queued"), j("publish", "waiting")], pending(release))).run.status).toBe("waiting");
    const timer = await look([j("build", "completed"), j("publish", "waiting")], pending({ environment: { name: "later" }, wait_timer: 30, reviewers: [] }));
    expect(timer.run.status).toBe("running");
    expect(timer.jobs.jobs[1]).toMatchObject({ status: "waiting", queuedAt: null });
  });

  it("leaves out the steps the runner adds, unless they fail", () => {
    const step = (name: string, status = "success") => ({ name, status: status as "success", startedAt: null, finishedAt: null });
    const names = (...steps: ReturnType<typeof step>[]) => mainSteps(steps).map((s) => s.name);
    expect(names(step("Set up job"), step("Run actions/checkout"), step("Tests"), step("Post results"), step("Post Run actions/checkout"), step("Complete job"))).toEqual(["Run actions/checkout", "Tests", "Post results"]);
    expect(names(step("Set up job", "failure"), step("Tests", "skipped"))).toEqual(["Set up job", "Tests"]);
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
    // Elsewhere, another CI, canceled: none of them fixes it.
    expect(ids(failed(1), ok(2, { head_branch: "feat" }), ok(3, { workflow_id: 8 }), ghRun(4, "in_progress", null, { head_branch: "feat" }), ghRun(5, "completed", "cancelled"))).toEqual(["1"]);
    // Old news.
    expect(standingFailures(read(failed(1)), now + 8 * 86_400_000)).toEqual([]);
  });

  it("leaves out the failures settled since: another result, or the pull request over (TOD-289)", () => {
    const failed = (id: number, more = {}) => ghRun(id, "completed", "failure", more);
    const settled = (runs: unknown[], branches?: Parameters<typeof settledFailures>[1]) => [...settledFailures(read(...runs), branches)].sort();
    expect(settled([failed(1), failed(2), ghRun(3, "completed", "success"), failed(4)])).toEqual(["1", "2"]);
    const pr = (id: number, ref: string) => failed(id, { head_branch: ref, event: "pull_request" });
    const runs = [failed(10), pr(11, "merged"), pr(12, "open"), pr(13, "reused"), pr(14, "alone"), pr(40, "again")];
    const github = parseBranches("github", JSON.stringify({ data: { repository: { defaultBranchRef: { name: "main" }, open: { nodes: [{ number: 2, headRefName: "open" }, { number: 5, headRefName: "reused" }] },
      ended: { nodes: [{ number: 1, headRefName: "merged", closedAt: at(30) }, { number: 3, headRefName: "reused", closedAt: at(30) }, { number: 4, headRefName: "again", closedAt: at(30) }, { number: 9, headRefName: "main", closedAt: at(30) }] } } } }));
    // Kept: the default branch, a request still open, a branch without any, and what ran after the end.
    expect(settled(runs, github)).toEqual(["11"]);
    expect(standingFailures(read(...runs), now, github).map((r) => r.id)).toEqual(["40", "14", "13", "12", "10"]);
    expect(settled(runs)).toEqual([]);
    const gitlab = parseBranches("gitlab", gl({ repository: { rootRef: "main" }, open: { nodes: [] }, merged: { nodes: [{ iid: "1", sourceBranch: "merged", mergedAt: at(30) }] }, closed: { nodes: [{ iid: "3", sourceBranch: "alone", closedAt: at(30) }] } }));
    expect(settled(runs, gitlab)).toEqual(["11", "14"]);
    expect(() => parseBranches("github", '{"data":{"repository":null}}')).toThrow();
  });

  it("sets a failure aside while its CI tries again, and brings it back without a result (TOD-292)", () => {
    const first = ghRun(1, "completed", "failure");
    const ids = (...runs: unknown[]) => [standingFailures(read(...runs), now).map((r) => r.id), [...settledFailures(read(...runs))]];
    for (const status of ["queued", "in_progress", "waiting"]) expect(ids(first, ghRun(2, status)), status).toEqual([[], ["1"]]);
    expect(ids(first, ghRun(2, "completed", "success"))).toEqual([[], ["1"]]);
    expect(ids(first, ghRun(2, "completed", "cancelled"))).toEqual([["1"], []]);
    expect(ids(first, ghRun(2, "completed", "failure"))).toEqual([["2"], ["1"]]);
    // An older try still open says nothing of what failed after it.
    expect(ids(ghRun(0, "in_progress"), first)).toEqual([["1"], []]);
    const pipeline = (iid: number, status: string) => ({ iid: String(iid), status, source: "push", ref: "main", refPath: "refs/heads/main", sha: "abcdef123", path: `/g/p/-/pipelines/${iid}`, createdAt: at(iid), startedAt: at(iid), finishedAt: status === "FAILED" ? at(iid + 1) : null, updatedAt: at(iid + 1) });
    const gitlab = (status: string) => standingFailures(parseRuns("gitlab", gl({ pipelines: { nodes: [pipeline(2, status), pipeline(1, "FAILED")] } }), "gitlab.com"), now).map((r) => r.id);
    expect([gitlab("RUNNING"), gitlab("PENDING"), gitlab("CANCELED"), gitlab("MANUAL")]).toEqual([[], [], ["1"], ["1"]]);
  });

  it("asks which branches are over only when a failure may be, and not at each look", async () => {
    const ask = (ref: string) => vi.fn(async (_f: string, _h: string, _p: string, what: string) => {
      if (what === "branches") return JSON.stringify({ data: { repository: { defaultBranchRef: { name: "main" }, open: { nodes: [] }, ended: { nodes: [] } } } });
      return ghRuns(ghRun(1, "completed", "failure", { head_branch: ref, updated_at: new Date().toISOString() }));
    });
    const calls = async (ref: string) => {
      const readCi = ask(ref);
      const watch = new CiWatch({ readCi }, memory());
      await watch.look([GH], true);
      await watch.look([GH], true);
      return readCi.mock.calls.map((c) => c[3]);
    };
    expect(await calls("feat")).toEqual(["runs", "branches", "runs"]);
    // Without an answer the failure is shown.
    const readCi = vi.fn(async (_f: string, _h: string, _p: string, what: string) => (what === "runs" ? ghRuns(ghRun(1, "completed", "failure", { head_branch: "feat" })) : Promise.reject(new Error("failed:x"))));
    const watch = new CiWatch({ readCi }, memory());
    await watch.look([GH], true);
    expect(watch.state.repos["github:github.com/o/r"]).toMatchObject({ error: null, runs: [{ id: "1" }] });
  });

  it("lists what finished, latest first, without what was skipped as a whole", () => {
    expect(finishedRuns(read(ghRun(1, "completed", "success"), ghRun(2, "completed", "skipped"), ghRun(3, "completed", "cancelled"), ghRun(4, "queued"))).map((r) => r.id)).toEqual(["3", "1"]);
  });

  it("names the job and the step that broke", () => {
    const j = (name: string, conclusion: string, end: number, steps: unknown[] = []) => ({ id: end, name, status: "completed", conclusion, started_at: T, completed_at: at(end), steps });
    const jobs = githubJobs(ghJobs(j("checks", "failure", 9), j("test", "failure", 4, [{ name: "Tests", status: "completed", conclusion: "failure" }]), j("lint", "success", 1)));
    expect(causeOf(jobs)).toEqual({ job: "test", step: "Tests" });
    expect(causeOf({ jobs: jobs.jobs.map((x) => ({ ...x, optional: true })), total: 3 })).toBeNull();
    // No machine came: GitHub stops the job, and the run fails.
    expect(causeOf({ jobs: jobs.jobs.map((x) => ({ ...x, status: x.name === "test" ? "canceled" : "success", steps: [] })), total: 3 })).toEqual({ job: "test", step: null });
  });

  it("tells a machine that never came from a job that broke", () => {
    const stopped = { id: 1, name: "mac", status: "completed", conclusion: "cancelled", created_at: T, started_at: T, completed_at: at(15), runner_id: 0, steps: [] };
    const jobs = githubJobs(ghJobs(stopped));
    expect(jobs.jobs[0]).toMatchObject({ startedAt: null, noMachine: true });
    expect(causeOf(jobs)).toEqual({ job: "mac", step: null, noMachine: true });
    // Stopped by someone while it worked.
    expect(causeOf(githubJobs(ghJobs({ ...stopped, runner_id: 4, steps: [{ name: "Tests", status: "completed", conclusion: "cancelled" }] })))).toEqual({ job: "mac", step: "Tests" });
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
      if (!answer) throw new Error("limited:glab:40");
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
    // As soon as GitLab said, and a second more.
    expect(Math.abs(nextCiLook(limited, watch.state.paused["gitlab.com"]) - Date.now() - 41_000)).toBeLessThan(1000);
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
    expect(watch.state.repos["github:github.com/o/r"]).toMatchObject({ error: { code: "limited" }, runs: [{ id: "2" }] });
    changed.mockClear();
    stop();
    await watch.look([GH], true);
    expect(changed).not.toHaveBeenCalled();
  });
});

describe("the count of requests GitLab allows (TOD-307)", () => {
  const T0 = Date.parse(T);
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: T0 }));
  afterEach(() => void vi.useRealTimers());
  const pipeline = (iid: number, status: string) => ({ iid: String(iid), name: null, status, source: "push", ref: "main", refPath: "refs/heads/main", sha: "1", path: `/g/p/-/pipelines/${iid}`, createdAt: at(-iid), startedAt: at(-iid), finishedAt: null });
  const jobsOf = (ids: string) => gl(Object.fromEntries(ids.split(",").map((iid, i) => [`r${i}`, { iid, stages: { nodes: [] }, jobs: { count: 0, nodes: [] } }])));
  const withCount = (body: string, remaining: number, resetIn: number) =>
    `HTTP/2.0 200 OK\nDate: ${new Date(T0 + 5 * 3_600_000).toUTCString()}\r\nRatelimit-Limit: 100\r\nRatelimit-Remaining: ${remaining}\r\nRatelimit-Reset: ${T0 / 1000 + 5 * 3600 + resetIn}\r\n\r\n${body}`;
  /** A GitLab with these pipelines under way in every repository; `answer` may change or refuse an answer. */
  const forge = (going: number, answer: (body: string, path: string) => string = (b) => b) =>
    vi.fn(async (_f: string, _h: string, path: string, what: string, id?: string) =>
      answer(what === "jobs" ? jobsOf(id!) : gl({ pipelines: { nodes: what === "past" ? [] : Array.from({ length: going }, (_, i) => pipeline(i + 1, "RUNNING")) } }), path),
    );
  const other: Repo = { ...GL, path: "g/q" };

  it("reads the jobs of eight pipelines in two questions", async () => {
    const readCi = forge(8);
    const watch = new CiWatch({ readCi }, memory());
    await watch.look([GL]);
    expect(readCi.mock.calls.filter((c) => c[3] === "jobs").map((c) => c[4])).toEqual(["1,2,3,4,5", "6,7,8"]);
    expect(Object.keys(watch.state.jobs)).toHaveLength(8);
    readCi.mockClear();
    vi.setSystemTime(T0 + CI_FAST_MS);
    await watch.look([GL]);
    // Nine before.
    expect(readCi).toHaveBeenCalledTimes(3);
  });

  it("leaves every repository of the host alone once refused, then asks again", async () => {
    let refuse = false;
    const readCi = forge(1, (body) => {
      if (refuse) throw new Error("limited:glab:40");
      return body;
    });
    const watch = new CiWatch({ readCi }, memory());
    await watch.look([GL, other]);
    refuse = true;
    vi.setSystemTime(T0 + CI_FAST_MS);
    readCi.mockClear();
    await watch.look([GL]);
    expect(readCi).toHaveBeenCalledTimes(1);
    expect(watch.state.paused["gitlab.com"]).toEqual({ until: T0 + CI_FAST_MS + 41_000, refused: true });
    // What was read stays.
    expect(watch.state.repos["gitlab:gitlab.com/g/p"]).toMatchObject({ error: { code: "limited", seconds: 40 }, runs: [{ id: "1" }] });
    refuse = false;
    vi.setSystemTime(T0 + CI_FAST_MS + 40_000);
    await watch.look([GL, other]);
    await watch.showJobs([{ repo: other, run: { id: "99" } }]);
    expect(readCi).toHaveBeenCalledTimes(1);
    vi.setSystemTime(T0 + CI_FAST_MS + 41_000);
    await watch.look([GL, other]);
    expect(watch.state.repos["gitlab:gitlab.com/g/p"].error).toBeNull();
    // Left aside meanwhile, not given up.
    await watch.showJobs([{ repo: other, run: { id: "99" } }]);
    expect(watch.state.jobs[jobsKey(other, { id: "99" })]).toBeDefined();
  });

  it("asks nothing more of the host within a look, and tries again when asked by hand", async () => {
    const readCi = forge(1, () => {
      throw new Error("limited:glab:");
    });
    const watch = new CiWatch({ readCi }, memory());
    const repos = Array.from({ length: 9 }, (_, i) => ({ ...GL, path: `g/r${i}` }));
    await watch.look(repos);
    // Those already on their way, no more.
    expect(readCi.mock.calls.length).toBeLessThanOrEqual(4);
    expect(repos.every((r) => watch.state.repos[`gitlab:gitlab.com/${r.path}`].error?.code === "limited")).toBe(true);
    expect(watch.state.paused["gitlab.com"].until).toBe(T0 + CI_LIMITED_MS.gitlab);
    readCi.mockClear();
    await watch.look([GL], true);
    expect(readCi).toHaveBeenCalledTimes(1);
  });

  it("slows down before the count is used up, by GitLab's own clock", async () => {
    let left = 26;
    const readCi = forge(1, (body) => withCount(body, left, 30));
    const watch = new CiWatch({ readCi }, memory());
    await watch.look([GL]);
    expect(watch.state.paused).toEqual({});
    left = 25;
    vi.setSystemTime(T0 + CI_FAST_MS);
    await watch.look([GL]);
    const { until, refused } = watch.state.paused["gitlab.com"];
    expect([until, refused]).toEqual([T0 + CI_FAST_MS + 30_000, false]);
    readCi.mockClear();
    vi.setSystemTime(until - 1);
    await watch.look([GL]);
    expect(readCi).not.toHaveBeenCalled();
    // A run unfolded by the user is read all the same.
    await watch.showJobs([{ repo: GL, run: { id: "50" } }], true);
    expect(readCi).toHaveBeenCalledTimes(1);
  });

  it("reads an answer with or without its headers", () => {
    expect(splitAnswer("{}")).toEqual({ body: "{}", quota: null });
    expect(splitAnswer("HTTP/2.0 200 OK\nDate: x\r\n\r\n{}")).toEqual({ body: "{}", quota: null });
    expect(splitAnswer(withCount("{}\n\n", 3, 12))).toEqual({ body: "{}\n\n", quota: { limit: 100, remaining: 3, resetMs: 12_000 } });
  });

  it("says who refuses, and for how long", () => {
    setLang("fr");
    expect(reviewErrorText(reviewError("limited:glab:40"))).toMatch(/^GitLab demande de patienter.*dans 40 s\.$/);
    expect(reviewErrorText(reviewError("limited:gh:"))).toMatch(/^GitHub demande de patienter.*quelques minutes\.$/);
  });
});
