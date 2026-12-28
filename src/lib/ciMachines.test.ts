import { describe, expect, it } from "vitest";
import { parseJobs, type CiJobs } from "./ci";
import { gitlabMachine, githubMachine, machineIds, machineName, namedMachines, ranOn, renameMachine, waitsFor } from "./ciMachines";
import { setLang } from "./i18n";
import { settingsProblem } from "./validate";

setLang("fr");
const T = "2026-12-28T10:00:00Z";
const pc = (description: string, more = {}) => ({ runner: { id: "gid://gitlab/Ci::Runner/1", description, runnerType: "PROJECT_TYPE", ...more }, runnerManager: { systemId: "r_pc", platformName: "linux" } });
const mac = { runner: { id: "gid://gitlab/Ci::Runner/2", description: "mac-kansa", runnerType: "PROJECT_TYPE" }, runnerManager: { systemId: "s_mac", platformName: "darwin" } };
const gitlab = (...jobs: object[]): CiJobs =>
  parseJobs("gitlab", JSON.stringify({ data: { project: { pipeline: { stages: { nodes: [] }, jobs: { nodes: jobs.map((j, i) => ({ id: `x/${i + 1}`, name: `j${i}`, status: "SUCCESS", startedAt: T, finishedAt: T, ...j })) } } } } }), "gitlab.com");
const github = (...jobs: object[]): CiJobs => parseJobs("github", JSON.stringify({ jobs: jobs.map((j, i) => ({ id: i + 1, name: `j${i}`, status: "completed", conclusion: "success", started_at: T, completed_at: T, ...j })) }), "github.com");

describe("the machines that run the CI (TOD-294)", () => {
  it("makes one machine of all the runners of a computer", () => {
    const runs = [gitlab(pc("pc-dojo"), pc("")), gitlab(pc("Pc main")), gitlab(mac)];
    const machines = namedMachines(runs, []);
    expect(machines).toEqual([
      { name: "Linux · Pc main, pc-dojo", ids: ["gitlab:r_pc"], renamed: false },
      { name: "macOS · mac-kansa", ids: ["gitlab:s_mac"], renamed: false },
    ]);
    expect(runs.map((r) => ranOn(r, machines[0]!))).toEqual([true, true, false]);
    expect(machineIds(runs[0])).toEqual(["gitlab:r_pc"]);
  });

  it("tells the forge's machines by their system: their name changes at each job", () => {
    const hosted = (n: number, label: string) => ({ labels: [label], runner_name: `GitHub Actions ${n}`, runner_group_name: "GitHub Actions" });
    const jobs = github(hosted(1, "ubuntu-latest"), hosted(2, "ubuntu-24.04"), hosted(3, "windows-latest"), { labels: ["self-hosted", "Linux"], runner_name: "atelier", runner_group_name: "Default" });
    expect(namedMachines([jobs], []).map((m) => m.name)).toEqual(["GitHub · Ubuntu", "GitHub · Windows", "Linux · atelier"]);
    expect(gitlabMachine(pc("saas", { runnerType: "INSTANCE_TYPE" }), "gitlab.com")).toMatchObject({ id: "gitlab-hosted:Linux", hosted: "GitLab" });
    // On a server of one's own, they are its owner's.
    expect(gitlabMachine(pc("atelier", { runnerType: "INSTANCE_TYPE" }), "git.example.org")).toMatchObject({ id: "gitlab:r_pc", name: "atelier" });
  });

  it("says what a job not taken yet asks for, and never makes up its machine", () => {
    const { jobs } = gitlab({ status: "PENDING", startedAt: null, finishedAt: null, tags: ["mac"], runner: null, runnerManager: null }, { runner: null, runnerManager: null });
    expect(jobs[0]!.machine).toBeUndefined();
    expect(waitsFor(jobs[0]!)).toBe("mac");
    // Started, on something the forge doesn't show.
    expect(namedMachines([{ jobs, total: 2 }], []).map((m) => m.name)).toEqual(["Machine inconnue"]);
    expect(waitsFor(jobs[1]!)).toBe("");
    // Only starts another pipeline: on no machine.
    expect(gitlab({ tags: null, runner: null, runnerManager: null }).jobs[0]!.machine).toBeUndefined();
    // GitHub: no runner, no machine, even with a start filled in early.
    const [queued] = github({ status: "queued", conclusion: null, labels: ["macos-latest"], runner_name: null }).jobs;
    expect([queued!.machine, waitsFor(queued!)]).toEqual([undefined, "macos-latest"]);
  });

  it("shows the name the user chose, the same one for two machines making one of them", () => {
    const runs = [gitlab(pc("pc-dojo")), gitlab(mac), github({ labels: [], runner_name: "PC-Main", runner_group_name: "Default" })];
    const names = renameMachine(renameMachine([], ["gitlab:r_pc"], " Mon PC "), ["github:PC-Main"], "Mon PC");
    const machines = namedMachines(runs, names);
    expect(machines[1]).toEqual({ name: "Mon PC", ids: ["gitlab:r_pc", "github:PC-Main"], renamed: true });
    expect(runs.map((r) => ranOn(r, machines[1]!))).toEqual([true, false, true]);
    expect(machineName("github:PC-Main", machines)).toBe("Mon PC");
    // Renamed together, then given back their detected names.
    expect(renameMachine(names, machines[1]!.ids, "Bureau")).toEqual([{ id: "gitlab:r_pc", name: "Bureau" }, { id: "github:PC-Main", name: "Bureau" }]);
    expect(renameMachine(names, machines[1]!.ids, "  ")).toEqual([]);
    // Named once, listed even when nothing read ran there.
    expect(namedMachines([], names).map((m) => m.name)).toEqual(["Mon PC"]);
  });

  it("keeps two computers that look alike apart", () => {
    const other = { runner: { description: "" }, runnerManager: { systemId: "r_other", platformName: "linux" } };
    const machines = namedMachines([gitlab(pc("")), gitlab(other)], []);
    expect(machines.map((m) => m.name)).toEqual(["Linux (r_pc)", "Linux (ther)"]);
  });

  it("shows names from the forge on one plain line, and checks those of the settings", () => {
    expect(githubMachine({ labels: [], runner_name: `a\n\u202Eb${"x".repeat(200)}` }).name).toHaveLength(100);
    expect(githubMachine({ labels: [], runner_name: "a\n\u202Eb" }).name).toBe("ab");
    expect(settingsProblem({ ciMachines: [{ id: "gitlab:r_pc", name: "Mon PC" }] })).toBeNull();
    for (const bad of [{}, [{ id: "a" }], [{ id: "a", name: "" }], [{ id: "a", name: "x" }, { id: "a", name: "y" }]]) expect(settingsProblem({ ciMachines: bad })).toEqual({ code: "bad_field", field: "ciMachines" });
  });
});
