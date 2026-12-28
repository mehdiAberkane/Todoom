// What the « CI/CD » page shows, as data (TOD-288), for the todoom command and the MCP
// server: the same runs, times and causes, worked out by the same functions.
import { causeOf, elapsed, finishedRuns, isFinished, isGoing, progressOf, settledFailures, standingFailures, type CiJob, type CiJobs, type CiRun } from "./ci";
import { machineIds, machineName, namedMachines, ranOn, waitsFor, type NamedMachine } from "./ciMachines";
import { forecast, jobKey, jobLate, type Forecast } from "./ciPast";
import { jobsKey, type CiState } from "./ciWatch";
import { reviewErrorText } from "./reviewErrorText";
import type { WatchedRepo } from "./reviewWatch";
import type { MachineName } from "../types";

const seconds = (ms: number | null | undefined) => (ms === null || ms === undefined ? null : Math.round(ms / 1000));

function runReport(w: WatchedRepo, run: CiRun, now: number, jobs: CiJobs | undefined, machines: NamedMachine[]) {
  return {
    board: w.board.name,
    repo: `${w.repo.host}/${w.repo.path}`,
    id: run.id,
    name: run.name,
    number: run.number,
    status: run.status,
    ref: run.ref,
    review: run.review,
    commit: run.commit,
    title: run.title,
    url: run.url,
    startedAt: run.status === "waiting" ? null : run.startedAt,
    seconds: seconds(elapsed(run, now)),
    // Known once its jobs were read.
    ...(jobs ? { machines: [...new Set(machineIds(jobs).map((id) => machineName(id, machines)))] } : {}),
  };
}

function jobReport(job: CiJob, usual: Forecast | null, now: number, allSteps: boolean, machines: NamedMachine[]) {
  const known = usual?.jobs[jobKey(job)];
  const from = job.queuedAt ? Date.parse(job.queuedAt) : null;
  // For a machine: over once started, still going when ready and not started.
  const wait = from === null || (!job.startedAt && job.status !== "waiting" && job.status !== "approval" && !job.noMachine) ? null : Math.max(0, Date.parse(job.startedAt ?? job.finishedAt ?? new Date(now).toISOString()) - from);
  return {
    name: job.name,
    ...(job.stage ? { stage: job.stage } : {}),
    status: job.status,
    ...(job.machine ? { machine: machineName(job.machine.id, machines) } : waitsFor(job) ? { waitsForMachine: waitsFor(job) } : {}),
    ...(job.optional ? { allowedToFail: true } : {}),
    ...(job.noMachine ? { noMachine: true } : {}),
    seconds: seconds(elapsed(job, now)),
    waitSeconds: seconds(wait),
    ...(known ? { usualSeconds: seconds(known.ms) } : {}),
    ...(jobLate(job, known, now) ? { late: true } : {}),
    url: job.url,
    ...(job.steps.length && (allSteps || job.status === "running" || job.status === "failure")
      ? {
          steps: job.steps.map((s) => ({
            name: s.name,
            status: s.status,
            seconds: seconds(elapsed(s, now)),
            ...(known?.steps[s.name] && !isFinished(s.status) ? { usualSeconds: seconds(known.steps[s.name]) } : {}),
          })),
        }
      : {}),
  };
}

/**
 * One run with its jobs; under way, also what it has left and what is still to come.
 * Without `allSteps`, only the jobs at work or broken give their steps, as the page unfolds them.
 */
export function runDetail(w: WatchedRepo, run: CiRun, state: CiState, now: number, allSteps = true, names: readonly MachineName[] = []) {
  const machines = namedMachines(Object.values(state.jobs), names);
  const jobs = state.jobs[jobsKey(w.repo, run)];
  if (!jobs) return { ...runReport(w, run, now, jobs, machines), jobs: null };
  const usual = isGoing(run.status) ? forecast(run, jobs, state.past[w.key] ?? [], now, w.repo.forge === "gitlab") : null;
  const progress = progressOf(jobs);
  return {
    ...runReport(w, run, now, jobs, machines),
    jobsDone: progress.done,
    jobsTotal: progress.total + (usual?.coming.length ?? 0),
    ...(jobs.jobs.some((j) => j.status === "approval") ? { approval: { environments: jobs.approval?.environments ?? [], byThisUser: jobs.approval?.mine ?? null } } : {}),
    ...(isGoing(run.status)
      ? {
          now: progress.now,
          waitingForAMachine: progress.queued,
          // Null: no successful run of this CI to compare with.
          leftSeconds: seconds(usual?.left),
          usualSeconds: seconds(usual?.usual),
          ...(usual?.atLeast ? { leftIsAtLeast: true } : {}),
          ...(usual?.late ? { late: true } : {}),
        }
      : run.status === "approval" ? {} : { finishedAt: run.finishedAt, ...(run.status === "failure" ? { cause: causeOf(jobs) } : {}) }),
    jobs: jobs.jobs.map((j) => jobReport(j, usual, now, allSteps, machines)),
    ...(usual?.coming.length ? { coming: usual.coming.map((j) => ({ name: j.name, usualSeconds: seconds(usual.jobs[jobKey(j)]?.ms) })) } : {}),
  };
}

/** The failures to look at, of these repositories: their jobs say what broke. */
export const failuresOf = (watched: WatchedRepo[], state: CiState, now: number) =>
  watched.flatMap((w) => standingFailures(state.repos[w.key]?.runs ?? [], now, state.branches[w.key]).map((run) => ({ w, run })));

/** The finished runs besides the failures to look at and those settled, latest first. */
export function restOf(watched: WatchedRepo[], state: CiState, now: number) {
  const first = new Set(failuresOf(watched, state, now).map(({ w, run }) => jobsKey(w.repo, run)));
  const settled = new Set(watched.flatMap((w) => [...settledFailures(state.repos[w.key]?.runs ?? [], state.branches[w.key])].map((id) => jobsKey(w.repo, { id }))));
  const rest = watched
    .flatMap((w) => finishedRuns(state.repos[w.key]?.runs ?? []).map((run) => ({ w, run })))
    .filter(({ w, run }) => !first.has(jobsKey(w.repo, run)) && !settled.has(jobsKey(w.repo, run)))
    .sort((a, b) => (b.run.finishedAt ?? "").localeCompare(a.run.finishedAt ?? ""));
  return { rest, settled };
}

/** The page as data. `limit`: finished runs given, besides the failures to look at; the failures settled since are only counted. `machine`: only the runs with a job on it, among those whose jobs were read. */
export function ciReport(watched: WatchedRepo[], state: CiState, now: number, limit: number, names: readonly MachineName[] = [], machine?: NamedMachine) {
  const machines = namedMachines(Object.values(state.jobs), names);
  const jobsOf = ({ w, run }: { w: WatchedRepo; run: CiRun }) => state.jobs[jobsKey(w.repo, run)];
  const here = (x: { w: WatchedRepo; run: CiRun }) => !machine || ranOn(jobsOf(x), machine);
  const all = watched.flatMap((w) => (state.repos[w.key]?.runs ?? []).map((run) => ({ w, run }))).filter(here);
  const failures = failuresOf(watched, state, now).filter(here);
  const { rest, settled } = restOf(watched, state, now);
  return {
    running: all.filter(({ run }) => isGoing(run.status)).map(({ w, run }) => runDetail(w, run, state, now, false, names)),
    toApprove: all.filter(({ run }) => run.status === "approval").map(({ w, run }) => runDetail(w, run, state, now, false, names)),
    toFix: failures.map(({ w, run }) => {
      const jobs = state.jobs[jobsKey(w.repo, run)];
      return { ...runReport(w, run, now, jobs, machines), finishedAt: run.finishedAt, cause: jobs ? causeOf(jobs) : null };
    }),
    finished: rest.filter(here).slice(0, limit).map(({ w, run }) => ({ ...runReport(w, run, now, jobsOf({ w, run }), machines), finishedAt: run.finishedAt })),
    settledFailures: settled.size,
    machines: machines.map((m) => m.name),
    notRead: watched.flatMap((w) => {
      const error = state.repos[w.key]?.error;
      return error ? [{ board: w.board.name, repo: `${w.repo.host}/${w.repo.path}`, why: reviewErrorText(error) }] : [];
    }),
  };
}
