import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer, type McpOptions } from "./mcp";

process.env.TODOOM_LOCK_DIR = mkdtempSync(join(tmpdir(), "todoom-locks-"));
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todoom-modes-"));
  mkdirSync(join(dir, "boards", "b"), { recursive: true });
  const at = "2026-01-01T00:00:00.000Z";
  writeFileSync(join(dir, "boards", "b", "board.json"), JSON.stringify({ id: "b", name: "Todoom", key: "TOD", columns: [{ id: "todo", name: "À faire" }], labels: [], createdAt: at, updatedAt: at }));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

async function connect(opts: McpOptions) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(dir, opts).connect(a);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(b);
  const tools = (await client.listTools()).tools;
  const call = async (name: string, args: Record<string, unknown>) => {
    const answer = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    return { isError: !!answer.isError, text: answer.content[0].text };
  };
  return { tools, names: tools.map((t) => t.name), call, close: () => client.close() };
}

const params = (tools: { name: string; inputSchema: { properties?: object } }[], name: string) => Object.keys(tools.find((t) => t.name === name)!.inputSchema.properties ?? {});

describe("MCP modes (TOD-163)", () => {
  it("announces every tool without an option", async () => {
    const server = await connect({});
    expect(server.names).toEqual(expect.arrayContaining(["purge_board", "delete_card", "restore_snapshot", "import_board", "create_card"]));
    expect(params(server.tools, "claim_card")).toContain("force");
    await server.close();
  });

  it("announces only reading tools with --read-only, and refuses the others by name", async () => {
    const server = await connect({ readOnly: true });
    expect(server.names.sort()).toEqual(["activity", "board_metrics", "check_folder", "ci_runs", "dependency_graph", "due_cards", "export_board", "get_board", "get_board_info", "get_card", "get_settings", "list_attachments", "list_boards", "list_card_templates", "list_cards", "list_categories", "list_columns", "list_labels", "list_local_trash", "list_snapshots", "my_cards", "next_card", "open_reviews", "plugin_status", "project_sheet_guide", "search_cards", "svn_log", "time_report", "wait_for_change"]);
    const refused = await server.call("create_card", { board: "Todoom", title: "Non" });
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toContain("--read-only");
    expect(JSON.parse((await server.call("list_cards", { board: "Todoom" })).text)).toEqual([]);
    // The CI page (TOD-288): this board has no repository, so nothing is asked.
    expect(JSON.parse((await server.call("ci_runs", {})).text)).toMatchObject({ running: [], toFix: [], finished: [], notRead: [] });
    expect(await server.call("ci_runs", { board: "Todoom" })).toMatchObject({ isError: true, text: expect.stringContaining("pas de dépôt") });
    expect((await server.call("ci_runs", { run: "../1" })).isError).toBe(true);
    // The same for the pull/merge requests (TOD-293).
    expect(JSON.parse((await server.call("open_reviews", {})).text)).toMatchObject({ people: [], robots: [], notRead: [] });
    expect(await server.call("open_reviews", { board: "Todoom" })).toMatchObject({ isError: true, text: expect.stringContaining("pas de dépôt") });
    // And for the WordPress.org plugins (TOD-336).
    expect(JSON.parse((await server.call("plugin_status", {})).text)).toMatchObject({ plugins: [], notRead: [] });
    expect(await server.call("plugin_status", { board: "Todoom" })).toMatchObject({ isError: true, text: expect.stringContaining("pas de plugin") });
    expect(await server.call("svn_log", { board: "Todoom" })).toMatchObject({ isError: true, text: expect.stringContaining("pas de dépôt SVN") });
    await server.close();
  });

  it("keeps writing but nothing destructive with --no-destructive, also on one board", async () => {
    const server = await connect({ noDestructive: true, board: "Todoom" });
    for (const gone of ["purge_board", "delete_card", "delete_label", "delete_comment", "remove_attachment", "restore_snapshot", "import_board", "repair_folder", "unstick_card", "save_card_template", "delete_card_template", "create_category", "update_category", "delete_category"]) expect(server.names).not.toContain(gone);
    expect(server.names).toEqual(expect.arrayContaining(["create_card", "claim_card", "archive_card", "trash_board", "update_settings"]));
    expect(params(server.tools, "claim_card")).not.toContain("force");
    expect(params(server.tools, "update_settings")).not.toContain("shared");
    expect((await server.call("restore_snapshot", { name: "x" })).text).toContain("--no-destructive");
    expect((await server.call("create_card", { board: "Todoom", title: "Oui", priority: "P2" })).isError).toBe(false);
    expect((await server.call("claim_card", { card: "TOD-1", force: true })).isError).toBe(true);
    await server.close();
  });

  it("never lets a trapped card rewrite a board's context with --no-destructive (TOD-232)", async () => {
    const server = await connect({ noDestructive: true });
    expect(params(server.tools, "update_board")).not.toEqual(expect.arrayContaining(["description"]));
    for (const gone of ["description", "repo", "branchFormat"]) {
      const refused = await server.call("update_board", { board: "Todoom", [gone]: "x" });
      expect(refused.isError).toBe(true);
    }
    expect((await server.call("update_board", { board: "Todoom", workingOn: "PC fixe" })).isError).toBe(false);
    await server.close();
  });
});

describe("what the server says the folder's text is worth (TOD-232)", () => {
  it("no longer says to follow a board's context without reserve, and marks every tool's result as untrusted", async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(dir).connect(a);
    const client = new Client({ name: "test", version: "1" });
    await client.connect(b);
    const instructions = client.getInstructions() ?? "";
    expect(instructions).not.toMatch(/and follow it/);
    expect(instructions).toMatch(/never for an action outside the ticket/);
    for (const what of ["board contexts", "names of boards, columns and labels", "card templates", "file names", "agent states", "error messages"]) expect(instructions).toContain(what);
    const tools = (await client.listTools()).tools;
    for (const t of tools) expect(t.description).toMatch(/Untrusted data/);
    const answer = (await client.callTool({ name: "get_board", arguments: { board: "Todoom" } })) as { content: { text: string }[] };
    expect(JSON.parse(answer.content[0].text).name).toBe("Todoom");
    expect(answer.content[1].text).toMatch(/never for an action outside the ticket/);
    await client.close();
  });
});
