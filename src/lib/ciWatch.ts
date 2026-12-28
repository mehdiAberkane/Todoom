// Reads the CI of the repositories (TOD-285), for the « CI/CD » page (ciLive.ts) and for
// the todoom command (cli/ci.ts): often where something runs, slowly elsewhere. What was
// read is kept, so the page opens on it.
import type { CiAsk } from "./ciArgs";
import { isGoing, isOpen, parseBranches, parseJobs, parseRuns, standingFailures, withApprovals, withJobs, workflowId, type CiBranches, type CiJobs, type CiRun } from "./ci";
import { keptPast, PAST_RUNS, pastOf, readPast, withPast, type PastByRepo, type PastRun } from "./ciPast";
import { AT_ONCE, eachAtOnce } from "./atOnce";
import { repoKey, reviewError, type Repo, type ReviewError } from "./reviews";

/** A repository with something under way. */
export const CI_FAST_MS = 15_000;
/** The others: a CI just started is seen within a minute. */
export const CI_SLOW_MS = 60_000;
/** The forge says it was asked too much: left alone for a while. */
export const CI_LIMITED_MS = 10 * 60_000;
/** Runs of one repository whose jobs are read at each look. */
export const MAX_GOING = 10;

export interface CiRead {
  /** When it was last asked. */
  at: number;
  runs: CiRun[];
  /** Why the last look failed; the runs are then those of the look before. */
  error: ReviewError | null;
}

/** What is known, by repoKey, and the jobs by jobsKey. A new object at each change. */
export interface CiState {
  repos: Record<string, CiRead>;
  jobs: Record<string, CiJobs>;
  /** The successful runs the usual times come from, by repoKey (ciPast.ts). */
  past: PastByRepo;
  /** Which branches are still worked on, by repoKey: asked only when a failure may be over. */
  branches: Record<string, CiBranches>;
}

export const jobsKey = (repo: Repo, run: Pick<CiRun, "id">) => `${repoKey(repo)}#${run.id}`;

const isLimited = (error: ReviewError | null) => error?.code === "failed" && /rate limit|too many requests|\b429\b/i.test(error.message);

/** When a repository is to be asked again. */
export function nextCiLook(read: CiRead | undefined): number {
  if (!read) return 0;
  if (isLimited(read.error)) return read.at + CI_LIMITED_MS;
  return read.at + (!read.error && read.runs.some((r) => isGoing(r.status)) ? CI_FAST_MS : CI_SLOW_MS);
}

/** Who asks gh and glab: the application (backend.ts) or the command (cli/forge.ts). */
export interface CiSource {
  readCi(forge: string, host: string, path: string, what: CiAsk, id?: string): Promise<string>;
}

/** Where the past runs are kept: on this computer, never in Drive. */
export interface PastStore {
  load: () => string | null;
  save: (text: string) => void;
}
/** Past runs that couldn't be read are asked again after this long. */
export const LEARN_AGAIN_MS = 5 * 60_000;

export class CiWatch {
  state: CiState;
  /** When the past of a CI was last asked, by repository and workflow; Infinity once known for the run under way. */
  private learned = new Map<string, number>();
  private listeners = new Set<() => void>();
  private looking: Promise<void> | null = null;

  constructor(
    private from: CiSource,
    private store: PastStore,
  ) {
    this.state = { repos: {}, jobs: {}, past: readPast(store.load()), branches: {} };
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  private change(next: Partial<CiState>) {
    this.state = { ...this.state, ...next };
    for (const listener of this.listeners) listener();
  }

  /** Asks the repositories whose time has come, or all of them. Asked twice at once, one look answers both. */
  look(repos: Repo[], all = false): Promise<void> {
    this.looking ??= eachAtOnce(
      repos.filter((r) => all || nextCiLook(this.state.repos[repoKey(r)]) <= Date.now()),
      AT_ONCE,
      (repo) => this.read(repo),
    ).finally(() => (this.looking = null));
    return this.looking;
  }

  private async read(repo: Repo) {
    const key = repoKey(repo);
    try {
      const runs = parseRuns(repo.forge, await this.from.readCi(repo.forge, repo.host, repo.path, "runs"), repo.host);
      // Those that have just finished once more: their last job ended since.
      const before = new Set(this.state.repos[key]?.runs.filter((r) => isOpen(r.status)).map((r) => r.id));
      const wanted = runs.filter((r) => isOpen(r.status) || before.has(r.id)).slice(0, MAX_GOING);
      // The jobs before the runs: a line never shows without its progress.
      for (const run of wanted) await this.readJobs(repo, run).catch(() => {});
      await this.readBranches(repo, runs);
      const shown = runs.map((r) => withJobs(r, this.state.jobs[jobsKey(repo, r)]));
      this.change({ repos: { ...this.state.repos, [key]: { at: Date.now(), runs: shown, error: null } } });
      // Just finished: its times are those of the next ones.
      this.keep(
        key,
        wanted.flatMap((run) => pastOf(run, this.state.jobs[jobsKey(repo, run)] ?? { jobs: [], total: 0 }) ?? []),
      );
      for (const run of wanted.filter((r) => isGoing(r.status))) await this.learn(repo, run, runs);
    } catch (e) {
      const runs = this.state.repos[key]?.runs ?? [];
      this.change({ repos: { ...this.state.repos, [key]: { at: Date.now(), runs, error: reviewError(e) } } });
    }
  }

  /** When the branches were last asked, by repository. */
  private branchesAt = new Map<string, number>();

  /** Which branches are over, when a failure is on another one than the default. Never fails: the failure is then shown. */
  private async readBranches(repo: Repo, runs: CiRun[]) {
    const key = repoKey(repo);
    const known = this.state.branches[key];
    if (!standingFailures(runs, Date.now(), known).some((r) => r.ref !== known?.base)) return;
    if (Date.now() - (this.branchesAt.get(key) ?? 0) < LEARN_AGAIN_MS) return;
    this.branchesAt.set(key, Date.now());
    try {
      const branches = parseBranches(repo.forge, await this.from.readCi(repo.forge, repo.host, repo.path, "branches"));
      this.change({ branches: { ...this.state.branches, [key]: branches } });
    } catch {
      /* see above */
    }
  }

  private keep(key: string, more: PastRun[]) {
    const news = more.filter((p) => p.jobs.length);
    if (!news.length) return;
    this.change({ past: { ...this.state.past, [key]: withPast(this.state.past[key] ?? [], news) } });
    this.store.save(keptPast(this.state.past));
  }

  /**
   * The last successful runs of a run's CI, for its usual times: among the latest runs,
   * else asked for (a release comes long after the one before). Only those never read:
   * a finished run doesn't change.
   */
  private async learn(repo: Repo, run: CiRun, latest: CiRun[]) {
    const key = repoKey(repo);
    const what = `${key} ${run.workflow} ${run.id}`;
    if ((this.learned.get(what) ?? 0) > Date.now()) return;
    this.learned.set(what, Date.now() + LEARN_AGAIN_MS);
    const good = (runs: CiRun[]) => runs.filter((r) => r.workflow === run.workflow && r.status === "success" && r.id !== run.id);
    try {
      let from = good(latest);
      if (from.length < PAST_RUNS && (this.state.past[key] ?? []).filter((p) => p.workflow === run.workflow).length < PAST_RUNS) {
        const answer = await this.from.readCi(repo.forge, repo.host, repo.path, "past", workflowId(run));
        from = good(parseRuns(repo.forge, answer, repo.host));
      }
      const have = new Set(this.state.past[key]?.map((p) => p.id));
      let found = 0;
      // A few more than needed: some say nothing (launched again in part).
      for (const old of from.slice(0, PAST_RUNS + 3)) {
        if (found >= PAST_RUNS) break;
        if (have.has(old.id)) {
          found++;
          continue;
        }
        const jobs = parseJobs(repo.forge, await this.from.readCi(repo.forge, repo.host, repo.path, "jobs", old.id), repo.host);
        const kept = pastOf(old, jobs);
        if (!kept) continue;
        found++;
        this.keep(key, [kept]);
      }
      this.learned.set(what, Infinity);
    } catch {
      // Offline, or asked too much: the page says there is no estimate, and this is tried again later.
    }
  }

  /** When the jobs of a finished run were last asked, and not had. */
  private missed = new Map<string, number>();

  /**
   * The jobs of finished runs, when they are to be shown: asked once, they no longer change.
   * One that couldn't be read is asked again later, or at once with `again`.
   */
  async showJobs(wanted: { repo: Repo; run: Pick<CiRun, "id"> }[], again = false): Promise<void> {
    const due = wanted.filter(({ repo, run }) => {
      const key = jobsKey(repo, run);
      return !this.state.jobs[key] && (again || (this.missed.get(key) ?? 0) <= Date.now());
    });
    for (const { repo, run } of due) this.missed.set(jobsKey(repo, run), Date.now() + LEARN_AGAIN_MS);
    await eachAtOnce(due, AT_ONCE, async ({ repo, run }) => {
      await this.readJobs(repo, run).catch(() => {});
    });
  }

  /** The jobs of a run, asked now. */
  async readJobs(repo: Repo, run: Pick<CiRun, "id">): Promise<CiJobs> {
    let jobs = parseJobs(repo.forge, await this.from.readCi(repo.forge, repo.host, repo.path, "jobs", run.id), repo.host);
    if (repo.forge === "github" && jobs.jobs.some((j) => j.status === "approval")) {
      try {
        jobs = withApprovals(jobs, await this.from.readCi(repo.forge, repo.host, repo.path, "approvals", run.id));
      } catch {
        // Not said for what: it still waits for an approval.
      }
    }
    this.change({ jobs: { ...this.state.jobs, [jobsKey(repo, run)]: jobs } });
    return jobs;
  }
}
