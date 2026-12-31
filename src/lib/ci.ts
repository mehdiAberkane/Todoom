// The CI of the repositories the boards name (TOD-285): their runs (GitHub workflow runs,
// GitLab pipelines), the jobs of a run and, on GitHub, their steps. One shape for every
// forge: the page and the command never look at which one answered. The questions are in
// ciArgs.ts and, for the application, ci_args in reviews.rs.
import { askedOf, githubMachine, gitlabMachine, type CiMachine } from "./ciMachines";
import type { Forge } from "./reviews";

export type CiStatus = "waiting" | "running" | "success" | "failure" | "canceled" | "skipped" | "manual" | "approval";

export interface CiRun {
  /** What its jobs are asked with: the run's id on GitHub, the pipeline's iid on GitLab. */
  id: string;
  /** The number shown (#54). */
  number: number;
  /** The workflow's name; on GitLab the pipeline's own, else what started it (push, schedule…). */
  name: string;
  /** The runs of the same CI share it: their durations are comparable. */
  workflow: string;
  /** The commit's or the pull request's title. */
  title: string;
  /** Branch or tag. */
  ref: string;
  /** The pull/merge request it runs for, when the forge says it. */
  review: number | null;
  commit: string;
  status: CiStatus;
  url: string;
  createdAt: string;
  /** Null while it waits for a machine. */
  startedAt: string | null;
  finishedAt: string | null;
}

export interface CiStep {
  name: string;
  status: CiStatus;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface CiJob extends CiStep {
  id: string;
  /** GitLab's stage; null on GitHub. */
  stage: string | null;
  /** Since when it could start: its wait for a machine is from there to startedAt. */
  queuedAt: string | null;
  url: string;
  /** Allowed to fail: its failure doesn't fail the pipeline (GitLab says so, GitHub doesn't). */
  optional: boolean;
  /** Empty on GitLab, and before the job starts. */
  steps: CiStep[];
  /** Stopped by the forge without having started: no machine took it (GitHub). */
  noMachine?: boolean;
  /** What runs it, or ran it (TOD-294); none before it starts. */
  machine?: CiMachine;
  /** What it asks of a machine: its tags or labels. */
  asks?: string[];
}

export interface CiJobs {
  jobs: CiJob[];
  /** More than the jobs read, when the run has over a hundred. */
  total: number;
  /** What a job waits an approval for, when the forge says it. */
  approval?: { environments: string[]; /** The user of this computer can give it. */ mine: boolean };
}

const FINISHED: CiStatus[] = ["success", "failure", "canceled", "skipped"];
export const isFinished = (status: CiStatus) => FINISHED.includes(status);
/**
 * GitHub says a run waits as long as one of its jobs does, even with others at work: its jobs
 * tell. One that only has an approval left waits for someone (TOD-290), not for a machine.
 */
export function withJobs(run: CiRun, jobs: CiJobs | undefined): CiRun {
  if (!jobs?.jobs.length || !isOpen(run.status)) return run;
  const some = (of: (j: CiJob) => boolean) => jobs.jobs.some(of);
  const busy = some((j) => j.status === "running" || (j.status === "waiting" && !!j.queuedAt));
  const status = !busy && some((j) => j.status === "approval") ? "approval" : run.status === "running" || some((j) => !!j.startedAt) ? "running" : "waiting";
  return { ...run, status };
}
/** Under way: running or waiting for a machine. One stopped at a manual step or an approval waits for someone, not for time. */
export const isGoing = (status: CiStatus) => status === "running" || status === "waiting";
/** Not over: under way, or held until someone approves. */
export const isOpen = (status: CiStatus) => isGoing(status) || status === "approval";

const str = (v: unknown) => (typeof v === "string" ? v : "");
/** A date the interface can count from, or null. */
const date = (v: unknown) => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? v : null);
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** Only a web address is ever opened. */
const web = (v: unknown) => (/^https:\/\//i.test(str(v)) ? str(v) : "");

export function githubStatus(status: unknown, conclusion: unknown): CiStatus {
  if (status === "in_progress") return "running";
  // Its word for a job held by an environment's rules; one that has no machine yet is « queued ».
  if (status === "waiting") return "approval";
  if (status !== "completed") return "waiting";
  switch (conclusion) {
    case "success":
    case "neutral":
      return "success";
    case "skipped":
      return "skipped";
    case "cancelled":
    case "stale":
      return "canceled";
    case "action_required":
      return "manual";
    default:
      return "failure";
  }
}

export function gitlabStatus(status: unknown): CiStatus {
  switch (str(status).toUpperCase()) {
    case "SUCCESS":
      return "success";
    case "FAILED":
      return "failure";
    case "CANCELED":
      return "canceled";
    case "SKIPPED":
      return "skipped";
    case "MANUAL":
      return "manual";
    case "RUNNING":
    case "CANCELING":
      return "running";
    default:
      // CREATED, PENDING, PREPARING, WAITING_FOR_RESOURCE, SCHEDULED…
      return "waiting";
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the tool's JSON, read field by field
type Raw = any;

function githubRun(r: Raw): CiRun {
  const status = githubStatus(r?.status, r?.conclusion);
  const number = Number(r?.pull_requests?.[0]?.number);
  return {
    id: String(r?.id ?? ""),
    number: Number(r?.run_number) || 0,
    name: str(r?.name),
    // On a push it may leave out jobs it has on a pull request.
    workflow: `${r?.workflow_id ?? ""}/${str(r?.event)}`,
    title: str(r?.display_title),
    ref: str(r?.head_branch),
    review: number || null,
    commit: str(r?.head_sha).slice(0, 7),
    status,
    url: web(r?.html_url),
    createdAt: str(r?.created_at),
    // Of this attempt: a run launched again starts over.
    startedAt: date(r?.run_started_at),
    finishedAt: isFinished(status) ? date(r?.updated_at) : null,
  };
}

function gitlabRun(p: Raw, host: string): CiRun {
  const status = gitlabStatus(p?.status);
  const path = str(p?.path);
  const iid = str(p?.iid);
  // A merge request's pipeline runs on refs/merge-requests/12/head: its number is there too.
  const review = Number(p?.mergeRequest?.iid ?? str(p?.refPath).match(/^refs\/merge-requests\/(\d+)\//)?.[1]);
  const name = str(p?.name) || str(p?.source).toLowerCase();
  return {
    id: iid,
    number: Number(iid) || 0,
    name,
    workflow: name,
    title: str(p?.commit?.title),
    ref: str(p?.ref),
    review: review || null,
    commit: str(p?.sha).slice(0, 7),
    status,
    url: path.startsWith("/") ? `https://${host}${path}` : "",
    createdAt: str(p?.createdAt),
    startedAt: date(p?.startedAt),
    finishedAt: isFinished(status) ? (date(p?.finishedAt) ?? date(p?.updatedAt)) : null,
  };
}

/** The project of a GitLab answer, or its error. */
function gitlabProject(output: string): Raw {
  const data = JSON.parse(output);
  if (data?.errors?.length) throw new Error(str(data.errors[0]?.message) || "GraphQL error");
  if (!data?.data?.project) throw new Error("notfound");
  return data.data.project;
}

/** GitHub's number of the workflow, to ask its past runs; none on GitLab. */
export const workflowId = (run: Pick<CiRun, "workflow">) => run.workflow.match(/^(\d+)\//)?.[1];

/** The latest runs of a repository, newest first. */
export function parseRuns(forge: Forge, output: string, host: string): CiRun[] {
  let runs: CiRun[];
  if (forge === "github") {
    const data = JSON.parse(output);
    if (!Array.isArray(data?.workflow_runs)) throw new Error("unexpected output");
    runs = data.workflow_runs.map(githubRun);
  } else {
    // No pipelines at all when the project has its CI turned off.
    runs = list(gitlabProject(output).pipelines?.nodes).map((p) => gitlabRun(p, host));
  }
  return runs.filter((r) => /^\d{1,20}$/.test(r.id) && date(r.createdAt)).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

const isNotStarted = (status: CiStatus | undefined) => status === "waiting" || status === "approval";

/** A start or an end only counts once the forge's state agrees: GitHub fills them in early. */
function times(status: CiStatus, startedAt: unknown, finishedAt: unknown) {
  const started = isNotStarted(status) || status === "skipped" ? null : date(startedAt);
  return { startedAt: started, finishedAt: isFinished(status) ? date(finishedAt) : null };
}

/** The machine of a job, once it has started; before, only what it asks for. */
function ranBy(startedAt: string | null, machineOf: () => CiMachine | null, asks: string[]): Pick<CiJob, "machine" | "asks"> {
  const machine = startedAt ? machineOf() : null;
  return { ...(machine ? { machine } : {}), ...(asks.length ? { asks } : {}) };
}

/** « Run actions/checkout », without the 40 characters of the commit it is pinned to. */
const stepName = (name: unknown) => str(name).replace(/@[0-9a-f]{40}$/, "");

/** The jobs of a GitHub run, as declared. */
export function githubJobs(output: string): CiJobs {
  const data = JSON.parse(output);
  if (!Array.isArray(data?.jobs)) throw new Error("unexpected output");
  const jobs = data.jobs.map((j: Raw): CiJob => {
    const status = githubStatus(j?.status, j?.conclusion);
    // GitHub gives a start even to a job no machine ever took.
    const noMachine = status === "canceled" && j?.runner_id === 0 && !list(j?.steps).length;
    const started = times(status, noMachine ? null : j?.started_at, j?.completed_at);
    return {
      id: String(j?.id ?? ""),
      name: str(j?.name),
      stage: null,
      status,
      queuedAt: date(j?.created_at),
      ...started,
      url: web(j?.html_url),
      optional: false,
      steps: list(j?.steps).map((s: Raw): CiStep => {
        const step = githubStatus(s?.status, s?.conclusion);
        return { name: stepName(s?.name), status: step, ...times(step, s?.started_at, s?.completed_at) };
      }),
      ...(noMachine ? { noMachine } : {}),
      ...ranBy(started.startedAt, () => githubMachine(j), askedOf(j)),
    };
  });
  return { jobs, total: Math.max(jobs.length, Number(data.total_count) || 0) };
}

/** The jobs of the GitLab runs asked together, by run; one that no longer exists is left out. */
export function gitlabJobs(output: string, host: string): Record<string, CiJobs> {
  const pipelines = Object.values(gitlabProject(output)).filter((p: Raw) => /^\d{1,20}$/.test(str(p?.iid)));
  return Object.fromEntries(pipelines.map((p: Raw) => [p.iid, pipelineJobs(p, host)]));
}

/** By stage. */
function pipelineJobs(pipeline: Raw, host: string): CiJobs {
  const stages = list(pipeline.stages?.nodes).map((s: Raw) => str(s?.name));
  const jobs = list(pipeline.jobs?.nodes).map((j: Raw): CiJob => {
    const status = gitlabStatus(j?.status);
    const path = str(j?.webPath);
    const started = times(status, j?.startedAt, j?.finishedAt);
    return {
      id: str(j?.id).split("/").pop() ?? "",
      name: str(j?.name),
      stage: str(j?.stage?.name) || null,
      status,
      queuedAt: date(j?.queuedAt),
      ...started,
      url: path.startsWith("/") ? `https://${host}${path}` : "",
      optional: j?.allowFailure === true,
      steps: [],
      ...ranBy(started.startedAt, () => gitlabMachine(j, host), askedOf(j)),
    };
  });
  const rank = (j: CiJob) => (j.stage ? stages.indexOf(j.stage) : -1);
  // GitLab gives the latest first; ids follow the file's order.
  jobs.sort((a, b) => rank(a) - rank(b) || Number(a.id) - Number(b.id));
  return { jobs, total: Math.max(jobs.length, Number(pipeline.jobs?.count) || 0) };
}

/**
 * The jobs of a run, with what GitHub says of its held ones (« pending_deployments »): an
 * environment that asks for no one's approval only counts down, and starts by itself.
 */
export function withApprovals(jobs: CiJobs, output: string): CiJobs {
  const pending = list(JSON.parse(output)) as Raw[];
  const asked = pending.filter((p) => list(p?.reviewers).length || !Number(p?.wait_timer));
  if (pending.length && !asked.length) return { ...jobs, jobs: jobs.jobs.map((j) => (j.status === "approval" ? { ...j, status: "waiting", queuedAt: null } : j)) };
  return { ...jobs, approval: { environments: asked.map((p) => str(p?.environment?.name)).filter(Boolean), mine: asked.some((p) => p?.current_user_can_approve === true) } };
}

/**
 * The steps worth reading: without what the runner does by itself around a job (TOD-290),
 * unless it failed or is at work. « Post X » is its own only when there is a step X.
 */
export function mainSteps(steps: CiStep[]): CiStep[] {
  const names = new Set(steps.map((s) => s.name));
  const own = ({ name }: CiStep) => name === "Set up job" || name === "Complete job" || (name.startsWith("Post ") && names.has(name.slice(5)));
  return steps.filter((s) => !own(s) || s.status === "failure" || s.status === "running");
}

/** The jobs under their stage, in order; one group without a name on GitHub. */
export function byStage(jobs: CiJob[]): { stage: string | null; jobs: CiJob[] }[] {
  const out: { stage: string | null; jobs: CiJob[] }[] = [];
  for (const job of jobs) {
    const group = out.find((g) => g.stage === job.stage);
    if (group) group.jobs.push(job);
    else out.push({ stage: job.stage, jobs: [job] });
  }
  return out;
}

/** How far a run is: its jobs finished, out of those known, and what runs right now. */
export function progressOf({ jobs, total }: CiJobs): { done: number; total: number; now: { job: string; step: string | null }[]; queued: number } {
  return {
    done: jobs.filter((j) => isFinished(j.status)).length,
    total,
    // Ready, and waiting for a machine: the others wait for these jobs or those under way.
    queued: jobs.filter((j) => j.status === "waiting" && j.queuedAt).length,
    now: jobs.filter((j) => j.status === "running").map((j) => ({ job: j.name, step: j.steps.find((s) => s.status === "running")?.name ?? null })),
  };
}

/** A failure is put first for a week: after that, a branch left red is no news. */
export const FAILURE_NEWS_MS = 7 * 24 * 60 * 60_000;

/** The pull/merge requests of a repository, by what tells whether a branch is still worked on. */
export interface CiBranches {
  /** Its default branch: never over. */
  base: string;
  open: { number: number; ref: string }[];
  /** Merged or closed, with the date. */
  ended: { number: number; ref: string; at: string }[];
}

export function parseBranches(forge: Forge, output: string): CiBranches {
  const github = () => {
    const data = JSON.parse(output);
    if (data?.errors?.length) throw new Error(str(data.errors[0]?.message) || "GraphQL error");
    const found = data?.data?.repository;
    if (!found) throw new Error("notfound");
    return { base: found.defaultBranchRef?.name, open: list(found.open?.nodes), ended: list(found.ended?.nodes) };
  };
  const gitlab = () => {
    const found = gitlabProject(output);
    return { base: found.repository?.rootRef, open: list(found.open?.nodes), ended: [...list(found.merged?.nodes), ...list(found.closed?.nodes)] };
  };
  const { base, open, ended } = forge === "github" ? github() : gitlab();
  const branch = (r: Raw) => ({ number: Number(r?.number ?? r?.iid) || 0, ref: str(r?.headRefName ?? r?.sourceBranch) });
  return {
    base: str(base),
    open: open.map(branch),
    ended: ended.flatMap((r: Raw) => {
      const at = date(r?.closedAt ?? r?.mergedAt);
      return at ? [{ ...branch(r), at }] : [];
    }),
  };
}

/**
 * The failures that ask for nothing (TOD-289), by id: the same CI gave another result since
 * on the same branch, or is trying again (TOD-292), or the branch's pull request was merged
 * or closed since. A branch without any pull request keeps its own: nothing says it was given up.
 */
export function settledFailures(runs: readonly CiRun[], branches?: CiBranches): Set<string> {
  const seen = new Set<string>();
  const out = new Set<string>();
  const of = (run: CiRun) => (r: { number: number; ref: string }) => r.ref === run.ref || (run.review !== null && r.number === run.review);
  const over = (run: CiRun) => !!branches && run.ref !== branches.base && !branches.open.some(of(run)) && branches.ended.filter(of(run)).some((r) => Date.parse(r.at) >= Date.parse(run.createdAt));
  // Newest first: the first one with a result says how that CI is on that branch. One still
  // open is about to; stopped without a result, it no longer counts and the failure is back.
  for (const run of [...runs].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    if (run.status !== "failure" && run.status !== "success" && !isOpen(run.status)) continue;
    const what = `${run.workflow} ${run.ref}`;
    if (run.status === "failure" && (seen.has(what) || over(run))) out.add(run.id);
    seen.add(what);
  }
  return out;
}

/** The failed runs of a repository still to be looked at (TOD-287): of the last week, and not settled since. */
export function standingFailures(runs: readonly CiRun[], now: number, branches?: CiBranches): CiRun[] {
  const settled = settledFailures(runs, branches);
  return runs.filter((r) => r.status === "failure" && !settled.has(r.id) && now - Date.parse(r.finishedAt ?? r.createdAt) <= FAILURE_NEWS_MS);
}

/** The finished runs, latest first. One skipped as a whole did nothing: left out. */
export const finishedRuns = (runs: readonly CiRun[]): CiRun[] =>
  runs.filter((r) => isFinished(r.status) && r.status !== "skipped").sort((a, b) => (b.finishedAt ?? b.createdAt).localeCompare(a.finishedAt ?? a.createdAt));

/**
 * What broke a run: its first job that failed (one allowed to fail doesn't count), and the
 * step. Without any, the first one stopped: a machine that never came fails a run too, and
 * there the code isn't to blame (`noMachine`).
 */
export function causeOf({ jobs }: CiJobs): { job: string; step: string | null; noMachine?: boolean } | null {
  const first = (status: CiStatus) => jobs.filter((j) => j.status === status && !j.optional).sort((a, b) => (a.finishedAt ?? "").localeCompare(b.finishedAt ?? ""))[0];
  const job = first("failure") ?? first("canceled");
  return job ? { job: job.name, step: job.steps.find((s) => s.status === job.status)?.name ?? null, ...(job.noMachine ? { noMachine: true } : {}) } : null;
}

/** The time something has taken so far, or took; null when it hasn't started. */
export function elapsed(of: Pick<CiStep, "startedAt" | "finishedAt"> & { status?: CiStatus }, now: number): number | null {
  if (!of.startedAt || isNotStarted(of.status)) return null;
  return Math.max(0, (of.finishedAt ? Date.parse(of.finishedAt) : now) - Date.parse(of.startedAt));
}

/** « 0:07 », « 12:40 », « 1:02:05 »: a duration that is seen moving. */
export function clock(ms: number): string {
  const s = Math.floor(ms / 1000);
  const two = (n: number) => String(n).padStart(2, "0");
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}
