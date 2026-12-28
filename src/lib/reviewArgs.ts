// What gh or glab is asked for the pull/merge requests of a repository (TOD-293), for the
// todoom MCP server. The application asks the same in Rust (review_args in reviews.rs):
// both read reviewQueries.json, and reviewArgs.cases.json holds them to the same words.
import { isPlainRepo } from "./ciArgs";
import QUERIES from "./reviewQueries.json";

/** The tool and its arguments: one question for the open ones, the latest merged and closed ones. Null when a name isn't a plain one. */
export function reviewArgs(forge: string, host: string, path: string): { tool: "gh" | "glab"; args: string[] } | null {
  if (!isPlainRepo(host, path)) return null;
  const parts = path.split("/");
  const start = (query: string) => ["api", "graphql", "--hostname", host, "-f", `query=${query}`];
  // The repository goes in variables, never in the query's text.
  if (forge === "github" && parts.length === 2) return { tool: "gh", args: [...start(QUERIES.github), "-f", `owner=${parts[0]}`, "-f", `name=${parts[1]}`] };
  if (forge === "gitlab" && parts.length >= 2 && parts.length <= 20) return { tool: "glab", args: [...start(QUERIES.gitlab), "-f", `path=${path}`] };
  return null;
}
