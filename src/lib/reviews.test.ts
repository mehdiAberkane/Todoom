import { describe, expect, it } from "vitest";
import type { Card } from "../types";
import { cardOfReview, ciOfChecks, ciOfPipeline, githubReviews, gitlabReviews, openSections, parseRepo, parseReviews, recentlyMerged, repoKey, reviewError, reviewLineState, shownRelease } from "./reviews";

describe("the repository of a board", () => {
  it("is read from the address one copies, web or clone", () => {
    const todoom = { forge: "github", host: "github.com", path: "mehdiAberkane/Todoom" };
    expect(parseRepo("https://github.com/mehdiAberkane/Todoom")).toEqual(todoom);
    expect(parseRepo("git@github.com:mehdiAberkane/Todoom.git")).toEqual(todoom);
    expect(parseRepo(" github.com/mehdiAberkane/Todoom/pulls ")).toEqual(todoom);
    expect(parseRepo("https://gitlab.com/g/sub/project/-/merge_requests")).toEqual({ forge: "gitlab", host: "gitlab.com", path: "g/sub/project" });
    expect(parseRepo("https://git.example.fr/team/app.git")).toEqual({ forge: "gitlab", host: "git.example.fr", path: "team/app" });
  });

  it("refuses what isn't a plain repository", () => {
    for (const bad of ["", "github.com/owner", "https://github.com/../x", "https://github.com/-x/y", "https://github.com/a b/c", "file:///etc/passwd", "gitlab.com/single"]) {
      expect(parseRepo(bad), bad).toBeNull();
    }
  });
});

describe("the CI state", () => {
  it("on GitHub: one failure wins, then what still runs", () => {
    const ok = { __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" };
    expect(ciOfChecks([])).toBe("none");
    expect(ciOfChecks([ok, { __typename: "CheckRun", status: "COMPLETED", conclusion: "SKIPPED" }])).toBe("success");
    expect(ciOfChecks([ok, { __typename: "CheckRun", status: "IN_PROGRESS", conclusion: null }])).toBe("running");
    expect(ciOfChecks([ok, { __typename: "StatusContext", state: "PENDING" }])).toBe("running");
    expect(ciOfChecks([{ __typename: "CheckRun", status: "IN_PROGRESS" }, { __typename: "CheckRun", status: "COMPLETED", conclusion: "FAILURE" }])).toBe("failure");
  });

  it("on GitLab: the latest pipeline", () => {
    expect(ciOfPipeline("SUCCESS")).toBe("success");
    expect(ciOfPipeline("FAILED")).toBe("failure");
    expect(ciOfPipeline("RUNNING")).toBe("running");
    expect(ciOfPipeline(null)).toBe("none");
    expect(ciOfPipeline("CANCELED")).toBe("none");
  });
});

describe("what the tools return", () => {
  // As gh api graphql answers reviewQueries.json (shape taken from a real answer).
  const pr = (number: number, patch: Record<string, unknown> = {}) => ({
    number,
    title: `PR ${number}`,
    url: `https://github.com/o/r/pull/${number}`,
    isDraft: false,
    headRefName: `b${number}`,
    updatedAt: "2026-11-22T12:00:00Z",
    mergedAt: null,
    author: { __typename: "User", login: "me" },
    commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ __typename: "CheckRun", status: "COMPLETED", conclusion: "SUCCESS" }] } } } }] },
    ...patch,
  });
  const github = (open: unknown[], merged: unknown[]) => JSON.stringify({ data: { repository: { open: { nodes: open }, merged: { nodes: merged } } } });

  it("reads gh api graphql: the open ones and the merged ones in one answer", () => {
    const bot = pr(5, {
      title: "Bump typescript",
      headRefName: "dependabot/npm/typescript",
      author: { __typename: "Bot", login: "dependabot" },
      commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ __typename: "CheckRun", status: "COMPLETED", conclusion: "FAILURE" }] } } } }] },
    });
    const sets = githubReviews(github([bot, pr(6, { commits: { nodes: [{ commit: { statusCheckRollup: null } }] } })], [pr(4, { mergedAt: "2026-11-22T11:00:00Z" })]));
    expect(sets.open).toEqual([
      { number: 5, title: "Bump typescript", url: "https://github.com/o/r/pull/5", draft: false, branch: "dependabot/npm/typescript", author: "dependabot", bot: true, ci: "failure", updatedAt: "2026-11-22T12:00:00Z" },
      { number: 6, title: "PR 6", url: "https://github.com/o/r/pull/6", draft: false, branch: "b6", author: "me", ci: "none", updatedAt: "2026-11-22T12:00:00Z" },
    ]);
    expect(sets.merged.map((r) => [r.number, r.mergedAt, r.ci])).toEqual([[4, "2026-11-22T11:00:00Z", "success"]]);
  });

  it("splits the open ones for the panel: people and agents, then robots, each by what they ask for first (TOD-207)", () => {
    const ci = (conclusion: string | null) => ({
      commits: { nodes: [{ commit: { statusCheckRollup: conclusion ? { contexts: { nodes: [{ __typename: "CheckRun", status: conclusion === "RUNNING" ? "IN_PROGRESS" : "COMPLETED", conclusion: conclusion === "RUNNING" ? null : conclusion }] } } : null } }] },
    });
    const robot = { author: { __typename: "Bot", login: "dependabot" } };
    const open = [
      pr(1, ci("SUCCESS")),
      pr(2, { ...ci("FAILURE"), isDraft: true }),
      pr(3, ci("RUNNING")),
      pr(4, { ...ci("FAILURE"), updatedAt: "2026-11-21T12:00:00Z" }),
      pr(5, ci("FAILURE")),
      pr(6, ci(null)),
      pr(7, { ...robot, ...ci("FAILURE") }),
      pr(8, { ...robot, ...ci("SUCCESS") }),
    ];
    const { people, robots } = openSections(githubReviews(github(open, [])).open);
    // Red first (latest change first), then running, then ready (green or no CI), the draft last.
    expect(people.map((r) => r.number)).toEqual([5, 4, 3, 1, 6, 2]);
    expect(robots.map((r) => r.number)).toEqual([7, 8]);
  });

  it("knows GitLab's robots by their name, GitLab not saying it in the answer (TOD-207)", () => {
    const mr = (iid: number, username: string) => ({ iid, title: `MR ${iid}`, webUrl: `https://gitlab.com/g/p/-/merge_requests/${iid}`, draft: false, sourceBranch: `b${iid}`, updatedAt: "2026-11-22T12:00:00Z", author: { username }, headPipeline: { status: "SUCCESS" } });
    const answer = JSON.stringify({ data: { project: { open: { nodes: [mr(1, "me"), mr(2, "project_12_bot_3f2a"), mr(3, "renovate-bot"), mr(4, "dependabot")] }, merged: { nodes: [] } } } });
    const { people, robots } = openSections(gitlabReviews(answer).open);
    expect(people.map((r) => r.number)).toEqual([1]);
    expect(robots.map((r) => r.number)).toEqual([2, 3, 4]);
  });

  // The latest tag and the check suites of its commit, as GitHub answered for v0.16.1:
  // the CI and CodeQL ran on main, the Release workflow on the tag.
  const suite = (branch: string, status: string, conclusion: string | null, run: string | null) => ({
    status,
    conclusion,
    branch: { name: branch },
    workflowRun: run && { url: `https://github.com/o/r/actions/runs/${run}`, createdAt: `2026-11-26T17:0${run.length}:00Z`, updatedAt: `2026-11-26T17:3${run.length}:00Z` },
  });
  const withTag = (suites: unknown[], annotated = false) => {
    const commit = { checkSuites: { nodes: suites } };
    return JSON.stringify({
      data: {
        repository: {
          open: { nodes: [] },
          merged: { nodes: [] },
          tags: { nodes: [{ name: "v0.16.1", target: annotated ? { target: commit } : commit }] },
          releases: { nodes: [{ tagName: "v0.16.1", url: "https://github.com/o/r/releases/tag/v0.16.1" }] },
        },
      },
    });
  };

  it("reads the release: the workflows the latest tag started, not those of the branch (TOD-78)", () => {
    const main = [suite("main", "QUEUED", null, null), suite("main", "COMPLETED", "FAILURE", "ci")];
    const running = githubReviews(withTag([...main, suite("v0.16.1", "IN_PROGRESS", null, "release")])).release;
    expect(running).toEqual({
      tag: "v0.16.1",
      state: "running",
      url: "https://github.com/o/r/actions/runs/release",
      startedAt: "2026-11-26T17:07:00Z",
      updatedAt: "2026-11-26T17:37:00Z",
    });
    // Done: its release page; an annotated tag reads the same.
    const done = githubReviews(withTag([...main, suite("v0.16.1", "COMPLETED", "SUCCESS", "release")], true)).release;
    expect(done).toMatchObject({ state: "success", url: "https://github.com/o/r/releases/tag/v0.16.1" });
    // One workflow failed among two: failed, linking to that run.
    const failed = githubReviews(withTag([suite("v0.16.1", "COMPLETED", "SUCCESS", "build"), suite("v0.16.1", "COMPLETED", "CANCELLED", "sign")])).release;
    expect(failed).toMatchObject({ state: "failure", url: "https://github.com/o/r/actions/runs/sign" });
    // A tag that started nothing, or no tag: no release.
    expect(githubReviews(withTag(main)).release).toBeNull();
    expect(githubReviews(github([], [])).release).toBeNull();
  });

  it("reads the main branch's CI: the workflows its latest commit started on it (TOD-110)", () => {
    const answer = (suites: unknown[], name = "main") =>
      JSON.stringify({ data: { repository: { open: { nodes: [] }, merged: { nodes: [] }, main: { name, target: { oid: "c07a0d2f00", checkSuites: { nodes: suites } } } } } });
    // As GitHub answered for c07a0d2: an untriggered workflow, the CI, CodeQL, and the release on the tag.
    const done = [suite("main", "QUEUED", null, null), suite("main", "COMPLETED", "SUCCESS", "ci"), suite("main", "COMPLETED", "SUCCESS", "codeql"), suite("v0.19.2", "COMPLETED", "FAILURE", "release")];
    expect(githubReviews(answer(done)).main).toEqual({
      branch: "main",
      commit: "c07a0d2",
      state: "success",
      url: "https://github.com/o/r/actions/runs/ci",
      startedAt: "2026-11-26T17:02:00Z",
      updatedAt: "2026-11-26T17:36:00Z",
    });
    // One running, or one failed (a cancelled runner counts): that run.
    expect(githubReviews(answer([...done, suite("main", "IN_PROGRESS", null, "macos")])).main).toMatchObject({ state: "running", url: "https://github.com/o/r/actions/runs/macos" });
    expect(githubReviews(answer([...done, suite("main", "COMPLETED", "CANCELLED", "macos")])).main).toMatchObject({ state: "failure", url: "https://github.com/o/r/actions/runs/macos" });
    // Another default branch's name is followed.
    expect(githubReviews(answer([suite("trunk", "COMPLETED", "SUCCESS", "ci")], "trunk")).main).toMatchObject({ branch: "trunk", state: "success" });
    // Nothing ran on it, or an older answer without it: nothing.
    expect(githubReviews(answer([suite("main", "QUEUED", null, null)])).main).toBeNull();
    expect(githubReviews(github([], [])).main).toBeNull();
  });

  it("reads the main branch's CI on GitLab: its latest pipeline among the branches' (TOD-110)", () => {
    const pipeline = (ref: string, status: string, id: number) => ({ ref, sha: `${id}abcdef0123`, status, path: `/g/p/-/pipelines/${id}`, createdAt: "2026-12-01T10:00:00Z", updatedAt: "2026-12-01T10:20:00Z" });
    const project = (nodes: unknown[], rootRef = "main") =>
      JSON.stringify({ data: { project: { open: { nodes: [] }, merged: { nodes: [] }, repository: { rootRef }, branches: { nodes } } } });
    const latest = [pipeline("feature", "FAILED", 3), pipeline("main", "RUNNING", 2), pipeline("main", "SUCCESS", 1)];
    expect(gitlabReviews(project(latest), "git.example.fr").main).toEqual({
      branch: "main",
      commit: "2abcdef",
      state: "running",
      url: "https://git.example.fr/g/p/-/pipelines/2",
      startedAt: "2026-12-01T10:00:00Z",
      updatedAt: "2026-12-01T10:20:00Z",
    });
    expect(gitlabReviews(project([pipeline("main", "FAILED", 4)])).main).toMatchObject({ state: "failure", url: "https://gitlab.com/g/p/-/pipelines/4" });
    // Cancelled, none for the default branch, or an older answer: nothing.
    expect(gitlabReviews(project([pipeline("main", "CANCELED", 5)])).main).toBeNull();
    expect(gitlabReviews(project([pipeline("feature", "FAILED", 3)])).main).toBeNull();
    expect(gitlabReviews(project(latest, "")).main).toBeNull();
  });

  it("reads the release on GitLab: the latest tag's pipeline, its page once done", () => {
    const project = (status: string, releases: unknown[] = []) =>
      JSON.stringify({
        data: {
          project: {
            open: { nodes: [] },
            merged: { nodes: [] },
            tags: { nodes: [{ ref: "v19.4.5", status, path: "/g/p/-/pipelines/31", createdAt: "2026-11-24T09:56:35Z", updatedAt: "2026-11-25T02:06:49Z" }] },
            releases: { nodes: releases },
          },
        },
      });
    expect(gitlabReviews(project("RUNNING"), "git.example.fr").release).toEqual({
      tag: "v19.4.5",
      state: "running",
      url: "https://git.example.fr/g/p/-/pipelines/31",
      startedAt: "2026-11-24T09:56:35Z",
      updatedAt: "2026-11-25T02:06:49Z",
    });
    const page = [{ tagName: "v19.4.5", links: { selfUrl: "https://gitlab.com/g/p/-/releases/v19.4.5" } }];
    expect(gitlabReviews(project("SUCCESS", page)).release?.url).toBe("https://gitlab.com/g/p/-/releases/v19.4.5");
    expect(gitlabReviews(project("FAILED", page)).release).toMatchObject({ state: "failure", url: "https://gitlab.com/g/p/-/pipelines/31" });
    expect(gitlabReviews(project("CANCELED")).release).toBeNull();
  });

  it("shows a release while it is built, and for a day once finished", () => {
    const r = { tag: "v1", url: "u", startedAt: "2026-11-25T10:00:00Z", updatedAt: "2026-11-25T10:30:00Z" };
    const now = Date.parse("2026-11-26T12:00:00Z");
    expect(shownRelease({ ...r, state: "running" }, now)).not.toBeNull();
    expect(shownRelease({ ...r, state: "success" }, Date.parse("2026-11-25T20:00:00Z"))).not.toBeNull();
    expect(shownRelease({ ...r, state: "success" }, now)).toBeNull();
    expect(shownRelease(null, now)).toBeNull();
  });

  it("reads the ones closed without merging, none when the answer has no such list (TOD-69)", () => {
    const out = JSON.parse(github([], []));
    out.data.repository.closed = { nodes: [pr(8)] };
    expect(githubReviews(JSON.stringify(out)).closed.map((r) => r.number)).toEqual([8]);
    expect(githubReviews(github([], [])).closed).toEqual([]);
  });

  it("says when the repository isn't there, or GraphQL refused", () => {
    expect(() => githubReviews(JSON.stringify({ data: { repository: null } }))).toThrow("notfound");
    expect(() => githubReviews(JSON.stringify({ errors: [{ message: "Bad credentials" }] }))).toThrow("Bad credentials");
    expect(() => githubReviews("[]")).toThrow();
  });

  it("reads glab api graphql, and says when the project isn't there", () => {
    const mr = (iid: string, patch: Record<string, unknown>) => ({ iid, title: `MR ${iid}`, webUrl: `https://gitlab.com/g/p/-/merge_requests/${iid}`, draft: false, sourceBranch: `b${iid}`, updatedAt: "2026-11-22T10:00:00Z", mergedAt: null, author: { username: "me" }, headPipeline: null, ...patch });
    const out = JSON.stringify({
      data: {
        project: {
          open: { nodes: [mr("12", { draft: true, updatedAt: "2026-11-21T10:00:00Z", headPipeline: { status: "RUNNING" } }), mr("13", {})] },
          merged: { nodes: [mr("11", { mergedAt: "2026-11-22T09:00:00Z" })] },
        },
      },
    });
    const sets = parseReviews("gitlab", out, Date.parse("2026-11-22T14:00:00Z"));
    expect(sets.open.map((r) => [r.number, r.draft, r.ci])).toEqual([
      [13, false, "none"],
      [12, true, "running"],
    ]);
    expect(sets.merged.map((r) => r.number)).toEqual([11]);
    expect(() => gitlabReviews(JSON.stringify({ data: { project: null } }))).toThrow("notfound");
  });
});

describe("merged ones", () => {
  it("keeps those merged in the last 24 hours, latest first", () => {
    const merged = (number: number, at: string) => ({ number, title: "m", url: `u${number}`, headRefName: "x", mergedAt: at, updatedAt: at });
    const out = JSON.stringify({
      data: { repository: { open: { nodes: [] }, merged: { nodes: [merged(30, "2026-11-22T12:40:15Z"), merged(20, "2026-11-20T10:00:00Z"), merged(31, "2026-11-22T12:59:45Z")] } } },
    });
    const now = Date.parse("2026-11-22T14:00:00Z");
    expect(parseReviews("github", out, now).merged.map((r) => r.number)).toEqual([31, 30]);
    expect(recentlyMerged(githubReviews(out).merged, now).map((r) => r.number)).toEqual([31, 30]);
    expect(githubReviews(JSON.stringify({ data: { repository: { open: { nodes: [{ number: 1, title: "o" }] }, merged: { nodes: [] } } } })).open[0].mergedAt).toBeUndefined();
  });
});

describe("the colour of a line (TOD-117)", () => {
  it("is the CI of an open one, none for a draft, merged for a merged one", () => {
    expect(reviewLineState({ ci: "failure", draft: false })).toBe("failure");
    expect(reviewLineState({ ci: "running", draft: false })).toBe("running");
    expect(reviewLineState({ ci: "success", draft: false })).toBe("success");
    expect(reviewLineState({ ci: "none", draft: false })).toBe("none");
    // A draft isn't asking for anything yet: no colour, even with a red CI (its icon still says so).
    expect(reviewLineState({ ci: "failure", draft: true })).toBe("none");
    expect(reviewLineState({ ci: "success", draft: false, mergedAt: "2026-12-01T14:02:00Z" })).toBe("merged");
  });
});

describe("the name of a repository", () => {
  it("doesn't depend on the case, so two boards naming it differently share it", () => {
    expect(repoKey(parseRepo("https://github.com/mehdiAberkane/Todoom")!)).toBe(repoKey(parseRepo("github.com/mehdiaberkane/todoom")!));
  });
});

describe("the link with the cards", () => {
  const card = (id: string, patch: Partial<Card>) => ({ id, branch: null, mergeRequest: null, ...patch }) as Card;
  const review = { number: 5, title: "", url: "https://github.com/o/r/pull/5", draft: false, branch: "feature/x", author: "", ci: "none" as const, updatedAt: "" };

  it("finds the card with the review's address, else the one on its branch", () => {
    const byUrl = card("a", { mergeRequest: { url: "https://github.com/o/r/pull/5/", state: "open" } });
    const byBranch = card("b", { branch: "feature/x" });
    expect(cardOfReview(review, [byBranch, byUrl])?.id).toBe("a");
    expect(cardOfReview(review, [byBranch])?.id).toBe("b");
    expect(cardOfReview(review, [card("c", {})])).toBeUndefined();
  });
});

describe("errors", () => {
  it("turns the command's codes into what to explain", () => {
    expect(reviewError("missing:glab")).toEqual({ code: "missing", tool: "glab" });
    expect(reviewError("auth:gh")).toEqual({ code: "auth", tool: "gh" });
    expect(reviewError("notfound")).toEqual({ code: "notfound" });
    expect(reviewError("unapproved:evil.test")).toEqual({ code: "unapproved", host: "evil.test" });
    expect(reviewError(new Error("refused:evil.test"))).toEqual({ code: "refused", host: "evil.test" });
    expect(reviewError("failed:boom: really")).toEqual({ code: "failed", message: "boom: really" });
    expect(reviewError(new Error("weird"))).toEqual({ code: "failed", message: "weird" });
  });
});
