// Which machine runs each job of a CI (TOD-294): one of the user's own, or one lent by the
// forge. Found in the jobs read, never declared: nothing here is about one user's computers.
//
// One computer often has a runner per project, each with its own name or none: GitLab's
// system id is the same for all of them, so that is what makes a machine. A name chosen by
// the user (shared settings, ciMachines) stands for the detected one; two machines given the
// same name count as one, for a computer that serves both forges.
import type { MachineName } from "../types";
import type { CiJob, CiJobs } from "./ci";
import { t } from "./i18n";
import { LIMITS } from "./validate";

export interface CiMachine {
  id: string;
  /** « Linux », « macOS »…; empty when the forge doesn't say. */
  system: string;
  /** Its runner's name; empty when it has none, or when the machine is the forge's. */
  name: string;
  /** The forge that lends it, for a machine that isn't the user's. */
  hosted?: "GitHub" | "GitLab";
}

/** One machine as the page names it: every id behind that name. */
export interface NamedMachine {
  name: string;
  ids: string[];
  /** The user chose this name. */
  renamed: boolean;
}

/** Started, but the forge doesn't say where: no right to see its runners, or an old GitLab. */
export const UNKNOWN_MACHINE = "unknown";
const UNKNOWN: CiMachine = { id: UNKNOWN_MACHINE, system: "", name: "" };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = any;
const texts = (v: unknown): string[] => (Array.isArray(v) ? v.map(clean).filter(Boolean) : []);
/** A name as it can be shown: one line, without control or direction characters. */
const clean = (v: unknown) => (typeof v === "string" ? v.replace(/[\p{Cc}\p{Cf}]/gu, "").trim().slice(0, 100) : "");

const SYSTEMS: [RegExp, string][] = [
  [/^(darwin|macos|osx)/i, "macOS"],
  [/^windows/i, "Windows"],
  [/^ubuntu/i, "Ubuntu"],
  [/^linux/i, "Linux"],
];
const systemOf = (text: string) => SYSTEMS.find(([is]) => is.test(text))?.[1] ?? "";

/** The machine of a GitHub job; the forge's have a new name at each job, so their system tells them. */
export function githubMachine(job: Raw): CiMachine {
  const labels = texts(job?.labels);
  const system = labels.map(systemOf).find(Boolean) ?? "";
  const name = clean(job?.runner_name);
  if (!name) return UNKNOWN;
  if (job?.runner_group_name === "GitHub Actions" || /^GitHub Actions \d+$/.test(name)) return { id: `github-hosted:${system || labels[0] || ""}`, system: system || labels[0] || "", name: "", hosted: "GitHub" };
  return { id: `github:${name}`, system, name };
}

/** The machine of a GitLab job; null for one that only starts another pipeline: no runner takes it, and it has no tags, not even an empty list. */
export function gitlabMachine(job: Raw, host: string): CiMachine | null {
  const { runner, runnerManager } = job ?? {};
  if (!runner && !runnerManager) return job?.tags === null ? null : UNKNOWN;
  const system = systemOf(clean(runnerManager?.platformName)) || clean(runnerManager?.platformName);
  // gitlab.com's own; on a server of one's own, « instance » runners are its owner's machines.
  if (runner?.runnerType === "INSTANCE_TYPE" && host === "gitlab.com") return { id: `gitlab-hosted:${system}`, system, name: "", hosted: "GitLab" };
  const own = clean(runnerManager?.systemId) || clean(runner?.id);
  return own ? { id: `gitlab:${own}`, system, name: clean(runner?.description) } : UNKNOWN;
}

/** What a job not taken yet asks for: its tags on GitLab, its labels on GitHub. */
export const askedOf = (job: Raw): string[] => texts(job?.tags ?? job?.labels);

/** The machines a run used, in the order of its jobs. */
export const machineIds = (jobs: CiJobs | undefined): string[] => [...new Set((jobs?.jobs ?? []).flatMap((j) => (j.machine ? [j.machine.id] : [])))];

function detected(seen: CiMachine[]): string {
  const { id, hosted } = seen[0]!;
  if (id === UNKNOWN_MACHINE) return t("ci.machineUnknown");
  const system = seen.find((m) => m.system)?.system ?? "";
  const names = [...new Set(seen.map((m) => m.name).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return [hosted ?? "", system, names.slice(0, 2).join(", ") + (names.length > 2 ? "…" : "")].filter(Boolean).join(" · ") || t("ci.machineUnknown");
}

/** The machines of these jobs under the names to show, by name; those the user named are there even when no job read used them. */
export function namedMachines(jobs: Iterable<CiJobs>, chosen: readonly MachineName[]): NamedMachine[] {
  const seen = new Map<string, CiMachine[]>();
  for (const { jobs: list } of jobs)
    for (const { machine: m } of list) {
      if (!m) continue;
      const known = seen.get(m.id);
      if (!known) seen.set(m.id, [m]);
      else if (!known.some((k) => k.name === m.name && k.system === m.system)) known.push(m);
    }
  const out = new Map<string, NamedMachine>();
  const add = (name: string, id: string, renamed: boolean) => {
    const same = out.get(name);
    if (same) same.ids.push(id);
    else out.set(name, { name, ids: [id], renamed });
  };
  for (const { id, name } of chosen) add(name, id, true);
  const named = new Set(chosen.map((c) => c.id));
  const others = [...seen].filter(([id]) => !named.has(id)).map(([id, machines]) => ({ id, name: detected(machines) }));
  // Two computers that look alike stay two: only the user can say they are one.
  for (const { id, name } of others) add(out.has(name) || others.some((o) => o.id !== id && o.name === name) ? `${name} (${id.slice(-4)})` : name, id, false);
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/** The name shown for a machine. */
export const machineName = (id: string, machines: readonly NamedMachine[]) => machines.find((m) => m.ids.includes(id))?.name ?? t("ci.machineUnknown");

/** Whether one of the jobs ran on this machine. */
export const ranOn = (jobs: CiJobs | undefined, machine: NamedMachine) => machineIds(jobs).some((id) => machine.ids.includes(id));

/** A job no machine has taken yet, and what it asks for. */
export const waitsFor = (job: CiJob): string => (job.status === "waiting" && !job.machine ? (job.asks ?? []).join(", ") : "");

/** The chosen names once a machine has another one; an empty name gives the detected one back. */
export function renameMachine(chosen: readonly MachineName[], ids: readonly string[], name: string): MachineName[] {
  const text = clean(name);
  const rest = chosen.filter((c) => !ids.includes(c.id));
  return text ? [...rest, ...ids.map((id) => ({ id, name: text }))].slice(-LIMITS.columns) : rest;
}
