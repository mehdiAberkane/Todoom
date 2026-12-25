// Reads the CI of the repositories while the « CI/CD » page is shown (TOD-285): often
// where something runs, slowly elsewhere, never when the page is hidden. What was read
// is kept while Todoom runs, so the page opens on it.
import { backend, type Backend } from "./backend";
import { isGoing, parseJobs, parseRuns, type CiJobs, type CiRun } from "./ci";
import { AT_ONCE, eachAtOnce } from "./reviewCache";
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
}

export const jobsKey = (repo: Repo, run: Pick<CiRun, "id">) => `${repoKey(repo)}#${run.id}`;

const isLimited = (error: ReviewError | null) => error?.code === "failed" && /rate limit|too many requests|\b429\b/i.test(error.message);

/** When a repository is to be asked again. */
export function nextCiLook(read: CiRead | undefined): number {
  if (!read) return 0;
  if (isLimited(read.error)) return read.at + CI_LIMITED_MS;
  return read.at + (!read.error && read.runs.some((r) => isGoing(r.status)) ? CI_FAST_MS : CI_SLOW_MS);
}

type Source = Pick<Backend, "readCi">;

export class CiWatch {
  state: CiState = { repos: {}, jobs: {} };
  private listeners = new Set<() => void>();
  private looking: Promise<void> | null = null;

  constructor(private from: Source = backend) {}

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
      const runs = parseRuns(repo.forge, await this.from.readCi(repo.forge, repo.host, repo.path), repo.host);
      // Those that have just finished once more: their last job ended since.
      const before = new Set(this.state.repos[key]?.runs.filter((r) => isGoing(r.status)).map((r) => r.id));
      const wanted = runs.filter((r) => isGoing(r.status) || before.has(r.id)).slice(0, MAX_GOING);
      // The jobs before the runs: a line never shows without its progress.
      for (const run of wanted) await this.readJobs(repo, run).catch(() => {});
      this.change({ repos: { ...this.state.repos, [key]: { at: Date.now(), runs, error: null } } });
    } catch (e) {
      const runs = this.state.repos[key]?.runs ?? [];
      this.change({ repos: { ...this.state.repos, [key]: { at: Date.now(), runs, error: reviewError(e) } } });
    }
  }

  /** The jobs of a run, asked now. */
  async readJobs(repo: Repo, run: Pick<CiRun, "id">): Promise<CiJobs> {
    const jobs = parseJobs(repo.forge, await this.from.readCi(repo.forge, repo.host, repo.path, run.id), repo.host);
    this.change({ jobs: { ...this.state.jobs, [jobsKey(repo, run)]: jobs } });
    return jobs;
  }
}

/** The one of the page. */
export const ciWatch = new CiWatch();
