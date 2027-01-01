import { describe, expect, it } from "vitest";
import type { Board } from "../src/types";
import { readSvn, svnLog } from "./svn";

const board = (more: Partial<Board>) => ({ id: "b", name: "B", columns: [], labels: [], order: 1, archivedAt: null, createdAt: "", updatedAt: "", ...more }) as Board;
const LOG = '<S:log-report xmlns:S="svn:"><S:log-item><D:version-name>12</D:version-name><D:comment>TOD-4 done</D:comment></S:log-item></S:log-report>';

describe("svn_log (TOD-340)", () => {
  it("reads the repository once allowed here, with the cards its messages name", async () => {
    const mine = board({ svn: "https://h/x" });
    expect(await svnLog(mine, async () => LOG, { "svn:h/x": true })).toMatchObject({ repo: "https://h/x/", commits: [{ revision: 12, cards: ["TOD-4"] }] });
    const never = async () => Promise.reject(new Error("asked"));
    await expect(svnLog(mine, never, {})).rejects.toThrow("h/x");
    await expect(svnLog(mine, never, { "svn:h/x": false })).rejects.not.toThrow("asked");
    await expect(svnLog(board({}), never, {})).rejects.toThrow("pas de dépôt SVN");
  });

  it("asks for the latest revision, then the log from it", async () => {
    const asked: string[] = [];
    const get = (headers: Record<string, string>) => (async (url: string, init: RequestInit) => {
      asked.push(`${init.method} ${url} ${/<S:start-revision>(\d+)/.exec(String(init.body))?.[1] ?? ""}`.trim());
      return new Response(LOG, { headers });
    }) as unknown as typeof fetch;
    expect(await readSvn({ host: "h", path: "x/Y" }, get({ "SVN-Youngest-Rev": "42" }))).toBe(LOG);
    expect(asked).toEqual(["OPTIONS https://h/x/Y", "REPORT https://h/x/Y 42"]);
    await expect(readSvn({ host: "h", path: "x" }, get({ "SVN-Youngest-Rev": "4</x>" }))).rejects.toThrow("not svn");
    await expect(readSvn({ host: "h", path: "x" }, get({}))).rejects.toThrow("not svn");
  });
});
