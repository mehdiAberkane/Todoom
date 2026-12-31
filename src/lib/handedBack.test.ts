import { describe, expect, it } from "vitest";
import type { CardComment, MergeRequestState } from "../types";
import type { Review } from "./reviews";
import { ciByUrl, ciOf, lastReport } from "./handedBack";

const said = (id: string, createdAt: string, agent?: string) => ({ id, createdAt, author: { host: "PC", agent }, text: "" }) as CardComment;
const pr = (url: string, state: MergeRequestState = "open") => ({ mergeRequest: { url, state } });

describe("what a review looks for first (TOD-330)", () => {
  it("is the agent's latest comment, not the user's", () => {
    expect(lastReport([said("a", "2", "Claude"), said("b", "3", "Codex"), said("mine", "9"), said("c", "1", "Claude")])?.id).toBe("b");
    expect(lastReport([said("mine", "9")])).toBeNull();
  });

  it("and the CI of its open PR", () => {
    const ci = ciByUrl({ x: [{ url: "https://github.com/a/b/pull/1", ci: "failure" } as Review], y: [{ url: "https://gitlab.com/g/p/-/merge_requests/2", ci: "running" } as Review] });
    expect(ciOf(pr("https://github.com/A/b/pull/1/"), ci)).toBe("failure");
    expect(ciOf(pr("https://gitlab.com/g/p/-/merge_requests/2"), ci)).toBe("running");
    expect(ciOf(pr("https://github.com/a/b/pull/1", "merged"), ci)).toBe("none");
    expect(ciOf(pr("https://github.com/a/b/pull/7"), ci)).toBe("none");
    expect(ciOf({ mergeRequest: null }, ci)).toBe("none");
  });
});
