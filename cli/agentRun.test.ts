import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { build } from "vite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { runByAgent } from "./agentRun";
import { createServer } from "./mcp";

process.env.TODOOM_LOCK_DIR ??= mkdtempSync(join(tmpdir(), "todoom-locks-"));
process.env.TODOOM_LOCAL_SETTINGS ??= join(mkdtempSync(join(tmpdir(), "todoom-local-")), "settings.json");

describe("who runs the command (TOD-231)", () => {
  it("is an agent without a terminal, or when it signs as one, unless the user says --by-hand", () => {
    expect(runByAgent({ tty: true })).toBe(false);
    expect(runByAgent({ tty: false })).toBe(true);
    expect(runByAgent({ tty: true, agent: "Claude" })).toBe(true);
    expect(runByAgent({ tty: true, agent: "  " })).toBe(false);
    expect(runByAgent({ tty: true, as: "Codex" })).toBe(true);
    expect(runByAgent({ tty: false, agent: "Claude", byHand: true })).toBe(false);
  });
});

/**
 * The real command, built as `npm run build:cli` builds it, run as an agent runs it:
 * no terminal (spawnSync gives it pipes), with TODOOM_AGENT.
 */
describe("the command run by an agent has the MCP server's guards (TOD-231)", () => {
  let base: string;
  let data: string;
  let todoom: string;

  beforeAll(async () => {
    base = realpathSync.native(mkdtempSync(join(tmpdir(), "todoom-agentrun-")));
    await build({ configFile: "vite.cli.config.ts", logLevel: "silent", build: { outDir: join(base, "cli"), emptyOutDir: true } });
    todoom = join(base, "cli", "todoom.mjs");
  }, 120_000);
  afterAll(() => rmSync(base, { recursive: true, force: true }));

  const fresh = () => {
    data = join(base, `data-${Math.random().toString(36).slice(2)}`);
    mkdirSync(join(data, "boards", "b1", "cards"), { recursive: true });
    writeFileSync(
      join(data, "boards", "b1", "board.json"),
      JSON.stringify({ id: "b1", name: "Todoom", key: "TOD", columns: [{ id: "todo", name: "À faire" }], labels: [] }),
    );
  };
  const run = (args: string[], env: Record<string, string> = {}, cwd = base) => {
    const r = spawnSync(process.execPath, [todoom, ...args, "--dir", data], {
      cwd,
      encoding: "utf8",
      env: { ...process.env, TODOOM_AGENT: "Claude", ...env },
    });
    const error = r.stderr.trim() ? (JSON.parse(r.stderr.trim().split("\n").pop()!) as { error: string }).error : null;
    return { status: r.status, out: r.stdout, error };
  };
  const mcpError = async (name: string, args: Record<string, unknown>) => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(data).connect(a);
    const client = new Client({ name: "test", version: "1" });
    await client.connect(b);
    const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
    await client.close();
    return r.isError ? r.content.map((c) => c.text).join("\n") : null;
  };

  it("refuses to delete for good a card archived less than 24 h ago, with the MCP server's message", async () => {
    fresh();
    const ref = JSON.parse(run(["create", "Todoom", "Carte", "--priority", "P2"]).out).ref;
    expect(run(["archive", ref]).status).toBe(0);
    const refused = run(["delete", ref]);
    expect(refused.status).toBe(1);
    expect(refused.error).toMatch(/attend 24 h/);
    expect(refused.error).toBe(await mcpError("delete_card", { card: ref }));
    // Still there; the user, typing it, may.
    expect(run(["show", ref]).status).toBe(0);
    expect(run(["delete", ref, "--by-hand"]).status).toBe(0);
    expect(run(["show", ref]).status).toBe(1);
  }, 60_000);

  it("creates a card only with a priority, and suggests the board's labels beside the JSON (TOD-283)", () => {
    fresh();
    const refused = run(["create", "Todoom", "Carte"]);
    expect(refused.status).toBe(1);
    expect(refused.error).toMatch(/Priorité manquante.*P1, P2, P3/);
    const made = spawnSync(process.execPath, [todoom, "create", "Todoom", "Carte", "--priority", "P2", "--dir", data], { cwd: base, encoding: "utf8", env: { ...process.env, TODOOM_AGENT: "Claude" } });
    expect(JSON.parse(made.stdout)).toMatchObject({ ref: "TOD-1", priority: "P2" });
    expect(JSON.parse(made.stdout)).not.toHaveProperty("suggestion");
    expect(JSON.parse(made.stderr).suggestion).toMatchObject({ cards: ["TOD-1"], labels: [] });
    // The user, typing it: neither asked nor told.
    const byHand = run(["create", "Todoom", "À la main", "--by-hand"]);
    expect([byHand.status, byHand.error]).toEqual([0, null]);
  }, 60_000);

  it("refuses to purge a board just put in the trash", () => {
    fresh();
    expect(run(["board", "trash", "Todoom"]).status).toBe(0);
    const refused = run(["board", "purge", "Todoom"]);
    expect(refused.error).toMatch(/attend 24 h/);
  }, 60_000);

  it("imports only a file of the allowed folders, any file by hand (TOD-312)", () => {
    fresh();
    const work = join(base, "work");
    const outside = join(base, "outside");
    mkdirSync(work, { recursive: true });
    mkdirSync(outside, { recursive: true });
    const file = join(outside, "issues.json");
    writeFileSync(file, JSON.stringify([{ number: 1, title: "Carte", body: "", state: "OPEN", url: "https://github.com/a/b/issues/1", labels: [], comments: [] }]));
    expect(run(["import", file, "--name", "Un"], {}, work).error).toMatch(/hors des dossiers autorisés/);
    expect(run(["import", file, "--name", "Deux", "--attach-from", outside], {}, work).status).toBe(0);
    expect(run(["import", file, "--name", "Trois", "--by-hand"], {}, work).status).toBe(0);
  }, 60_000);

  it("attaches only a file of the allowed folders", () => {
    fresh();
    const work = join(base, "work");
    const outside = join(base, "outside");
    mkdirSync(work, { recursive: true });
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(work, "capture.png"), "x");
    writeFileSync(join(outside, "secret.txt"), "x");
    const ref = JSON.parse(run(["create", "Todoom", "Carte", "--priority", "P2"]).out).ref;
    const refused = run(["attach", ref, join(outside, "secret.txt")], {}, work);
    expect(refused.status).toBe(1);
    expect(refused.error).toMatch(/hors des dossiers autorisés/);
    expect(run(["attach", ref, join(work, "capture.png")], {}, work).status).toBe(0);
    expect(run(["attach", ref, join(outside, "secret.txt"), "--attach-from", outside], {}, work).status).toBe(0);
    expect(JSON.parse(run(["attachments", ref]).out)).toHaveLength(2);
  }, 60_000);
});
