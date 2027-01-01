// The open pull requests (GitHub) and merge requests (GitLab) of a board's
// repository, with their CI state, read through the gh and glab tools of the
// computer (see list_reviews on the Rust side). Here: which repository a
// board names, and what the tools' JSON says.

import type { Card } from "../types";

export type Forge = "github" | "gitlab";
export type CiState = "running" | "success" | "failure" | "none";

export interface Repo {
  forge: Forge;
  host: string;
  /** owner/repo on GitHub, group/…/project on GitLab. */
  path: string;
}

export interface Review {
  number: number;
  title: string;
  url: string;
  draft: boolean;
  branch: string;
  author: string;
  ci: CiState;
  updatedAt: string;
  /** When it was merged; absent while open. */
  mergedAt?: string;
  /** Opened by a robot (GitHub says so; on GitLab, guessed from the name). */
  bot?: boolean;
}

/**
 * The release under way, or the latest one: what the repository's latest tag set off
 * (its GitHub workflows, its GitLab pipeline). TOD-78.
 */
export interface Release {
  tag: string;
  state: "running" | "success" | "failure";
  /** The workflow run or pipeline; the release page once it is published. */
  url: string;
  startedAt: string;
  updatedAt: string;
}

/**
 * The CI of the default branch's latest commit: what runs there once a pull/merge
 * request is merged. It can fail where the PR was green (a new advisory, a cancelled
 * runner). TOD-110.
 */
export interface BranchCi {
  branch: string;
  /** The commit, short. */
  commit: string;
  state: "running" | "success" | "failure";
  /** The failed run, else the one under way, else the first one; the pipeline on GitLab. */
  url: string;
  startedAt: string;
  updatedAt: string;
}

/** Merged ones, and a finished release, are shown for a day. */
export const MERGED_WINDOW_MS = 24 * 60 * 60 * 1000;

const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/;
const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;

/**
 * The repository a board names, from what one copies: its web address
 * (https://github.com/owner/repo, https://gitlab.com/group/sub/project) or
 * its clone address (git@github.com:owner/repo.git). github.com is GitHub;
 * any other host is taken for a GitLab. The same rules as is_forge_path in Rust.
 */
export function parseRepo(text: string | undefined): Repo | null {
  const raw = (text ?? "").trim();
  if (!raw) return null;
  const m = raw.match(/^(?:https?:\/\/)?(?:[^@/\s]+@)?([^/:\s]+)[/:](.+)$/i);
  if (!m) return null;
  const host = m[1].toLowerCase();
  // GitLab's own pages (…/-/merge_requests) and a trailing .git or slash aren't part of the path.
  const path = m[2].split("/-/")[0].replace(/\.git$/i, "").replace(/\/+$/, "");
  const forge: Forge = host === "github.com" || host === "www.github.com" ? "github" : "gitlab";
  const parts = path.split("/");
  if (!HOST.test(host) || parts.some((p) => !SEGMENT.test(p))) return null;
  if (forge === "github" ? parts.length < 2 : parts.length < 2 || parts.length > 20) return null;
  // On GitHub, owner/repo then pages (…/pulls): only the first two count.
  return { forge, host: forge === "github" ? "github.com" : host, path: (forge === "github" ? parts.slice(0, 2) : parts).join("/") };
}

/**
 * The name a repository is known by (what was seen, the open ones of « Mon travail »):
 * GitHub and GitLab don't mind the case of a path, so two boards naming the same
 * repository differently share it, and it is read once.
 */
export const repoKey = (repo: Repo) => `${repo.forge}:${repo.host}/${repo.path}`.toLowerCase();

/** The repository's web page, for a link next to the list. */
export const repoUrl = (repo: Repo) => `https://${repo.host}/${repo.path}`;

interface GhCheck {
  __typename?: string;
  status?: string;
  conclusion?: string | null;
  state?: string;
}

/** GitHub: checks and statuses together. One failure wins, then anything still running. */
export function ciOfChecks(checks: GhCheck[] | null | undefined): CiState {
  if (!checks?.length) return "none";
  const states = checks.map((c) => {
    const value = (c.__typename === "StatusContext" ? c.state : c.status === "COMPLETED" ? c.conclusion : "PENDING") ?? "PENDING";
    return value.toUpperCase();
  });
  if (states.some((s) => ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"].includes(s))) return "failure";
  if (states.some((s) => !["SUCCESS", "NEUTRAL", "SKIPPED"].includes(s))) return "running";
  return "success";
}

/** GitLab: the status of the merge request's latest pipeline. */
export function ciOfPipeline(status: string | null | undefined): CiState {
  switch ((status ?? "").toUpperCase()) {
    case "SUCCESS":
      return "success";
    case "FAILED":
      return "failure";
    case "CREATED":
    case "WAITING_FOR_RESOURCE":
    case "WAITING_FOR_CALLBACK":
    case "PREPARING":
    case "PENDING":
    case "RUNNING":
    case "SCHEDULED":
      return "running";
    default:
      // No pipeline, canceled, skipped, manual: nothing to report.
      return "none";
  }
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** What one look at a repository brings: its open ones, its latest merged ones, its release. */
export interface ReviewSets {
  open: Review[];
  merged: Review[];
  /** The latest closed without merging (TOD-69). */
  closed: Review[];
  /** Null when the latest tag set nothing off (or there is no tag). */
  release: Release | null;
  /** Null when nothing ran on the default branch's latest commit, or it wasn't read. */
  main: BranchCi | null;
  /** The latest tag, whether or not it set anything off (TOD-337); left out without any. */
  latestTag?: GitTag;
}

/** A version's tag in Git, and when it was made ("" when the forge doesn't say). */
export interface GitTag {
  name: string;
  at: string;
}

/** GitHub: the latest tag, dated by the one who made it, else by its commit. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the tool's JSON, read field by field
function githubTag(found: any): { latestTag?: GitTag } {
  const tag = found?.tags?.nodes?.[0];
  const name = str(tag?.name);
  return name ? { latestTag: { name, at: str(tag.target?.tagger?.date) || str(tag.target?.committedDate) || str(tag.target?.target?.committedDate) } } : {};
}

/** GitLab gives no tag list here: that of the latest release, else the latest one that ran a pipeline. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the tool's JSON, read field by field
function gitlabTag(found: any): { latestTag?: GitTag } {
  const [release, pipeline] = [found?.releases?.nodes?.[0], found?.tags?.nodes?.[0]];
  const known = [
    { name: str(release?.tagName), at: str(release?.releasedAt) },
    { name: str(pipeline?.ref), at: str(pipeline?.createdAt) },
  ].filter((tag) => tag.name);
  const latestTag = known.sort((a, b) => b.at.localeCompare(a.at))[0];
  return latestTag ? { latestTag } : {};
}

/** The open and merged lists of a GraphQL answer ({ data: { <root>: { open, merged, tags, releases } } }). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the tool's JSON, read field by field
function graphqlSets(output: string, root: "repository" | "project"): { open: unknown[]; merged: unknown[]; closed: unknown[]; found: any } {
  const data = JSON.parse(output);
  if (data?.errors?.length) throw new Error(str(data.errors[0]?.message) || "GraphQL error");
  const found = data?.data?.[root];
  if (!found) throw new Error("notfound");
  const open: unknown = found.open?.nodes;
  const merged: unknown = found.merged?.nodes;
  if (!Array.isArray(open) || !Array.isArray(merged)) throw new Error("unexpected output");
  const closed: unknown = found.closed?.nodes;
  return { open, merged, closed: Array.isArray(closed) ? closed : [], found };
}

const FAILED = ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"];

/** The address of the tag's release page, when the forge has one. */
function releasePage(releases: unknown, tag: string, link: (node: Record<string, unknown>) => unknown): string {
  const nodes = (releases as { nodes?: unknown } | null | undefined)?.nodes;
  const node = Array.isArray(nodes) ? nodes.find((r) => r && typeof r === "object" && r.tagName === tag) : undefined;
  return node ? str(link(node)) : "";
}

/**
 * GitHub: the workflows the latest tag started (their check suites are on the tag's
 * name, not a branch). One failed: failure; one still going: running; else success,
 * linking to the release page when there is one.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the tool's JSON, read field by field
export function githubRelease(found: any): Release | null {
  const tag = found?.tags?.nodes?.[0];
  const name = str(tag?.name);
  // A lightweight tag points at the commit, an annotated one at a tag object first.
  const commit = tag?.target?.checkSuites ? tag.target : tag?.target?.target;
  const runs = runsOn(commit, name);
  if (!runs) return null;
  return {
    tag: name,
    state: runs.state,
    url: (runs.state === "success" && releasePage(found.releases, name, (r) => r.url)) || runs.url,
    startedAt: runs.startedAt,
    updatedAt: runs.updatedAt,
  };
}

/**
 * The workflows a commit started on `ref` (a tag or a branch: its check suites carry
 * that name), as one state: one failed, failure; one still going, running; else
 * success. Null when none ran there. Suites without a workflow run (an app's, or a
 * workflow that wasn't triggered) don't count.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the tool's JSON, read field by field
function runsOn(commit: any, ref: string): { state: BranchCi["state"]; url: string; startedAt: string; updatedAt: string } | null {
  const suites: unknown = commit?.checkSuites?.nodes;
  if (!ref || !Array.isArray(suites)) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
  const runs: any[] = suites.filter((s: any) => s?.branch?.name === ref && str(s?.workflowRun?.url));
  if (!runs.length) return null;
  const states = runs.map((s) => (s.status === "COMPLETED" ? str(s.conclusion).toUpperCase() : "RUNNING"));
  const failed = states.findIndex((s) => FAILED.includes(s));
  const going = states.indexOf("RUNNING");
  return {
    state: failed >= 0 ? "failure" : going >= 0 ? "running" : "success",
    url: str(runs[failed >= 0 ? failed : going >= 0 ? going : 0].workflowRun.url),
    startedAt: runs.map((s) => str(s.workflowRun.createdAt)).sort()[0],
    updatedAt: runs.map((s) => str(s.workflowRun.updatedAt)).sort().pop()!,
  };
}

/** GitHub: the workflows the default branch's latest commit started on it (TOD-110). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the tool's JSON, read field by field
export function githubBranchCi(found: any): BranchCi | null {
  const branch = str(found?.main?.name);
  const commit = found?.main?.target;
  const runs = runsOn(commit, branch);
  return runs && { branch, commit: str(commit?.oid).slice(0, 7), ...runs };
}

/**
 * GitLab: the latest pipeline of the default branch, among the latest branch pipelines
 * (TOD-110). A canceled or skipped one tells nothing.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the tool's JSON, read field by field
export function gitlabBranchCi(found: any, host: string): BranchCi | null {
  const branch = str(found?.repository?.rootRef);
  const nodes: unknown = found?.branches?.nodes;
  if (!branch || !Array.isArray(nodes)) return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- as above
  const p: any = nodes.find((n: any) => n?.ref === branch);
  const ci = ciOfPipeline(p?.status);
  if (!p || ci === "none") return null;
  const path = str(p.path);
  return {
    branch,
    commit: str(p.sha).slice(0, 7),
    state: ci,
    url: path.startsWith("/") ? `https://${host}${path}` : "",
    startedAt: str(p.createdAt),
    updatedAt: str(p.updatedAt),
  };
}

/** GitLab: the pipeline of the latest tag. A canceled or skipped one is no release. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the tool's JSON, read field by field
export function gitlabRelease(found: any, host: string): Release | null {
  const p = found?.tags?.nodes?.[0];
  const tag = str(p?.ref);
  const ci = ciOfPipeline(p?.status);
  if (!tag || ci === "none") return null;
  const path = str(p?.path);
  const page = ci === "success" ? releasePage(found.releases, tag, (r) => (r.links as { selfUrl?: unknown } | undefined)?.selfUrl) : "";
  return {
    tag,
    state: ci,
    url: page || (path.startsWith("/") ? `https://${host}${path}` : ""),
    startedAt: str(p?.createdAt),
    updatedAt: str(p?.updatedAt),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a node of the tool's JSON, read field by field
function githubReview(p: any): Review {
  const checks = p?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts?.nodes;
  return {
    number: Number(p?.number) || 0,
    title: str(p?.title),
    url: str(p?.url),
    draft: p?.isDraft === true,
    branch: str(p?.headRefName),
    author: str(p?.author?.login),
    ...(p?.author?.__typename === "Bot" ? { bot: true } : {}),
    ci: ciOfChecks(Array.isArray(checks) ? checks : []),
    updatedAt: str(p?.updatedAt),
    ...(str(p?.mergedAt) ? { mergedAt: str(p.mergedAt) } : {}),
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- a node of the tool's JSON, read field by field
function gitlabReview(m: any): Review {
  return {
    number: Number(m?.iid) || 0,
    title: str(m?.title),
    url: str(m?.webUrl),
    draft: m?.draft === true,
    branch: str(m?.sourceBranch),
    author: str(m?.author?.username),
    ci: ciOfPipeline(m?.headPipeline?.status),
    updatedAt: str(m?.updatedAt),
    ...(str(m?.mergedAt) ? { mergedAt: str(m.mergedAt) } : {}),
  };
}

/** gh api graphql: repository.open / merged / tags / releases (see reviewQueries.json). */
export function githubReviews(output: string): ReviewSets {
  const sets = graphqlSets(output, "repository");
  return { open: sets.open.map(githubReview), merged: sets.merged.map(githubReview), closed: sets.closed.map(githubReview), release: githubRelease(sets.found), main: githubBranchCi(sets.found), ...githubTag(sets.found) };
}

/** glab api graphql: project.open / merged / tags / releases (see reviewQueries.json). */
export function gitlabReviews(output: string, host = "gitlab.com"): ReviewSets {
  const sets = graphqlSets(output, "project");
  return { open: sets.open.map(gitlabReview), merged: sets.merged.map(gitlabReview), closed: sets.closed.map(gitlabReview), release: gitlabRelease(sets.found, host), main: gitlabBranchCi(sets.found, host), ...gitlabTag(sets.found) };
}

/**
 * The lists from a tool's output: the open ones newest first, and those merged
 * in the last 24 hours, latest first.
 */
export function parseReviews(forge: Forge, output: string, now = Date.now(), host?: string): ReviewSets {
  const sets = forge === "github" ? githubReviews(output) : gitlabReviews(output, host);
  return { open: sets.open.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)), merged: recentlyMerged(sets.merged, now), closed: sets.closed, release: sets.release, main: sets.main, ...(sets.latestTag ? { latestTag: sets.latestTag } : {}) };
}

/**
 * Opened by a robot: GitHub says so (Dependabot, Renovate, GitHub Apps); GitLab doesn't
 * in the query, so its bot users are known by their name (project_12_bot_…, renovate-bot).
 */
export const isBot = (review: Review) => review.bot === true || /bot\]?$|^(dependabot|renovate)|_bot_/i.test(review.author);

/** What asks first in the panel (TOD-207): a red CI, then one running, then those ready (green, or no CI); drafts last. */
const OPEN_RANK: Record<CiState, number> = { failure: 0, running: 1, success: 2, none: 2 };
const openRank = (r: Review) => (r.draft ? 3 : OPEN_RANK[r.ci]);

/**
 * The open ones of the panel (TOD-207): those of people and agents, and those of robots,
 * each by what they ask for first (see OPEN_RANK), then the latest change first.
 */
export function openSections(open: Review[]): { people: Review[]; robots: Review[] } {
  const sorted = [...open].sort((a, b) => openRank(a) - openRank(b) || b.updatedAt.localeCompare(a.updatedAt));
  return { people: sorted.filter((r) => !isBot(r)), robots: sorted.filter(isBot) };
}

/** A release worth showing: under way, or finished in the last 24 hours. */
export const shownRelease = (release: Release | null | undefined, now = Date.now()): Release | null =>
  release && (release.state === "running" || now - Date.parse(release.updatedAt) <= MERGED_WINDOW_MS) ? release : null;

/** The merged ones of the last 24 hours, latest first. */
export function recentlyMerged(list: Review[], now = Date.now()): Review[] {
  return list
    .filter((r) => r.mergedAt && now - Date.parse(r.mergedAt) <= MERGED_WINDOW_MS)
    .sort((a, b) => b.mergedAt!.localeCompare(a.mergedAt!));
}

/** The same web address, whatever the case or a trailing slash. */
export const sameUrl = (a: string, b: string) => a.replace(/\/+$/, "").toLowerCase() === b.replace(/\/+$/, "").toLowerCase();

/** The card a review belongs to: the one with its address, else the one on its branch. */
/**
 * The state a line of the PR/MR panel shows by its colour (TOD-117): a merged one is merged,
 * a draft shows none (it isn't asking for anything yet), else its CI.
 */
export type LineState = CiState | "merged";
export function reviewLineState(review: Pick<Review, "ci" | "draft" | "mergedAt">): LineState {
  if (review.mergedAt) return "merged";
  return review.draft ? "none" : review.ci;
}

export function cardOfReview(review: Review, cards: Card[]): Card | undefined {
  return (
    cards.find((c) => c.mergeRequest && sameUrl(c.mergeRequest.url, review.url)) ??
    (review.branch ? cards.find((c) => c.branch === review.branch) : undefined)
  );
}

export type ReviewError =
  | { code: "missing" | "auth"; tool: "gh" | "glab" }
  | { code: "unapproved" | "refused"; host: string }
  | { code: "unapprovedrepo" | "refusedrepo"; repo: string }
  /** Asked too much; `seconds`: how long the forge says to wait, when it does. */
  | { code: "limited"; tool: "gh" | "glab"; seconds: number | null }
  | { code: "notfound" | "badrepo" | "desktop" }
  | { code: "failed"; message: string };

/** The hosts each tool talks to by default; another one must be allowed on this computer (see forge_host_allowed in Rust). */
export const DEFAULT_FORGE_HOSTS = ["github.com", "gitlab.com"];

/** Whether the PR/MR of this repository may be read: its host is a default one, or allowed here. */
export const hostAllowed = (repo: Repo, choices: Record<string, boolean>) =>
  DEFAULT_FORGE_HOSTS.includes(repo.host) || choices[repo.host] === true;

/** The error code list_reviews returns, as something the interface can explain. */
export function reviewError(raw: unknown): ReviewError {
  const text = raw instanceof Error ? raw.message : String(raw);
  const [code, ...rest] = text.split(":");
  const detail = rest.join(":");
  if ((code === "missing" || code === "auth") && (detail === "gh" || detail === "glab")) return { code, tool: detail };
  const wait = code === "limited" && /^(gh|glab):(\d*)$/.exec(detail);
  if (wait) return { code: "limited", tool: wait[1] as "gh" | "glab", seconds: wait[2] ? Number(wait[2]) : null };
  if ((code === "unapproved" || code === "refused") && detail) return { code, host: detail };
  if ((code === "unapprovedrepo" || code === "refusedrepo") && detail) return { code, repo: detail };
  if (code === "notfound" || code === "badrepo" || code === "desktop") return { code };
  return { code: "failed", message: code === "failed" ? detail : text };
}
