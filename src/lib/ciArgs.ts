// What gh or glab is asked for the CI of a repository (TOD-285), for the todoom command.
// The application asks the same in Rust (ci_args in reviews.rs): ciArgs.cases.json holds
// both to the same words.
import QUERIES from "./ciQueries.json";

/** Its latest runs, the jobs of a run (`id`; on GitLab of up to JOBS_AT_ONCE, separated by commas), or the successful runs of a workflow (`id`, GitHub only: a GitLab project has one CI), or the branches whose pull/merge request is open or over, or what a run waits an approval for (`id`, GitHub only). */
export type CiAsk = "runs" | "jobs" | "past" | "branches" | "approvals";

const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/;
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;

/**
 * Runs whose jobs GitLab gives in one question (TOD-307): it counts the questions, and refuses
 * one too heavy (250 points at most, and each run is 43).
 */
export const JOBS_AT_ONCE = 5;

/** The runs are in the text itself: only digits get there (see isId). */
const gitlabJobs = (ids: string[]) => `query($path: ID!) { project(fullPath: $path) { ${ids.map((id, i) => `r${i}: pipeline(iid: "${id}") { ...Jobs }`).join(" ")} } } ${QUERIES.gitlabJobs}`;

const isId = (id: string) => /^\d{1,20}$/.test(id);

/** A host and a path of plain names, never an option nor "..". */
export const isPlainRepo = (host: string, path: string) => HOST.test(host) && path.split("/").every((p) => SEGMENT.test(p));

/** The tool and its arguments. Null when a name isn't a plain one. */
export function ciArgs(forge: string, host: string, path: string, what: string, id: string | null = null): { tool: "gh" | "glab"; args: string[] } | null {
  const parts = path.split("/");
  const ids = id?.split(",") ?? [];
  if (!isPlainRepo(host, path) || !ids.every(isId) || ids.length > (forge === "gitlab" && what === "jobs" ? JOBS_AT_ONCE : 1)) return null;
  const start = ["api", "--hostname", host];
  if (forge === "github" && parts.length === 2) {
    if (what === "branches") return { tool: "gh", args: [...start, "graphql", "-f", `query=${QUERIES.githubBranches}`, "-f", `owner=${parts[0]}`, "-f", `name=${parts[1]}`] };
    const page =
      what === "runs"
        ? "runs?per_page=30"
        : what === "jobs" && id !== null
          ? `runs/${id}/jobs?per_page=100`
          : what === "past" && id !== null
            ? `workflows/${id}/runs?status=success&per_page=20`
            : what === "approvals" && id !== null
              ? `runs/${id}/pending_deployments`
              : null;
    return page === null ? null : { tool: "gh", args: [...start, `repos/${path}/actions/${page}`] };
  }
  if (forge === "gitlab" && parts.length >= 2 && parts.length <= 20) {
    const query = what === "runs" ? QUERIES.gitlabRuns : what === "past" ? QUERIES.gitlabPast : what === "branches" ? QUERIES.gitlabBranches : what === "jobs" && ids.length ? gitlabJobs(ids) : null;
    return query === null ? null : { tool: "glab", args: ["api", "--include", "--hostname", host, "graphql", "-f", `query=${query}`, "-f", `path=${path}`] };
  }
  return null;
}
