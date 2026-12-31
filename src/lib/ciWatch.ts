// Reads the CI of the repositories (TOD-285), for the « CI/CD » page (ciLive.ts) and for
// the todoom command (cli/ci.ts): often where something runs, slowly elsewhere. What was
// read is kept, so the page opens on it.
import { JOBS_AT_ONCE, type CiAsk } from "./ciArgs";
import { githubJobs, gitlabJobs, isGoing, isOpen, parseBranches, parseRuns, standingFailures, withApprovals, withJobs, workflowId, type CiBranches, type CiJobs, type CiRun } from "./ci";
import { keptPast, PAST_RUNS, pastOf, readPast, withPast, type PastByRepo, type PastRun } from "./ciPast";
import { isLow, splitAnswer } from "./ciQuota";
import { AT_ONCE, eachAtOnce } from "./atOnce";
import { repoKey, reviewError, type Repo, type ReviewError } from "./reviews";

/** A repository with something under way. */
export const CI_FAST_MS = 15_000;
/** The others: a CI just started is seen within a minute. */
export const CI_SLOW_MS = 60_000;
/** The forge says it was asked too much, not for how long: GitHub counts by the hour, GitLab by the minute. */
export const CI_LIMITED_MS = { github: 10 * 60_000, gitlab: 60_000 };
/** Never left alone longer, whatever the forge says. */
const MAX_PAUSE_MS = 60 * 60_000;
/** Runs of one repository whose jobs are read at each look. */
export const MAX_GOING = 10;

export interface CiRead {
  /** When it was last asked. */
  at: number;
  runs: CiRun[];
  /** Why the last look failed; the runs are then those of the look before. */
  error: ReviewError | null;
}

/** A forge left alone until then (TOD-307): it refused, or its count is nearly used up. */
export interface CiPause {
  until: number;
  refused: boolean;
}

/** What is known, by repoKey, and the jobs by jobsKey. A new object at each change. */
export interface CiState {
  repos: Record<string, CiRead>;
  jobs: Record<string, CiJobs>;
  /** The successful runs the usual times come from, by repoKey (ciPast.ts). */
  past: PastByRepo;
  /** Which branches are still worked on, by repoKey: asked only when a failure may be over. */
  branches: Record<string, CiBranches>;
  /** By host: its repositories share one count, the account's. */
  paused: Record<string, CiPause>;
}

export const jobsKey = (repo: Repo, run: Pick<CiRun, "id">) => `${repoKey(repo)}#${run.id}`;

/** When a repository is to be asked again; `pause`: its host's. */
export function nextCiLook(read: CiRead | undefined, pause?: CiPause): number {
  const free = pause?.until ?? 0;
  // Refused: as soon as its host answers again.
  if (!read || read.error?.code === "limited") return free;
  return Math.max(free, read.at + (!read.error && read.runs.some((r) => isGoing(r.status)) ? CI_FAST_MS : CI_SLOW_MS));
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
    this.state = { repos: {}, jobs: {}, past: readPast(store.load()), branches: {}, paused: {} };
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
    // Asked by hand: the forge is tried even if it was left alone.
    if (all && !this.looking) this.change({ paused: {} });
    this.looking ??= eachAtOnce(
      repos.filter((r) => all || nextCiLook(this.state.repos[repoKey(r)], this.state.paused[r.host]) <= Date.now()),
      AT_ONCE,
      (repo) => this.read(repo),
    ).finally(() => (this.looking = null));
    return this.looking;
  }

  private isPaused = (repo: Repo) => (this.state.paused[repo.host]?.until ?? 0) > Date.now();

  private pause(repo: Repo, ms: number, refused: boolean) {
    const now = this.state.paused[repo.host];
    // An answer on its way when another was refused doesn't end the wait.
    if (!refused && now?.refused && this.isPaused(repo)) return;
    this.change({ paused: { ...this.state.paused, [repo.host]: { until: Date.now() + Math.min(ms, MAX_PAUSE_MS), refused } } });
  }

  /** Every question goes through here: none leaves while the forge refuses, and its count is kept in sight. */
  private async ask(repo: Repo, what: CiAsk, id?: string): Promise<string> {
    const pause = this.state.paused[repo.host];
    if (pause?.refused && this.isPaused(repo)) throw new Error(`limited:${repo.forge === "github" ? "gh" : "glab"}:${Math.ceil((pause.until - Date.now()) / 1000)}`);
    try {
      const { body, quota } = splitAnswer(await this.from.readCi(repo.forge, repo.host, repo.path, what, id));
      if (quota && isLow(quota)) this.pause(repo, quota.resetMs, false);
      return body;
    } catch (e) {
      const error = reviewError(e);
      // A second more: the forge rounds its own.
      if (error.code === "limited") this.pause(repo, error.seconds === null ? CI_LIMITED_MS[repo.forge] : (error.seconds + 1) * 1000, true);
      throw e;
    }
  }

  private async read(repo: Repo) {
    const key = repoKey(repo);
    try {
      const runs = parseRuns(repo.forge, await this.ask(repo, "runs"), repo.host);
      // Those that have just finished once more: their last job ended since.
      const before = new Set(this.state.repos[key]?.runs.filter((r) => isOpen(r.status)).map((r) => r.id));
      const wanted = runs.filter((r) => isOpen(r.status) || before.has(r.id)).slice(0, MAX_GOING);
      // The jobs before the runs: a line never shows without its progress.
      await this.readJobs(repo, wanted);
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
    if (this.isPaused(repo) || Date.now() - (this.branchesAt.get(key) ?? 0) < LEARN_AGAIN_MS) return;
    this.branchesAt.set(key, Date.now());
    try {
      const branches = parseBranches(repo.forge, await this.ask(repo, "branches"));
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
    if (this.isPaused(repo) || (this.learned.get(what) ?? 0) > Date.now()) return;
    this.learned.set(what, Date.now() + LEARN_AGAIN_MS);
    const good = (runs: CiRun[]) => runs.filter((r) => r.workflow === run.workflow && r.status === "success" && r.id !== run.id);
    try {
      let from = good(latest);
      if (from.length < PAST_RUNS && (this.state.past[key] ?? []).filter((p) => p.workflow === run.workflow).length < PAST_RUNS) {
        const answer = await this.ask(repo, "past", workflowId(run));
        from = good(parseRuns(repo.forge, answer, repo.host));
      }
      const have = new Set(this.state.past[key]?.map((p) => p.id));
      let found = 0;
      // A few more than needed: some say nothing (launched again in part).
      const old = from.slice(0, PAST_RUNS + 3);
      while (old.length && found < PAST_RUNS) {
        if (this.isPaused(repo)) throw new Error("paused");
        const next = old.splice(0, PAST_RUNS - found);
        const unread = next.filter((r) => !have.has(r.id));
        const jobs = await this.askJobs(repo, unread);
        const kept = unread.flatMap((r) => (jobs[r.id] && pastOf(r, jobs[r.id])) || []);
        this.keep(key, kept);
        if (unread.some((r) => !jobs[r.id])) throw new Error("not read");
        found += next.length - unread.length + kept.length;
      }
      this.learned.set(what, Infinity);
    } catch {
      // Offline, or asked too much: the page says there is no estimate, and this is tried again
      // later, or once the forge answers again.
      if (this.isPaused(repo)) this.learned.delete(what);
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
    const batches: { repo: Repo; runs: Pick<CiRun, "id">[] }[] = [];
    for (const { repo, run } of due) {
      const room = repo.forge === "gitlab" && batches.find((b) => repoKey(b.repo) === repoKey(repo) && b.runs.length < JOBS_AT_ONCE);
      if (room) room.runs.push(run);
      else batches.push({ repo, runs: [run] });
    }
    await eachAtOnce(batches, AT_ONCE, async ({ repo, runs }) => {
      if (again || !this.isPaused(repo)) await this.readJobs(repo, runs);
      // Not their fault: asked again as soon as the forge answers.
      if (this.isPaused(repo)) for (const run of runs) this.missed.delete(jobsKey(repo, run));
    });
  }

  /** The jobs of runs, asked now and kept. Those that couldn't be read keep the ones they had. */
  private async readJobs(repo: Repo, runs: Pick<CiRun, "id">[]) {
    const read = Object.entries(await this.askJobs(repo, runs));
    if (read.length) this.change({ jobs: { ...this.state.jobs, ...Object.fromEntries(read.map(([id, jobs]) => [jobsKey(repo, { id }), jobs])) } });
  }

  /** The jobs of runs, by run: together on GitLab (TOD-307), one by one on GitHub. Those that can't be read are left out. */
  private async askJobs(repo: Repo, runs: Pick<CiRun, "id">[]): Promise<Record<string, CiJobs>> {
    const ids = runs.map((r) => r.id);
    const out: Record<string, CiJobs> = {};
    if (repo.forge === "gitlab") {
      for (let i = 0; i < ids.length; i += JOBS_AT_ONCE)
        await this.ask(repo, "jobs", ids.slice(i, i + JOBS_AT_ONCE).join(",")).then((answer) => Object.assign(out, gitlabJobs(answer, repo.host))).catch(() => {});
      return out;
    }
    for (const id of ids) {
      try {
        const jobs = githubJobs(await this.ask(repo, "jobs", id));
        // Without that answer, it isn't said for what: it still waits for an approval.
        const approvals = jobs.jobs.some((j) => j.status === "approval") && (await this.ask(repo, "approvals", id).catch(() => null));
        out[id] = approvals ? withApprovals(jobs, approvals) : jobs;
      } catch {
        /* see above */
      }
    }
    return out;
  }
}
