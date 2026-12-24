import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer, strictInput } from "./mcp";
import { z } from "zod";
import { INFO_SECTIONS, QUALITY_CHECKS, SECURITY_CHECKS } from "../src/lib/boardInfo";

// The lock files of these tests stay in a temporary folder, not in Todoom's settings.
process.env.TODOOM_LOCK_DIR = mkdtempSync(join(tmpdir(), "todoom-locks-"));
// So is this computer's own settings file: never the real one.
const localFile = join(mkdtempSync(join(tmpdir(), "todoom-local-")), "settings.json");
process.env.TODOOM_LOCAL_SETTINGS = localFile;

let dir: string;
let client: Client;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "todoom-mcp-"));
  mkdirSync(join(dir, "boards", "b1", "cards"), { recursive: true });
  writeFileSync(
    join(dir, "boards", "b1", "board.json"),
    JSON.stringify({
      id: "b1",
      name: "Todoom",
      key: "TOD",
      columns: [
        { id: "todo", name: "À faire" },
        { id: "doing", name: "En cours" },
      ],
      labels: [{ id: "l1", name: "Bug", color: "#f00" }],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    }),
  );
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(dir).connect(a);
  client = new Client({ name: "test", version: "1" });
  await client.connect(b);
});

afterEach(async () => {
  await client.close();
  rmSync(dir, { recursive: true, force: true });
});

const call = (name: string, args: Record<string, unknown>) =>
  client.callTool({ name, arguments: args }) as Promise<{ isError?: boolean; content: { type: string; text: string }[] }>;
const text = (r: { content: { text: string }[] }) => r.content.map((c) => c.text).join("\n");

describe("unknown parameters (TOD-118)", () => {
  it("are refused by name, with the one meant, and nothing is written", async () => {
    const made = await call("create_card", { board: "Todoom", title: "Carte", priority: "P2" });
    expect(made.isError).toBeFalsy();
    const ref = JSON.parse(text(made)).ref;

    const wrong = await call("update_card", { card: ref, labels: ["Bug"], unlabel: ["Bug"] });
    expect(wrong.isError).toBe(true);
    expect(text(wrong)).toMatch(/Unknown parameters "labels" \(did you mean addLabels\?\), "unlabel" \(did you mean removeLabels\?\)/);
    expect(text(wrong)).toMatch(/update_card takes card, title,/);
    expect(JSON.parse(text(await call("get_card", { card: ref }))).labels).toEqual([]);

    // The right names still work.
    const right = await call("update_card", { card: ref, addLabels: ["Bug"] });
    expect(right.isError).toBeFalsy();
    expect(JSON.parse(text(right)).labels).toEqual(["Bug"]);
  });

  it("point to the tool that makes the change, or to a name that differs only by its case", async () => {
    const ref = JSON.parse(text(await call("create_card", { board: "Todoom", title: "Carte", priority: "P2" }))).ref;
    expect(text(await call("update_card", { card: ref, column: "En cours" }))).toMatch(/"column" \(use move_card\)/);
    expect(text(await call("update_card", { card: ref, merge_request_url: "https://x/1" }))).toMatch(/"merge_request_url" \(did you mean mergeRequestUrl\?\)/);
    expect(text(await call("add_comment", { card: ref, body: "Fait" }))).toMatch(/"body" \(did you mean text\?\)/);
    // No guess: just its name.
    expect(text(await call("get_card", { card: ref, verbose: true }))).toMatch(/Unknown parameter "verbose": get_card takes card$/);
  });

  it("are refused by every tool, even those that take none", async () => {
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThanOrEqual(48);
    for (const tool of tools) {
      // Clients are told so before calling.
      expect(tool.inputSchema, tool.name).toMatchObject({ type: "object", additionalProperties: false });
      const r = await call(tool.name, { zzUnknown: 1 });
      expect(r.isError, tool.name).toBe(true);
      expect(text(r), tool.name).toContain(`"zzUnknown"`);
    }
    expect(text(await call("take_snapshot", { kind: "manual" }))).toMatch(/take_snapshot takes no parameter/);
  });
});

describe("settings (TOD-121)", () => {
  it("change this computer by default, the shared ones with shared, and come back with reset", async () => {
    rmSync(localFile, { force: true });
    const set = JSON.parse(text(await call("update_settings", { theme: "light" })));
    expect(set.origin.theme).toBe("computer");
    expect(JSON.parse(readFileSync(localFile, "utf8"))).toEqual({ theme: "light" });
    const shared = JSON.parse(text(await call("update_settings", { compact: true, shared: true })));
    expect(shared.origin.compact).toBe("shared");
    const back = JSON.parse(text(await call("update_settings", { reset: ["theme"] })));
    expect(back.settings.theme).toBe("dark");
    expect(back.origin.theme).toBe("default");
    expect(JSON.parse(text(await call("get_settings", {}))).settings).toMatchObject({ theme: "dark", compact: true });
  });
});

describe("strictInput", () => {
  it("keeps the other errors as they were", () => {
    const schema = strictInput("get_card", { card: z.string() });
    expect(schema.safeParse({ card: "TOD-1" }).success).toBe(true);
    const issue = schema.safeParse({ card: 3 }).error!.issues[0];
    expect(issue).toMatchObject({ code: "invalid_type", path: ["card"] });
  });
});

describe("the project sheet from MCP (TOD-127)", () => {
  it("reads and writes a section", async () => {
    expect(JSON.parse(text(await call("get_board_info", { board: "Todoom" }))).filled).toEqual([]);
    const wrote = await call("update_board_info", { board: "Todoom", section: "ci", fields: { provider: "GitHub Actions", steps: [{ name: "Tests" }] } });
    expect(wrote.isError).toBeFalsy();
    const sheet = JSON.parse(text(await call("get_board_info", { board: "Todoom" })));
    expect(sheet.filled).toEqual(["ci"]);
    expect(sheet.sections.ci).toMatchObject({ provider: "GitHub Actions", filledBy: { agent: "Claude" } });
    const wrong = await call("update_board_info", { board: "Todoom", section: "ci", fields: { autoMerge: "oui" } });
    expect(wrong.isError).toBe(true);
    expect(text(wrong)).toMatch(/sections\.ci/);
  });
});

describe("the guide to fill a project sheet (TOD-130)", () => {
  it("is a tool that names every section and every check, pointed to by update_board_info", async () => {
    const guide = text(await call("project_sheet_guide", {}));
    for (const name of [...INFO_SECTIONS, ...SECURITY_CHECKS, ...QUALITY_CHECKS]) expect(guide).toContain(`${name}`);
    expect(guide).toMatch(/Never no by default/);
    const { tools } = await client.listTools();
    expect(tools.find((t) => t.name === "update_board_info")!.description).toMatch(/project_sheet_guide/);
    expect(tools.find((t) => t.name === "project_sheet_guide")!.annotations?.readOnlyHint).toBe(true);
  });

  it("is a prompt asking to fill the named board's sheet", async () => {
    const { prompts } = await client.listPrompts();
    expect(prompts.map((p) => p.name)).toContain("fill_project_sheet");
    const prompt = await client.getPrompt({ name: "fill_project_sheet", arguments: { board: "Kanade" } });
    const message = prompt.messages[0].content as { type: string; text: string };
    expect(message.text).toMatch(/« Kanade »/);
    expect(message.text).toContain("# Filling a Todoom project sheet");
  });
});
