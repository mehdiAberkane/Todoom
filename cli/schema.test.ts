// The published schemas (schema/*.schema.json) describe what the app writes: they
// must not fall behind validate.ts and types.ts again (TOD-94).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { AppSettings, Card, HistoryField } from "../src/types";
import { boardInfoProblem, KNOWN_FIELDS } from "../src/lib/validate";

interface Schema {
  type?: string | string[];
  properties?: Record<string, Schema>;
  items?: Schema;
  enum?: unknown[];
}

const schema = (name: string): Schema => JSON.parse(readFileSync(join(import.meta.dirname, "../schema", `${name}.schema.json`), "utf8"));

/** The keys of `value` its schema doesn't describe, as paths (« checklist[].cardId »), at any depth. */
function undescribed(value: unknown, s: Schema, path = ""): string[] {
  if (Array.isArray(value)) return s.items ? value.flatMap((v) => undescribed(v, s.items!, `${path}[]`)) : [];
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([k, v]) => {
    const inner = s.properties?.[k];
    const at = path ? `${path}.${k}` : k;
    return inner ? undescribed(v, inner, at) : [at];
  });
}

describe("schemas follow the code (TOD-94)", () => {
  it.each(Object.entries(KNOWN_FIELDS))("%s.schema.json describes every field validate.ts checks", (name, fields) => {
    const described = Object.keys(schema(name).properties ?? {});
    expect(fields.filter((f) => !described.includes(f))).toEqual([]);
  });

  it("describes a project sheet with every section and field (TOD-127)", () => {
    const check = { state: "yes", tool: "t", where: "w", note: "n" };
    const filled = { text: "t", filledAt: "a", filledBy: { host: "PC", agent: "Claude", conversation: "c" } };
    const info = {
      boardId: "b1",
      updatedAt: "1",
      sections: {
        identity: { ...filled, state: "active", summary: "s", links: [{ label: "l", url: "u" }] },
        tech: { ...filled, languages: ["Rust"], frameworks: [{ name: "Tauri", version: "2" }], platforms: ["Windows"], commands: [{ label: "l", command: "c" }] },
        ci: { ...filled, provider: "p", steps: [{ name: "n", tool: "t", where: "w" }], triggers: ["push"], protectedBranch: true, autoMerge: true, release: "r" },
        security: { ...filled, checks: { sast: check, sca: check, secrets: check, dast: check, signing: check, sbom: check, pinnedActions: check } },
        quality: { ...filled, checks: { lint: check, format: check, types: check, tests: check, coverage: check } },
        releases: { ...filled, latest: { version: "v1", date: "d", url: "u" }, installers: ["msi"] },
        watch: { ...filled, items: ["i"] },
        decisions: { ...filled, items: [{ decision: "d", why: "w", date: "d" }] },
        related: { ...filled, boards: [{ board: "b2", why: "w" }] },
      },
    };
    expect(boardInfoProblem(info)).toBeNull();
    expect(undescribed(info, schema("info"))).toEqual([]);
  });

  it("describes a card with every field, nested ones included", () => {
    const card: Required<Card> = {
      id: "c1",
      number: 1,
      boardId: "b1",
      columnId: "col",
      order: 0,
      title: "T",
      description: "",
      labels: ["l"],
      priority: "p1",
      due: "2026-12-01",
      start: "2026-11-30",
      estimate: 2,
      remindAt: "2026-12-01T09:00",
      time: [{ id: "t1", start: "2026-12-01T09:00:00.000Z", end: "2026-12-01T10:00:00.000Z", by: { host: "PC", agent: "Claude" }, manual: true }],
      checklist: [{ id: "i1", text: "x", done: false, cardId: "c2" }],
      links: [{ type: "dependsOn", cardId: "c2" }],
      branch: "feat/x",
      mergeRequest: { url: "https://x", state: "open" },
      color: "#ff0000",
      wakeOn: "2026-12-01",
      repeat: { every: "week" },
      claimedBy: { host: "PC", at: "2026-11-30T00:00:00Z", agent: "Claude", conversation: "c" },
      archivedAt: null,
      createdAt: "2026-11-30T00:00:00Z",
      updatedAt: "2026-11-30T00:00:00Z",
    };
    expect(undescribed(card, schema("card"))).toEqual([]);
  });

  it("describes the settings with every field, nested ones included", () => {
    const settings: Required<AppSettings> = {
      background: null,
      backgroundFile: "background-0a1b.json",
      backgroundDim: 0.45,
      language: "fr",
      myWorkColumns: ["En cours"],
      notifications: { enabled: true, columns: ["A verifier"], due: true },
      reviewNotifications: { enabled: true, opened: true, ciFailed: true, merged: true, releaseStarted: true, releaseFinished: true, pluginTopics: true },
      boardTemplate: "dev",
      theme: "dark",
      palette: "foret",
      compact: false,
      snapshotKeep: 14,
      captureBoard: "b1",
      claimHours: 48,
      claimTodoHours: 2,
      readingCopy: true,
      weeklySummary: true,
      inbox: true,
      cardTemplates: [{ name: "Revue", description: "", checklist: ["Lire"], labels: ["Bug"], priority: "P2" }],
      boardCategories: [{ id: "k1", name: "En cours" }],
      ciMachines: [{ id: "gitlab:s_1", name: "Mon Mac" }],
      savedViews: [{ id: "v1", name: "P1", boardId: null, query: "", labels: [], priorities: ["P1"], due: "", closed: true, roles: ["todo"], claim: "free", parent: "c1", category: "k1", page: true }],
      updatedAt: "2026-11-30T00:00:00Z",
    };
    expect(undescribed(settings, schema("settings"))).toEqual([]);
  });

  it("lists every history field the app writes", () => {
    // A field added to HistoryField without being listed here fails to compile.
    const fields: Record<HistoryField, true> = {
      created: true,
      column: true,
      title: true,
      priority: true,
      labels: true,
      due: true,
      description: true,
      archived: true,
      branch: true,
      mergeRequest: true,
      claimedBy: true,
      board: true,
    };
    const field = schema("history").properties!.events.items!.properties!.field;
    expect([...(field.enum ?? [])].sort()).toEqual(Object.keys(fields).sort());
  });
});
