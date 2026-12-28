import { describe, expect, it, vi } from "vitest";
import { setLang } from "../src/lib/i18n";
import { reviewArgs } from "../src/lib/reviewArgs";
import cases from "../src/lib/reviewArgs.cases.json";
import QUERIES from "../src/lib/reviewQueries.json";
import type { Board, Card } from "../src/types";
import { MAX_OPEN, openReviews } from "./reviews";

setLang("fr");
const board = (name: string, repo?: string, more = {}) => ({ id: name, name, key: name.toUpperCase(), columns: [], labels: [], repo, createdAt: "", updatedAt: "", ...more }) as unknown as Board;
const card = (number: number, more: Partial<Card>) => ({ id: `c${number}`, number, title: "x", ...more }) as unknown as Card;
const pr = (number: number, more = {}) => ({ number, title: `PR ${number}`, url: `https://github.com/o/r/pull/${number}`, isDraft: false, headRefName: `b${number}`, updatedAt: `2026-12-28T10:0${number % 10}:00Z`, author: { __typename: "User", login: "ana" }, ...more });
const check = (conclusion: string) => ({ commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: [{ __typename: "CheckRun", status: "COMPLETED", conclusion }] } } } }] } });
const github = (...open: unknown[]) => JSON.stringify({ data: { repository: { open: { nodes: open }, merged: { nodes: [pr(90, { mergedAt: new Date().toISOString() })] } } } });
const mr = (iid: number, more = {}) => ({ iid: String(iid), title: `MR ${iid}`, webUrl: `https://gitlab.com/g/p/-/merge_requests/${iid}`, draft: false, sourceBranch: `m${iid}`, updatedAt: "2026-12-28T09:00:00Z", author: { username: "ana" }, headPipeline: { status: "RUNNING" }, ...more });
const gitlab = (...open: unknown[]) => JSON.stringify({ data: { project: { open: { nodes: open }, merged: { nodes: [] } } } });

const BOARDS = [board("a", "https://github.com/o/r"), board("twin", "https://github.com/O/R"), board("b", "https://gitlab.com/g/p"), board("closed", "https://github.com/o/closed"), board("own", "https://git.example.org/g/p"), board("none")];
const access = { hosts: {}, repos: { "github:github.com/o/r": true, "gitlab:gitlab.com/g/p": true, "gitlab:git.example.org/g/p": true, "github:github.com/o/closed": false } };

describe("open_reviews (TOD-293)", () => {
  it("asks what the application asks", () => {
    for (const c of cases) {
      const got = reviewArgs(c.forge, c.host, c.path);
      const want = c.args?.map((a) => (a.startsWith("query=@") ? `query=${QUERIES[a.slice(7) as keyof typeof QUERIES]}` : a)) ?? null;
      expect([got?.tool ?? null, got?.args ?? null], JSON.stringify(c)).toEqual([c.tool, want]);
    }
  });

  it("gives the open ones of people, then of robots, with their card, only from the repositories allowed", async () => {
    const read = vi.fn(async (forge: string) =>
      forge === "github"
        ? github(pr(1, check("SUCCESS")), pr(2, check("FAILURE")), pr(3, { isDraft: true }), pr(4, { author: { __typename: "Bot", login: "dependabot" } }))
        : gitlab(mr(7), mr(8, { author: { username: "project_12_bot_x" } })),
    );
    const cards = (b: Board) => (b.name === "a" ? [card(5, { branch: "b1" })] : b.name === "twin" ? [card(6, { mergeRequest: { url: "https://github.com/o/r/pull/2/", state: "open" } })] : []);
    const page = await openReviews({ boards: BOARDS, cards }, read, access);
    // The red one first, then what runs, then the ready ones, the drafts last.
    expect(page.people.map((r) => [r.repo, r.number, r.ci, r.draft, r.card])).toEqual([
      ["github.com/o/r", 2, "failure", false, "TWIN-6"],
      ["gitlab.com/g/p", 7, "running", false, null],
      ["github.com/o/r", 1, "success", false, "A-5"],
      ["github.com/o/r", 3, "none", true, null],
    ]);
    expect(page.robots.map((r) => [r.board, r.number])).toEqual([["b", 8], ["a", 4]]);
    // A server of one's own needs its host allowed too; the same repository is asked once.
    expect(page.notRead.map((r) => r.board)).toEqual(["closed", "own"]);
    expect(page.notRead[0].why).toContain("Pas autorisé");
    expect(read.mock.calls).toEqual([["github", "github.com", "o/r"], ["gitlab", "gitlab.com", "g/p"]]);
    expect(page).not.toHaveProperty("onlyLatest50");
  });

  it("says what couldn't be read, and when there may be more", async () => {
    const read = async (forge: string) => {
      if (forge === "gitlab") throw new Error("auth:glab");
      return github(...Array.from({ length: MAX_OPEN }, (_, i) => pr(i + 1)));
    };
    const page = await openReviews({ boards: BOARDS, cards: () => [] }, read, access);
    expect(page.people).toHaveLength(MAX_OPEN);
    expect(page.onlyLatest50).toEqual(["github.com/o/r"]);
    expect(page.notRead.find((r) => r.board === "b")?.why).toContain("glab");
    const one = await openReviews({ boards: BOARDS, board: BOARDS[3], cards: () => [] }, read, access);
    expect(one).toMatchObject({ people: [], robots: [], notRead: [{ board: "closed" }] });
    await expect(openReviews({ boards: BOARDS, board: BOARDS[5], cards: () => [] }, read, access)).rejects.toThrow("pas de dépôt");
  });
});
