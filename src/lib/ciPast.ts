// How long a CI usually takes, and what it has left (TOD-286): worked out from its last
// successful runs. Medians, not averages: one very slow run would bend an average.
//
// No forge says which job waits for which on both sides, so it is read in the last run:
// a job could start once those finished by then were. Jobs side by side then count once.
import { elapsed, isFinished, isGoing, type CiJob, type CiJobs, type CiRun } from "./ci";
import { median } from "./metrics";

/** The runs each duration is worked out from, per CI. */
export const PAST_RUNS = 5;
/** Steps shorter than this aren't kept: most of them, and they change nothing. */
const SHORT_STEP_MS = 2000;

/** One job of a finished run; times in ms since the run started. */
export interface PastJob {
  name: string;
  stage: string | null;
  /** When it could start: ready, or made by the forge. */
  ready: number;
  start: number;
  end: number;
  /** Its steps of 2 seconds or more, by name. */
  steps: Record<string, number>;
}

/** A successful run, as it is kept on this computer. */
export interface PastRun {
  id: string;
  workflow: string;
  ref: string;
  at: string;
  ms: number;
  jobs: PastJob[];
}

/** Dates of a run and of its jobs, a few seconds apart at most when they belong to one attempt. */
const SAME_ATTEMPT_MS = 10_000;

/**
 * What is kept of a run; null when it isn't a successful one, or its times are missing.
 * Neither one launched again in part: GitHub counts it from its last attempt, with the
 * jobs of the first one still there, so neither its length nor its order means anything.
 */
export function pastOf(run: CiRun, { jobs }: CiJobs): PastRun | null {
  if (run.status !== "success" || !run.startedAt || !run.finishedAt) return null;
  const from = Date.parse(run.startedAt);
  if (jobs.some((j) => j.startedAt && Date.parse(j.startedAt) < from - SAME_ATTEMPT_MS)) return null;
  const since = (date: string) => Math.max(0, Date.parse(date) - from);
  return {
    id: run.id,
    workflow: run.workflow,
    ref: run.ref,
    at: run.createdAt,
    ms: since(run.finishedAt),
    jobs: jobs.flatMap((j) => {
      // Skipped, or never started: it took nothing.
      if (!j.startedAt || !j.finishedAt) return [];
      const steps = j.steps.flatMap((s) => (s.startedAt && s.finishedAt ? [[s.name, Date.parse(s.finishedAt) - Date.parse(s.startedAt)] as const] : []));
      const start = since(j.startedAt);
      return [{ name: j.name, stage: j.stage, ready: Math.min(start, j.queuedAt ? since(j.queuedAt) : start), start, end: since(j.finishedAt), steps: Object.fromEntries(steps.filter(([, ms]) => ms >= SHORT_STEP_MS)) }];
    }),
  };
}

/** With one more run: the latest PAST_RUNS of each CI, newest first. */
export function withPast(past: readonly PastRun[], more: readonly PastRun[]): PastRun[] {
  const byId = new Map([...past, ...more].map((p) => [p.id, p]));
  const kept = new Map<string, number>();
  return [...byId.values()]
    .sort((a, b) => b.at.localeCompare(a.at))
    .filter((p) => {
      const n = (kept.get(p.workflow) ?? 0) + 1;
      kept.set(p.workflow, n);
      return n <= PAST_RUNS;
    });
}

const sameJob = (a: Pick<PastJob, "name" | "stage">, b: Pick<PastJob, "name" | "stage">) => a.name === b.name && a.stage === b.stage;
export const jobKey = (job: Pick<PastJob, "name" | "stage">) => `${job.stage ?? ""}/${job.name}`;

export interface UsualJob {
  /** The work alone. */
  ms: number;
  /** The wait for a machine before it. */
  wait: number;
  steps: Record<string, number>;
}

export interface Forecast {
  /** What this CI usually takes from start to end, the waits for a machine included. */
  usual: number;
  /** What should be left; null once the run has nothing more to do. */
  left: number;
  /** A job waits for a machine longer than usual: nobody knows until when, so `left` is the least. */
  atLeast: boolean;
  /** Clearly longer than usual. */
  late: boolean;
  /** By jobKey: what is usual for the jobs known. */
  jobs: Record<string, UsualJob>;
  /** Jobs of the last run the forge hasn't announced yet, in their order. */
  coming: PastJob[];
}

/** Clearly over: by a third, and by a minute at least. */
export const isLate = (ms: number, usual: number) => ms > Math.max(usual * 1.33, usual + 60_000);

/** GitHub makes a job once those it waits for are done: this long after, one still missing won't come. */
const MISSING_MS = 90_000;
/** Dates are cut to the second: a job may look ready just before the one it waited for ended. */
const SLACK_MS = 2000;

/**
 * What a run under way has left, from the past runs of its repository. Null without any
 * successful run of the same CI: nothing is made up. `announced`: the forge gives every
 * job from the start (GitLab), so none is to come beyond those.
 */
export function forecast(run: CiRun, jobs: CiJobs, past: readonly PastRun[], now: number, announced: boolean): Forecast | null {
  const same = past.filter((p) => p.workflow === run.workflow && p.id !== run.id);
  if (!same.length || !isGoing(run.status)) return null;
  // The last one on this branch looks most like it: others may leave jobs out.
  const model = same.find((p) => p.ref === run.ref) ?? same[0];

  const usual: Record<string, UsualJob> = {};
  const seen = same.flatMap((p) => p.jobs);
  for (const job of seen) {
    const key = jobKey(job);
    if (usual[key]) continue;
    const all = seen.filter((j) => sameJob(j, job));
    const names = new Set(all.flatMap((j) => Object.keys(j.steps)));
    usual[key] = {
      ms: median(all.map((j) => j.end - j.start))!,
      wait: median(all.map((j) => j.start - j.ready))!,
      steps: Object.fromEntries([...names].map((n) => [n, median(all.map((j) => j.steps[n] ?? 0))!])),
    };
  }

  const known = (of: Pick<PastJob, "name" | "stage">) => jobs.jobs.find((j) => sameJob(j, of));
  // Those a job of the model waited for: finished by the time it could start.
  const before = (job: PastJob) => (job.ready <= SLACK_MS ? [] : model.jobs.filter((j) => j !== job && j.end <= job.ready + SLACK_MS && j.start < job.ready));
  const coming = announced
    ? []
    : model.jobs.filter((j) => {
        if (known(j)) return false;
        const needs = before(j).map(known);
        // Something it waited for is still to end, or has just ended.
        return needs.length === 0 ? jobs.jobs.length === 0 : needs.some((n) => !n || !n.finishedAt || now - Date.parse(n.finishedAt) < MISSING_MS) && !needs.some((n) => n?.status === "failure" || n?.status === "canceled");
      });

  // When each job should end. `path`: a loop, which times cut to the second could make, stops there.
  const ends = new Map<string, number>();
  const endOf = (of: Pick<PastJob, "name" | "stage">, path: string[] = []): number => {
    const key = jobKey(of);
    const done = ends.get(key);
    if (done !== undefined) return done;
    if (path.includes(key)) return now;
    const job = known(of);
    const mine = usual[key] ?? { ms: 0, wait: 0 };
    let end: number;
    if (job && isFinished(job.status)) end = job.finishedAt ? Date.parse(job.finishedAt) : now;
    else if (job?.startedAt) end = Math.max(now, Date.parse(job.startedAt) + mine.ms);
    else {
      const like = model.jobs.find((j) => sameJob(j, of));
      const ready = job?.queuedAt ? Date.parse(job.queuedAt) : Math.max(now, ...(like ? before(like) : []).map((j) => endOf(j, [...path, key])));
      end = Math.max(now, ready + mine.wait) + mine.ms;
    }
    ends.set(key, end);
    return end;
  };
  const end = Math.max(now, ...jobs.jobs.map((j) => endOf(j)), ...coming.map((j) => endOf(j)));
  const atLeast = jobs.jobs.some((j) => {
    // Nobody knows when someone will approve.
    if (j.status === "approval") return true;
    const wait = usual[jobKey(j)]?.wait ?? 0;
    return j.status === "waiting" && !!j.queuedAt && isLate(now - Date.parse(j.queuedAt), wait);
  });
  const total = median(same.map((p) => p.ms))!;
  return { usual: total, left: end - now, atLeast, late: isLate(elapsed(run, now) ?? 0, total), jobs: usual, coming };
}

/** Whether a job is clearly longer than usual. */
export function jobLate(job: CiJob, usual: UsualJob | undefined, now: number): boolean {
  const ms = elapsed(job, now);
  return ms !== null && !!usual && isLate(ms, usual.ms);
}

// ---- Kept on this computer ------------------------------------------------------

/** By repository. Finished runs never change: read once, then never asked again. */
export type PastByRepo = Record<string, PastRun[]>;
/** Beyond this many characters, the repositories whose last run is the oldest are left out. */
const MAX_KEPT = 1_500_000;

/** What is written down, within its limit. */
export function keptPast(past: PastByRepo, max = MAX_KEPT): string {
  const newest = (runs: PastRun[]) => runs[0]?.at ?? "";
  const out: PastByRepo = {};
  let size = 2;
  for (const [repo, runs] of Object.entries(past).sort((a, b) => newest(b[1]).localeCompare(newest(a[1])))) {
    size += JSON.stringify(runs).length + repo.length + 4;
    if (size > max) break;
    out[repo] = runs;
  }
  return JSON.stringify(out);
}

/** What was written down, or nothing when it can't be read. */
export function readPast(text: string | null): PastByRepo {
  try {
    const data = JSON.parse(text ?? "{}");
    if (!data || typeof data !== "object" || Array.isArray(data)) return {};
    return Object.fromEntries(Object.entries(data).filter(([, runs]) => Array.isArray(runs) && runs.every((r) => r && typeof r.id === "string" && typeof r.ms === "number" && Array.isArray(r.jobs)))) as PastByRepo;
  } catch {
    return {};
  }
}
