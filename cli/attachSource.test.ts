import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, parse } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { attachable, attachRoots } from "./attachSource";
import { createServer } from "./mcp";

process.env.TODOOM_LOCK_DIR = mkdtempSync(join(tmpdir(), "todoom-locks-"));
process.env.TODOOM_LOCAL_SETTINGS = join(mkdtempSync(join(tmpdir(), "todoom-local-")), "settings.json");

let base: string;
let work: string;
let outside: string;

const put = (path: string) => {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "x");
  return path;
};

beforeEach(() => {
  base = realpathSync.native(mkdtempSync(join(tmpdir(), "todoom-attach-")));
  work = join(base, "work");
  outside = join(base, "outside");
  mkdirSync(work);
  mkdirSync(outside);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("what the MCP server may attach (TOD-149)", () => {
  it("is a file of an allowed folder, given by its path or from that folder", () => {
    const file = put(join(work, "docs", "capture.png"));
    expect(attachable(file, [work])).toBe(file);
    expect(attachable(join("docs", "capture.png"), [work])).toBe(file);
    expect(attachable(put(join(outside, "b.txt")), [work, outside])).toBe(join(outside, "b.txt"));
  });

  it("is never outside, even through « .. » or a link that leads out", () => {
    const secret = put(join(outside, "notes.txt"));
    expect(() => attachable(secret, [work])).toThrow(/hors des dossiers autorisés/);
    expect(() => attachable(join(work, "..", "outside", "notes.txt"), [work])).toThrow(/hors des dossiers autorisés/);
    // A junction needs no privilege on Windows; elsewhere the type is ignored.
    symlinkSync(outside, join(work, "link"), "junction");
    expect(() => attachable(join(work, "link", "notes.txt"), [work])).toThrow(/hors des dossiers autorisés/);
    expect(() => attachable(join(work, "absent"), [work])).toThrow(/introuvable/);
    expect(() => attachable(work, [work])).toThrow(/introuvable/);
  });

  it("is never a hidden file, a key or an environment file", () => {
    for (const name of [".env", ".npmrc", "prod.env", "id_ed25519", "server.pem", "server.KEY", join(".git", "config"), join(".ssh", "known_hosts")])
      expect(() => attachable(put(join(work, name)), [work]), name).toThrow(/ressemble à une clé/);
    // A secrets folder stays refused when it is the allowed folder itself.
    const ssh = join(base, ".ssh");
    expect(() => attachable(put(join(ssh, "config")), [ssh])).toThrow(/ressemble à une clé/);
    // A hidden folder chosen as the allowed one is not what makes its files secret.
    const hidden = join(base, ".captures");
    expect(attachable(put(join(hidden, "a.png")), [hidden])).toBe(join(hidden, "a.png"));
  });

  it("comes from the folder the server starts in, unless that holds the user's folder or the whole disk", () => {
    expect(attachRoots(undefined, work, outside)).toEqual([work]);
    expect(attachRoots(undefined, base, join(base, "outside"))).toEqual([]);
    expect(attachRoots(undefined, homedir())).toEqual([]);
    expect(attachRoots(undefined, parse(base).root, outside)).toEqual([]);
    expect(attachRoots(["outside"], base, outside)).toEqual([outside]);
    expect(() => attachable(put(join(work, "a.txt")), [])).toThrow(/--attach-from/);
  });
});

describe("the MCP server's limits (TOD-149)", () => {
  const connect = async (opts: { board?: string; attachFrom?: string[] }) => {
    const data = join(base, "data");
    mkdirSync(join(data, "boards", "b1", "cards"), { recursive: true });
    writeFileSync(
      join(data, "boards", "b1", "board.json"),
      JSON.stringify({ id: "b1", name: "Todoom", key: "TOD", columns: [{ id: "todo", name: "À faire" }], labels: [] }),
    );
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(data, opts).connect(a);
    const client = new Client({ name: "test", version: "1" });
    await client.connect(b);
    return async (name: string, args: Record<string, unknown>) => {
      const r = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
      return { error: !!r.isError, text: r.content.map((c) => c.text).join("\n") };
    };
  };

  it("attach_file takes a file of --attach-from and refuses the others", async () => {
    const call = await connect({ attachFrom: [work] });
    const card = JSON.parse((await call("create_card", { board: "Todoom", title: "Carte" })).text).ref;
    const ok = await call("attach_file", { card, path: put(join(work, "capture.png")) });
    expect(ok.error).toBe(false);
    expect(JSON.parse(ok.text).name).toBe("capture.png");
    const refused = await call("attach_file", { card, path: put(join(outside, "secret.txt")) });
    expect(refused.error).toBe(true);
    expect(refused.text).toMatch(/hors des dossiers autorisés/);
    expect(JSON.parse((await call("list_attachments", { card })).text)).toHaveLength(1);
  });

  it("restricted to one board, refuses to change the settings", async () => {
    const call = await connect({ board: "Todoom" });
    const refused = await call("update_settings", { compact: true });
    expect(refused.error).toBe(true);
    expect(refused.text).toMatch(/Limité à un tableau/);
    expect((await call("update_settings", { snapshotKeep: 1, shared: true })).error).toBe(true);
    expect((await call("get_settings", {})).error).toBe(false);
  });
});
