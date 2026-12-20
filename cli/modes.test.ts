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
    expect(server.names.sort()).toEqual(["activity", "board_metrics", "check_folder", "dependency_graph", "due_cards", "export_board", "get_board", "get_board_info", "get_card", "get_settings", "list_attachments", "list_boards", "list_card_templates", "list_cards", "list_categories", "list_columns", "list_labels", "list_snapshots", "my_cards", "next_card", "project_sheet_guide", "search_cards", "wait_for_change"]);
    const refused = await server.call("create_card", { board: "Todoom", title: "Non" });
    expect(refused).toMatchObject({ isError: true });
    expect(refused.text).toContain("--read-only");
    expect(JSON.parse((await server.call("list_cards", { board: "Todoom" })).text)).toEqual([]);
    await server.close();
  });

  it("keeps writing but nothing destructive with --no-destructive, also on one board", async () => {
    const server = await connect({ noDestructive: true, board: "Todoom" });
    for (const gone of ["purge_board", "delete_card", "delete_label", "delete_comment", "remove_attachment", "restore_snapshot", "import_board", "repair_folder", "unstick_card", "save_card_template", "delete_card_template", "create_category", "update_category", "delete_category"]) expect(server.names).not.toContain(gone);
    expect(server.names).toEqual(expect.arrayContaining(["create_card", "claim_card", "archive_card", "trash_board", "update_settings"]));
    expect(params(server.tools, "claim_card")).not.toContain("force");
    expect(params(server.tools, "update_settings")).not.toContain("shared");
    expect((await server.call("restore_snapshot", { name: "x" })).text).toContain("--no-destructive");
    expect((await server.call("create_card", { board: "Todoom", title: "Oui" })).isError).toBe(false);
    expect((await server.call("claim_card", { card: "TOD-1", force: true })).isError).toBe(true);
    await server.close();
  });
});
