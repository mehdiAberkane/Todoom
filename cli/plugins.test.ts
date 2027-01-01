import { describe, expect, it } from "vitest";
import type { Board } from "../src/types";
import { askSite, pluginAsk, pluginStatus } from "./plugins";

const board = (name: string, plugin?: string) => ({ id: name, name, columns: [], labels: [], order: 1, archivedAt: null, createdAt: "", updatedAt: "", plugin }) as Board;

describe("plugin_status (TOD-336)", () => {
  it("asks only for the plugins allowed here, each once", async () => {
    const asked: string[] = [];
    const read = async (slug: string, what: string) => {
      asked.push(`${slug} ${what}`);
      if (slug === "gone") throw new Error("notfound");
      return what === "info" ? '{"version":"1.2","versions":{}}' : "{}";
    };
    const boards = [board("A", "one"), board("B", "https://wordpress.org/plugins/one/"), board("C", "two"), board("D", "gone"), board("E")];
    const allowed = { hosts: {}, repos: { "wordpress:wordpress.org/one": true, "wordpress:wordpress.org/gone": true, "wordpress:wordpress.org/two": false } };
    const said = await pluginStatus({ boards }, read, allowed);
    expect(said.plugins).toMatchObject([{ boards: ["A", "B"], plugin: "one", version: "1.2", url: "https://wordpress.org/plugins/one/" }]);
    expect(said.notRead.map((n) => n.plugin)).toEqual(["two", "gone"]);
    expect(asked.sort()).toEqual(["gone info", "one downloads", "one info", "one readme", "one readmeDate", "one reviews", "one support", "one tags"]);
    await expect(pluginStatus({ boards, board: boards[4] }, read, allowed)).rejects.toThrow("pas de plugin");
  });

  it("warns of a Git tag not online, from the board's repository when it is allowed (TOD-337)", async () => {
    const read = async (_slug: string, what: string) => (what === "info" ? '{"version":"1.2","versions":{}}' : "");
    const mine = { ...board("A", "one"), repo: "https://github.com/me/one" };
    const answer = JSON.stringify({ data: { repository: { open: { nodes: [] }, merged: { nodes: [] }, tags: { nodes: [{ name: "v1.3", target: { committedDate: "2026-01-01T00:00:00Z" } }] } } } });
    const repos: Record<string, boolean> = { "wordpress:wordpress.org/one": true };
    const ask = async () => answer;
    expect((await pluginStatus({ boards: [mine] }, read, { hosts: {}, repos }, ask)).plugins[0].warnings).toEqual([]);
    repos["github:github.com/me/one"] = true;
    expect((await pluginStatus({ boards: [mine] }, read, { hosts: {}, repos }, ask)).plugins[0].warnings).toEqual([expect.stringContaining("v1.3")]);
  });

  it("follows no redirect, and gives the application's codes", async () => {
    const answers = (status: number, body = "x") => (async (_url: string, init: RequestInit) => {
      expect(init.redirect).toBe("manual");
      return new Response(body, { status });
    }) as unknown as typeof fetch;
    expect(await askSite(pluginAsk("one", "tags"), answers(207, "é"))).toBe("é");
    await expect(askSite(pluginAsk("one", "info"), answers(404))).rejects.toThrow("notfound");
    await expect(askSite(pluginAsk("one", "info"), answers(302))).rejects.toThrow("failed:HTTP 302");
    await expect(askSite(pluginAsk("one", "info"), answers(200, "x".repeat(5_000_000)))).rejects.toThrow("too long");
    expect(() => pluginAsk("../x", "info")).toThrow("badrepo");
  });
});
