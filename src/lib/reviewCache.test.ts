import { describe, expect, it, vi } from "vitest";
import { eachAtOnce, FRESH_MS, lastReviewRead, onReviewRead, readReviews } from "./reviewCache";
import { parseRepo, repoKey } from "./reviews";
import { dueLooks, PR_WATCH_FAST_MS, PR_WATCH_SLOW_MS } from "./reviewWatch";

const answer = JSON.stringify({ data: { repository: { open: { nodes: [{ number: 1, title: "PR", url: "https://github.com/o/r/pull/1", updatedAt: "2026-12-21T08:00:00Z" }] }, merged: { nodes: [] }, closed: { nodes: [] } } } });
const repo = (name: string) => parseRepo(`https://github.com/o/${name}`)!;

describe("one answer per repository, shared (TOD-251)", () => {
  it("asks nothing again when the panel opens on a repository read less than a minute ago", async () => {
    const listReviews = vi.fn(async () => answer);
    const first = await readReviews(repo("a"), 0, { listReviews });
    expect(first.sets?.open).toHaveLength(1);
    expect(await readReviews(repo("a"), FRESH_MS, { listReviews })).toBe(first);
    expect(listReviews).toHaveBeenCalledTimes(1);
    // On demand, or once older than that: asked.
    await readReviews(repo("a"), 0, { listReviews });
    expect(listReviews).toHaveBeenCalledTimes(2);
    vi.useFakeTimers({ now: Date.now() + FRESH_MS + 1 });
    await readReviews(repo("a"), FRESH_MS, { listReviews });
    vi.useRealTimers();
    expect(listReviews).toHaveBeenCalledTimes(3);
  });

  it("launches one tool for two that ask at once, and tells who listens", async () => {
    const listReviews = vi.fn(async () => answer);
    const heard: string[] = [];
    const stop = onReviewRead((key) => heard.push(key));
    const [x, y] = await Promise.all([readReviews(repo("b"), 0, { listReviews }), readReviews(repo("b"), 0, { listReviews })]);
    stop();
    expect(x).toBe(y);
    expect(listReviews).toHaveBeenCalledTimes(1);
    expect(heard).toEqual([repoKey(repo("b"))]);
    expect(lastReviewRead(repoKey(repo("b")))).toBe(x);
  });

  it("asks again after an error", async () => {
    const listReviews = vi.fn().mockRejectedValueOnce("missing:gh").mockResolvedValue(answer);
    expect((await readReviews(repo("c"), FRESH_MS, { listReviews })).error).toEqual({ code: "missing", tool: "gh" });
    expect((await readReviews(repo("c"), FRESH_MS, { listReviews })).sets?.open).toHaveLength(1);
  });

  it("runs four at a time, and all of them", async () => {
    let now = 0;
    let most = 0;
    const done: number[] = [];
    await eachAtOnce([...Array(11).keys()], 4, async (i) => {
      most = Math.max(most, ++now);
      await new Promise((r) => setTimeout(r, i % 3));
      now--;
      done.push(i);
    });
    expect(most).toBe(4);
    expect(done.sort((a, b) => a - b)).toEqual([...Array(11).keys()]);
    await eachAtOnce([], 4, async () => expect.unreachable());
  });
});

describe("a pace of its own for each repository (TOD-251)", () => {
  const now = 1_000_000;
  it("looks at those whose time has come, and at a new one", () => {
    const next = { quiet: now + PR_WATCH_SLOW_MS, busy: now + PR_WATCH_FAST_MS };
    expect(dueLooks(["quiet", "busy", "new"], next, now)).toEqual(["new"]);
    expect(dueLooks(["quiet", "busy"], next, now + PR_WATCH_FAST_MS)).toEqual(["busy"]);
    // Close enough: done in the same pass.
    expect(dueLooks(["quiet", "busy"], next, now + PR_WATCH_SLOW_MS - 10_000)).toEqual(["quiet", "busy"]);
  });
});
