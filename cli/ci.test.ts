import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { CiWatch } from "../src/lib/ciWatch";
import { setLang } from "../src/lib/i18n";
import type { Board } from "../src/types";
import { ciPage, pastFile } from "./ci";
import { findTool, forgeAccess, limitError, readCi, refusalOf, toolError, varsToDrop } from "./forge";

const dir = mkdtempSync(join(tmpdir(), "todoom-ci-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
setLang("fr");

const board = (name: string, repo?: string) => ({ id: name, name, key: name.toUpperCase(), columns: [], labels: [], repo, createdAt: "", updatedAt: "" }) as unknown as Board;
const at = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
const run = (id: number, status: string, conclusion: string | null, from: number, more = {}) => ({ id, name: "CI", workflow_id: 7, event: "push", run_number: id, head_branch: "main", status, conclusion, created_at: at(from), run_started_at: at(from), updated_at: at(from + 10), html_url: "https://github.com/o/r", ...more });
const job = (name: string, conclusion: string | null, from: number, to: number | null) => ({ id: 1, name, status: to === null ? "in_progress" : "completed", conclusion, created_at: at(from), started_at: at(from), completed_at: to === null ? null : at(to), steps: [{ name: "Tests", status: to === null ? "in_progress" : "completed", conclusion, started_at: at(from), completed_at: to === null ? null : at(to) }] });

const BOARDS = [board("a", "https://github.com/o/r"), board("b", "https://gitlab.com/g/p"), board("c", "https://git.example.org/g/p"), board("d")];
const access = { hosts: {}, repos: { "github:github.com/o/r": true, "gitlab:git.example.org/g/p": true } };

function watch() {
  const runs = [run(3, "in_progress", null, -4), run(2, "completed", "failure", -60, { head_branch: "feat" }), run(1, "completed", "success", -100)];
  const jobs: Record<string, unknown> = { 3: job("test", null, -4, null), 2: job("test", "failure", -60, -55), 1: job("test", "success", -100, -90) };
  const ask = vi.fn(async (_f: string, _h: string, _p: string, what: string, id?: string) => JSON.stringify(what === "jobs" ? { jobs: [jobs[id!]] } : { workflow_runs: what === "past" ? [runs[2]] : runs }));
  return { ask, watch: new CiWatch({ readCi: ask }, pastFile(join(dir, "past", "ci.json"))) };
}

describe("todoom ci (TOD-288)", () => {
  it("gives what the page shows, and asks only the repositories allowed", async () => {
    const { ask, watch: w } = watch();
    const page = (await ciPage(BOARDS, {}, w, access)) as Extract<Awaited<ReturnType<typeof ciPage>>, { running: unknown }>;
    expect(page.running).toMatchObject([{ board: "a", id: "3", jobsDone: 0, jobsTotal: 1, now: [{ job: "test", step: "Tests" }], usualSeconds: 600, jobs: [{ name: "test", steps: [{ name: "Tests" }] }] }]);
    expect(Math.abs((page.running[0] as { leftSeconds: number }).leftSeconds - 360)).toBeLessThan(5);
    expect(page.toFix).toMatchObject([{ id: "2", cause: { job: "test", step: "Tests" } }]);
    expect(page.finished.map((r) => r.id)).toEqual(["1"]);
    expect(page.notRead.map((r) => r.board)).toEqual(["b", "c"]);
    expect(page.notRead[0].why).toContain("Pas autorisé");
    expect(new Set(ask.mock.calls.map((c) => c[2]))).toEqual(new Set(["o/r"]));
    // The past is kept for the next command.
    expect(pastFile(join(dir, "past", "ci.json")).load()).toContain('"id":"1"');
  });

  it("names the machine of each job, and keeps only the runs of one (TOD-294)", async () => {
    const on = (name: string) => ({ labels: [], runner_name: name, runner_group_name: "Default" });
    const runs = [run(3, "in_progress", null, -4), run(2, "completed", "success", -60, { workflow_id: 8 }), run(1, "completed", "success", -100, { workflow_id: 9 })];
    const jobs: Record<string, unknown> = { 3: { ...job("test", null, -4, null), ...on("pc") }, 2: { ...job("mac", "success", -60, -55), ...on("mac") }, 1: { ...job("test", "success", -100, -90), ...on("pc") } };
    const ask = async (_f: string, _h: string, _p: string, what: string, id?: string) => JSON.stringify(what === "jobs" ? { jobs: [jobs[id!]] } : { workflow_runs: what === "past" ? [] : runs });
    const page = async (machine?: string) => (await ciPage(BOARDS, { machine }, new CiWatch({ readCi: ask }, pastFile(join(dir, "machines", "ci.json"))), access, [{ id: "github:pc", name: "Mon PC" }])) as Extract<Awaited<ReturnType<typeof ciPage>>, { running: unknown }>;
    expect((await page()).running).toMatchObject([{ machines: ["Mon PC"], jobs: [{ machine: "Mon PC" }] }]);
    const pc = await page("mon pc");
    expect([pc.running.length, pc.finished.map((r) => r.id), pc.machines]).toEqual([1, ["1"], ["mac", "Mon PC"]]);
    const mac = await page("mac");
    expect([mac.running.length, mac.finished.map((r) => r.id)]).toEqual([0, ["2"]]);
    await expect(page("nas")).rejects.toThrow("introuvable");
  });

  it("puts apart what waits for an approval (TOD-290)", async () => {
    const held = { ...job("publish", null, -30, null), status: "waiting", steps: [] };
    const ask = vi.fn(async (_f: string, _h: string, _p: string, what: string) => (what === "runs" ? JSON.stringify({ workflow_runs: [run(1, "waiting", null, -40)] }) : what === "jobs" ? JSON.stringify({ jobs: [held] }) : JSON.stringify([{ environment: { name: "release" }, reviewers: [{}], current_user_can_approve: true }])));
    const page = await ciPage(BOARDS, {}, new CiWatch({ readCi: ask }, pastFile(join(dir, "none", "ci.json"))), access);
    expect(page).toMatchObject({ running: [], toApprove: [{ id: "1", status: "approval", approval: { environments: ["release"], byThisUser: true }, jobs: [{ name: "publish", status: "approval", seconds: null }] }] });
    expect(page).not.toHaveProperty("toApprove.0.leftSeconds");
  });

  it("gives one run with its jobs, or says why not", async () => {
    const one = await ciPage(BOARDS, { run: "1" }, watch().watch, access);
    expect(one).toMatchObject({ id: "1", status: "success", seconds: 600, jobs: [{ name: "test", seconds: 600, steps: [{ name: "Tests" }] }] });
    await expect(ciPage(BOARDS, { run: "99" }, watch().watch, access)).rejects.toThrow("introuvable");
    await expect(ciPage(BOARDS, { board: BOARDS[3] }, watch().watch, access)).rejects.toThrow("pas de dépôt");
  });
});

describe("gh and glab launched by the command (TOD-288)", () => {
  it("follow the answers given in the application", () => {
    const file = join(dir, "config.json");
    writeFileSync(file, JSON.stringify({ data_dir: "x", forge_hosts: { "git.example.org": true }, forge_repos: { "github:github.com/o/r": true, "gitlab:gitlab.com/g/p": false, odd: "yes" } }));
    const given = forgeAccess(file);
    expect(refusalOf("github", "github.com", "O/R", given)).toBeNull();
    expect(refusalOf("gitlab", "gitlab.com", "g/p", given)).toBe("refusedrepo:gitlab.com/g/p");
    expect(refusalOf("gitlab", "git.example.org", "g/p", given)).toBe("unapprovedrepo:git.example.org/g/p");
    expect(refusalOf("gitlab", "evil.test", "g/p", given)).toBe("unapproved:evil.test");
    expect(refusalOf("github", "evil.test", "o/r", given)).toBe("badrepo");
    expect(given.repos).not.toHaveProperty("odd");
    // No application here, or no answer yet: nothing is allowed.
    expect(forgeAccess(join(dir, "none.json"))).toEqual({ hosts: {}, repos: {} });
    writeFileSync(file, JSON.stringify({ forge_repos: null }));
    expect(forgeAccess(file).repos).toEqual({});
  });

  it("never launch anything for a name that isn't a plain one", async () => {
    await expect(readCi("github", "github.com", "../x", "runs")).rejects.toThrow("badrepo");
    await expect(readCi("github", "github.com", "o/r", "jobs", "1/../2")).rejects.toThrow("badrepo");
  });

  it("drop the same variables as the application", () => {
    const rust = readFileSync("src-tauri/src/reviews.rs", "utf8");
    const body = rust.slice(rust.indexOf("fn token_vars_to_drop"), rust.indexOf("/// The command line for a forge"));
    const inRust = new Set([...body.matchAll(/"([A-Z_]{5,})"/g)].map((m) => m[1]));
    const here = new Set([...varsToDrop("gh", "x"), ...varsToDrop("glab", "x")]);
    expect(here).toEqual(inRust);
    expect(varsToDrop("gh", "github.com")).not.toContain("GH_TOKEN");
    expect(varsToDrop("glab", "gitlab.com")).not.toContain("GITLAB_TOKEN");
  });

  it("are found in the absolute folders of PATH only", () => {
    const exe = process.platform === "win32" ? "glab.exe" : "glab";
    mkdirSync(join(dir, "bin"));
    writeFileSync(join(dir, "bin", exe), "");
    expect(findTool("glab", { PATH: ["", ".", join(dir, "bin")].join(delimiter) })).toBe(join(dir, "bin", exe));
  });

  it("say what to do when they fail", () => {
    expect(toolError("gh", "To get started, please run: gh auth login")).toBe("auth:gh");
    expect(toolError("glab", "404 Not Found")).toBe("notfound");
    expect(toolError("gh", "\n boom \nmore")).toBe("failed:boom");
    const refused = "HTTP/1.1 429 Too Many Requests\nRatelimit-Remaining: 0\r\nRetry-After: 42\r\n\r\nRetry-After: 7\n";
    expect(limitError("glab", "glab: HTTP 429\n", refused)).toBe("limited:glab:42");
    expect(limitError("glab", "glab: HTTP 429\n", "Retry later\n")).toBe("limited:glab:");
    expect(limitError("gh", "gh: API rate limit exceeded (HTTP 403)", "")).toBe("limited:gh:");
    expect(limitError("glab", "glab: HTTP 500", refused)).toBeNull();
  });
});
