import { describe, expect, it } from "vitest";
import type { Card } from "../types";
import { boardSvn, cardsOfMessage, parseSvn, parseSvnLog, svnKey } from "./svn";

const item = (revision: number, message: string, attributes = "") =>
  `<S:log-item>\n<D:version-name>${revision}</D:version-name>\n<S:date>2026-10-19T21:01:58.186455Z</S:date>\n<D:comment${attributes}>${message}</D:comment>\n<D:creator-displayname>kirua</D:creator-displayname>\n</S:log-item>`;
const log = (...items: string[]) => `<?xml version="1.0" encoding="utf-8"?>\n<S:log-report xmlns:S="svn:" xmlns:D="DAV:">\n${items.join("\n")}\n</S:log-report>`;

describe("a board's SVN repository (TOD-340)", () => {
  it("is a folder at an https address, without a password", () => {
    expect(parseSvn(" https://svn.Apache.org/repos/ASF/subversion/trunk/ ")).toEqual({ host: "svn.apache.org", path: "repos/ASF/subversion/trunk" });
    for (const text of [undefined, "", "http://h/x", "svn://h/x", "svn+ssh://h/x", "https://me:pass@h/x", "https://h/", "https://h/../x", "https://h/a b", "https://h/x?y=1", "https://h/a//b"]) expect(parseSvn(text), text).toBeNull();
  });

  it("is the board's own, else its plugin's, allowed with the plugin", () => {
    expect(boardSvn({ plugin: "akismet" })).toEqual({ host: "plugins.svn.wordpress.org", path: "akismet" });
    expect(boardSvn({ plugin: "akismet", svn: "https://h/x" })).toEqual({ host: "h", path: "x" });
    expect(boardSvn({ svn: "svn://h/x" })).toBeNull();
    expect(boardSvn({})).toBeNull();
    expect(svnKey({ host: "plugins.svn.wordpress.org", path: "akismet/trunk" })).toBe("wordpress:wordpress.org/akismet");
    expect(svnKey({ host: "h", path: "X" })).toBe("svn:h/x");
  });

  it("gives its commits, latest first, as plain text", () => {
    const commits = parseSvnLog(log(item(7, "R&#233;pare &lt;b&gt; &amp;amp; TOD-3\n"), item(9, btoa("bin"), ' encoding="base64"'), item(0, "no"), item(8, "")));
    expect(commits.map((c) => [c.revision, c.message])).toEqual([
      [9, "bin"],
      [8, ""],
      [7, "Répare <b> &amp; TOD-3"],
    ]);
    expect(commits[2]).toMatchObject({ author: "kirua", date: "2026-10-19T21:01:58.186Z" });
    expect(parseSvnLog(log())).toEqual([]);
    expect(() => parseSvnLog("<html>")).toThrow("unexpected answer");
  });

  it("leads to the cards a message names, by any key the board had", () => {
    const cards = [1, 2, 3].map((number) => ({ id: `c${number}`, number }) as Card);
    const named = (message: string) => cardsOfMessage(message, { key: "TOD", formerKeys: ["OLD"] }, cards).map((c) => c.id);
    expect(named("TOD-1, OLD-3 and SOL-2, TOD-9")).toEqual(["c1", "c3"]);
    expect(named("nothing")).toEqual([]);
  });
});
