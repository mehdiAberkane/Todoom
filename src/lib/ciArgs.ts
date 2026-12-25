// What gh or glab is asked for the CI of a repository (TOD-285), for the todoom command.
// The application asks the same in Rust (ci_args in reviews.rs): ciArgs.cases.json holds
// both to the same words.
import QUERIES from "./ciQueries.json";

const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/;
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;

/** The tool and its arguments: the latest runs, or the jobs of `run`. Null when a name isn't a plain one. */
export function ciArgs(forge: string, host: string, path: string, run: string | null = null): { tool: "gh" | "glab"; args: string[] } | null {
  const parts = path.split("/");
  if (!HOST.test(host) || !parts.every((p) => SEGMENT.test(p)) || (run !== null && !/^\d{1,20}$/.test(run))) return null;
  const start = ["api", "--hostname", host];
  if (forge === "github" && parts.length === 2) {
    const page = run === null ? "runs?per_page=30" : `runs/${run}/jobs?per_page=100`;
    return { tool: "gh", args: [...start, `repos/${path}/actions/${page}`] };
  }
  if (forge === "gitlab" && parts.length >= 2 && parts.length <= 20) {
    const query = run === null ? QUERIES.gitlabRuns : QUERIES.gitlabJobs;
    return { tool: "glab", args: [...start, "graphql", "-f", `query=${query}`, "-f", `path=${path}`, ...(run === null ? [] : ["-f", `run=${run}`])] };
  }
  return null;
}
