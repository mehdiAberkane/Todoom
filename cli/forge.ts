// gh and glab, launched by the todoom command (TOD-288) as the application does it
// (reviews.rs): found by their full path, without a shell, with fixed arguments, for the
// hosts and repositories allowed on this computer only, and without a token meant for
// another host. The errors are the application's codes (reviewError in reviews.ts).
import { spawn } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { ciArgs, type CiAsk } from "../src/lib/ciArgs";
import { reviewArgs } from "../src/lib/reviewArgs";
import { DEFAULT_FORGE_HOSTS } from "../src/lib/reviews";
import { appConfigPath } from "./store";

type Tool = "gh" | "glab";

/** The answers given in the application: true allowed, false refused, absent never asked. */
export interface ForgeAccess {
  hosts: Record<string, boolean>;
  repos: Record<string, boolean>;
}

const answers = (value: unknown): Record<string, boolean> =>
  value && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter((e): e is [string, boolean] => typeof e[1] === "boolean")) : {};

/** What the application of this computer may read. Without the application, nothing. */
export function forgeAccess(config = appConfigPath()): ForgeAccess {
  try {
    const { forge_hosts, forge_repos } = JSON.parse(readFileSync(config, "utf8"));
    return { hosts: answers(forge_hosts), repos: answers(forge_repos) };
  } catch {
    return { hosts: {}, repos: {} };
  }
}

/** Token and host variables a tool would use whatever the host asked (token_vars_to_drop in Rust). */
export function varsToDrop(tool: Tool, host: string): string[] {
  if (tool === "gh") return ["GH_ENTERPRISE_TOKEN", "GITHUB_ENTERPRISE_TOKEN", "GH_HOST", ...(host === "github.com" ? [] : ["GH_TOKEN", "GITHUB_TOKEN"])];
  return ["GITLAB_HOST", "GL_HOST", "GITLAB_URI", "GITLAB_API_HOST", ...(host === "gitlab.com" ? [] : ["GITLAB_TOKEN", "GITLAB_ACCESS_TOKEN", "OAUTH_TOKEN", "CI_JOB_TOKEN"])];
}

/** Where the tool is: in an absolute folder of PATH, else where its installer puts it. Never the current folder. */
export function findTool(tool: Tool, env = process.env): string | null {
  const exe = process.platform === "win32" ? `${tool}.exe` : tool;
  const dirs = (env.PATH ?? env.Path ?? "").split(delimiter).filter((d) => isAbsolute(d));
  if (process.platform === "win32") {
    for (const base of [env.ProgramFiles, env.LOCALAPPDATA]) if (base) dirs.push(join(base, "GitHub CLI"), join(base, "Programs", tool), join(base, "Programs", "GitHub CLI"));
  } else dirs.push("/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", join(homedir(), ".local/bin"));
  for (const dir of dirs) {
    const path = join(dir, exe);
    try {
      if (statSync(path).isFile()) return path;
    } catch {
      /* not there */
    }
  }
  return null;
}

/** The code for what the tool wrote on failure (review_error in Rust). */
export function toolError(tool: Tool, stderr: string): string {
  const lower = stderr.toLowerCase();
  if (["auth login", "not logged", "401", "unauthorized", "invalid token", "token is expired"].some((w) => lower.includes(w))) return `auth:${tool}`;
  if (["could not resolve", "404", "not found"].some((w) => lower.includes(w))) return "notfound";
  const line = stderr.split("\n").map((l) => l.trim()).find(Boolean) ?? "?";
  return `failed:${line.slice(0, 200)}`;
}

/** The code when the forge was asked too much, with the seconds it says to wait (its headers, on GitLab); else null (limit_error in Rust). */
export function limitError(tool: Tool, stderr: string, stdout: string): string | null {
  if (!/http 429|rate limit|too many requests/i.test(stderr)) return null;
  const headers = stdout.startsWith("HTTP/") ? stdout.split(/\r?\n\r?\n/)[0] : "";
  return `limited:${tool}:${/^retry-after:[ \t]*(\d{1,6})[ \t]*\r?$/im.exec(headers)?.[1] ?? ""}`;
}

const TIMEOUT_MS = 25_000;
const MAX_OUTPUT = 8 * 1024 * 1024;

function run(tool: Tool, host: string, args: string[]): Promise<string> {
  const program = findTool(tool);
  if (!program) return Promise.reject(new Error(`missing:${tool}`));
  const drop = varsToDrop(tool, host);
  // Windows doesn't mind the case of a variable's name.
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !drop.includes(name.toUpperCase())));
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
      timeout: TIMEOUT_MS,
      env: { ...env, NO_COLOR: "1", GH_PROMPT_DISABLED: "1", GLAB_NO_PROMPT: "1", GH_PAGER: "", PAGER: "" },
    });
    const out: Buffer[] = [];
    let size = 0;
    let err = "";
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_OUTPUT) out.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (err.length < 100_000) err += chunk.toString("utf8");
    });
    child.on("error", (e) => reject(new Error(`failed:${e.message}`)));
    child.on("close", (code, signal) => {
      if (signal) reject(new Error(`failed:${tool} timeout`));
      else if (code !== 0) reject(new Error(limitError(tool, err, Buffer.concat(out).toString("utf8")) ?? toolError(tool, err)));
      else if (size > MAX_OUTPUT) reject(new Error(`failed:${tool} output too long`));
      else resolve(Buffer.concat(out).toString("utf8"));
    });
  });
}

/** Why a repository may not be read here, as forge_host_allowed and repo_allowed say it; null when it may. */
export function refusalOf(forge: string, host: string, path: string, { hosts, repos }: ForgeAccess): string | null {
  const h = host.toLowerCase();
  if (forge === "github" && h !== "github.com") return "badrepo";
  if (!DEFAULT_FORGE_HOSTS.includes(h) && hosts[h] !== true) return `${hosts[h] === false ? "refused" : "unapproved"}:${h}`;
  const repo = `${h}/${path.toLowerCase()}`;
  const choice = repos[`${forge}:${repo}`];
  return choice === true ? null : `${choice === false ? "refusedrepo" : "unapprovedrepo"}:${repo}`;
}

/** Asks the CI of a repository, once it is allowed here. */
export async function readCi(forge: string, host: string, path: string, what: CiAsk, id?: string): Promise<string> {
  const command = ciArgs(forge, host, path, what, id ?? null);
  if (!command) throw new Error("badrepo");
  const refused = refusalOf(forge, host, path, forgeAccess());
  if (refused) throw new Error(refused);
  return run(command.tool, host.toLowerCase(), command.args);
}

/** Asks the pull/merge requests of a repository, once it is allowed here (TOD-293). */
export async function readReviews(forge: string, host: string, path: string): Promise<string> {
  const command = reviewArgs(forge, host, path);
  if (!command) throw new Error("badrepo");
  const refused = refusalOf(forge, host, path, forgeAccess());
  if (refused) throw new Error(refused);
  return run(command.tool, host.toLowerCase(), command.args);
}
