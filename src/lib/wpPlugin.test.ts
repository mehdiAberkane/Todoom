import { beforeEach, describe, expect, it } from "vitest";
import ASKS from "./pluginAsks.json";
import { boardPlugins, forgetPlugins, newTopics, newVersions, pluginNotices, readPlugin, topicNotices, watchedPlugins, type SeenTopics } from "./pluginWatch";
import { DEFAULT_SETTINGS } from "./loadFolder";
import { askPlugin, changesOf, compareVersions, isPluginSlug, parseDownloads, parsePlugin, parsePluginInfo, parseTags, parseTopics, plainText, publishProblems, versionOfTag } from "./wpPlugin";
import { parseReviews } from "./reviews";
import type { Board } from "../types";

const INFO = JSON.stringify({
  name: "Password &#8211; Policy",
  slug: "password-policy",
  version: "1.10.0",
  last_updated: "2026-10-19 9:01pm GMT",
  tested: "6.9",
  active_installs: 10,
  rating: 93,
  num_ratings: 3,
  support_threads: 4,
  support_threads_resolved: 1,
  homepage: "https://github.com/me/password-policy",
  versions: { "1.9.0": "https://x/1.9.0.zip", "1.10.0": "https://x/1.10.0.zip", trunk: "https://x/trunk.zip" },
  sections: { changelog: "<h4>1.10.0</h4><ul>\n<li>New <strong>rule</strong> &amp; fix</li>\n<li>Faster</li>\n</ul><h4>1.9.0</h4><p>Old</p>" },
});
const TAGS = `<?xml version="1.0"?><D:multistatus xmlns:D="DAV:"><D:response><D:href>/password-policy/tags/</D:href><D:propstat><D:prop><lp1:creationdate>2026-10-19T21:01:00.5Z</lp1:creationdate></D:prop></D:propstat></D:response>
<D:response xmlns:lp1="DAV:"><D:href>/password-policy/tags/1.9.0/</D:href><D:propstat><D:prop><lp1:creationdate>2026-09-01T10:00:00.123456Z</lp1:creationdate></D:prop></D:propstat></D:response></D:multistatus>`;

const board = (id: string, plugin?: string, archivedAt: string | null = null) => ({ id, name: id, columns: [], labels: [], order: 1, archivedAt, createdAt: "", updatedAt: "", plugin }) as Board;

describe("the plugin a board names (TOD-336)", () => {
  it("is read from its page in any language, its SVN repository or its short name", () => {
    for (const typed of ["https://fr.wordpress.org/plugins/password-policy/", "https://wordpress.org/plugins/password-policy/#developers", "pt-br.wordpress.org/plugins/password-policy", "https://plugins.svn.wordpress.org/password-policy/trunk/", " Password-Policy "]) {
      expect(parsePlugin(typed), typed).toBe("password-policy");
    }
    for (const typed of ["", undefined, "https://github.com/me/x", "https://wordpress.org.evil.com/plugins/x/", "https://evil.com/?https://wordpress.org/plugins/x/", "https://wordpress.org/plugins/../", "a/b", "-x", "a b"]) {
      expect(parsePlugin(typed), typed).toBeNull();
    }
    expect(isPluginSlug("x".repeat(101))).toBe(false);
  });

  it("is asked about on WordPress.org's own sites only", () => {
    for (const ask of Object.values(ASKS)) expect(new URL(ask.url).host).toMatch(/^((api|plugins\.svn)\.)?wordpress\.org$/);
  });
});

describe("what WordPress.org says (TOD-336)", () => {
  it("is read with the dates of the tags and the downloads", () => {
    const info = parsePluginInfo("password-policy", { info: INFO, tags: TAGS, downloads: '{"2026-12-31":"12","2026-12-30":"7","2027-01-01":"1"}' }, new Date("2027-01-01T08:00:00Z"));
    expect(info).toEqual({
      slug: "password-policy",
      name: "Password – Policy",
      version: "1.10.0",
      updatedAt: "2026-10-19T21:01:00.000Z",
      tested: "6.9",
      installs: 10,
      rating: 4.7,
      ratings: 3,
      support: { topics: 4, solved: 1 },
      changes: "- New rule & fix\n- Faster",
      versions: [
        { version: "1.10.0", date: null },
        { version: "1.9.0", date: "2026-09-01T10:00:00.123Z" },
      ],
      downloads: [
        { day: "2026-12-30", count: 7 },
        { day: "2026-12-31", count: 12 },
      ],
      repo: "https://github.com/me/password-policy",
      svn: null,
      questions: null,
      reviews: null,
    });
  });

  it("does without what couldn't be read, but not without the plugin itself", async () => {
    const info = await askPlugin("x", async (_slug, what) => {
      if (what === "info") return JSON.stringify({ version: "1", versions: [] });
      throw new Error("failed:HTTP 500");
    });
    expect(info).toMatchObject({ name: "x", version: "1", rating: null, repo: null, downloads: [], versions: [{ version: "1", date: null }] });
    await expect(askPlugin("x", async () => Promise.reject(new Error("notfound")))).rejects.toThrow("notfound");
    expect(() => parsePluginInfo("x", { info: '{"error":"?"}' })).toThrow();
    expect(parseDownloads("[]", "2027-01-01")).toEqual([]);
    expect(parseTags("<html>")).toEqual(new Map());
  });

  it("is plain text, never HTML", () => {
    expect(plainText('<p onclick="x">A &lt;b&gt; <img src=x onerror=alert(1)>B</p><p>C&#0;</p>')).toBe("A <b> B\nC");
    expect(plainText("<scr<script>ipt>x</script> 1 <2")).toBe("script>x 1 2");
    expect(changesOf("<h4>Version 2.0 (May)</h4><p>Two</p><h4>1.0</h4><p>One</p>", "2.0")).toBe("Two");
    expect(changesOf("<h4>1.0.1</h4><p>x</p>", "1.0")).toBe("");
  });

  it("sorts versions as numbers, a pre-release before its version", () => {
    expect(["1.9", "1.10", "1.10-beta", "1.2.0"].sort(compareVersions)).toEqual(["1.2.0", "1.9", "1.10-beta", "1.10"]);
    expect(compareVersions("v1.2", "1.2.0")).toBe(0);
  });
});

describe("a version half published (TOD-337)", () => {
  const now = Date.parse("2027-01-01T12:00:00Z");
  const old = "2027-01-01T10:00:00Z";
  const fresh = "2027-01-01T11:30:00Z";
  const tagsXml = (tags: Record<string, string>) => Object.entries(tags).map(([v, at]) => `<D:response><D:href>/p/tags/${v}/</D:href><x:creationdate>${at}</x:creationdate></D:response>`).join("");
  const read = (version: string, stable: string, tags: Record<string, string>, at = old) =>
    parsePluginInfo("p", { info: JSON.stringify({ version, versions: {} }), readme: `=== P ===\nStable tag: ${stable}\n`, readmeDate: `<D:creationdate>${at}</D:creationdate>`, tags: tagsXml({ "1.3.2": "2026-01-01T00:00:00Z", ...tags }) });
  const kinds = (info: ReturnType<typeof read>, tag?: string, at = old) => publishProblems(info, tag ? { name: tag, at } : null, now).map((p) => p.kind);

  it("says a Git tag that isn't online, an hour later, until it is", () => {
    expect(kinds(read("1.3.2", "1.3.2", {}), "v1.4.0")).toEqual(["notOnline"]);
    expect(kinds(read("1.3.2", "1.3.2", {}), "v1.4.0", fresh)).toEqual([]);
    expect(kinds(read("1.3.2", "1.3.2", {}), "v1.4.0", "")).toEqual([]);
    expect(kinds(read("1.4.0", "1.4.0", { "1.4.0": old }), "v1.4.0")).toEqual([]);
    for (const tag of ["1.3.2", "v1.3.1", "1.4.0-beta.2", "1.4.0-rc1", "theme-2.0.0"]) expect(kinds(read("1.3.2", "1.3.2", {}), tag), tag).toEqual([]);
    expect(["v1.4", "release-1.4", "p/1.4", "release 1.4"].map((tag) => versionOfTag(tag, "p"))).toEqual(["1.4", "1.4", "1.4", "1.4"]);
  });

  it("says a Stable tag without its folder, but not trunk", () => {
    expect(kinds(read("1.3.2", "1.4.0", {}))).toEqual(["noTag"]);
    expect(kinds(read("1.3.2", "1.4.0", {}, fresh))).toEqual([]);
    expect(kinds(read("1.3.2", "trunk", { "1.4.0": old }))).toEqual([]);
  });

  it("says a later version the Stable tag doesn't name yet", () => {
    expect(kinds(read("1.3.2", "1.3.2", { "1.4.0": old }))).toEqual(["oldStable"]);
    expect(kinds(read("1.3.2", "1.3.2", { "1.4.0": fresh }))).toEqual([]);
    expect(kinds(read("1.3.2", "1.3.2", { "1.4.0-rc1": old }))).toEqual([]);
  });

  it("knows the latest tag without any CI on it", () => {
    const sets = (more: object) => ({ data: { repository: { open: { nodes: [] }, merged: { nodes: [] }, ...more }, project: { open: { nodes: [] }, merged: { nodes: [] }, ...more } } });
    const tag = (target: object) => JSON.stringify(sets({ tags: { nodes: [{ name: "1.4", target }] } }));
    expect(parseReviews("github", tag({ committedDate: old }))).toMatchObject({ release: null, latestTag: { name: "1.4", at: old } });
    expect(parseReviews("github", tag({ tagger: { date: fresh }, target: { committedDate: old } })).latestTag?.at).toBe(fresh);
    expect(parseReviews("gitlab", JSON.stringify(sets({ releases: { nodes: [{ tagName: "v2", releasedAt: old }] }, tags: { nodes: [] } }))).latestTag).toEqual({ name: "v2", at: old });
    expect(parseReviews("github", JSON.stringify(sets({})))).not.toHaveProperty("latestTag");
  });
});

describe("the plugin's forum (TOD-339)", () => {
  const feed = (...items: [slug: string, title: string, date: string, text?: string][]) =>
    `<rss><channel><title>x</title><link>https://wordpress.org/support/</link>${items
      .map(([slug, title, date, text = ""]) => `<item><title>${title}</title><link>${slug.startsWith("http") ? slug : `https://wordpress.org/support/topic/${slug}/`}</link><pubDate>${date}</pubDate><dc:creator>an &amp; on</dc:creator><description><![CDATA[${text}]]></description></item>`)
      .join("")}</channel></rss>`;
  const at = (day: number) => new Date(Date.UTC(2026, 11, day)).toUTCString();
  const read = (support: string | null, reviews: string | null = null) => parsePluginInfo("p", { info: JSON.stringify({ version: "1", versions: {} }), support, reviews });

  it("gives plain text and links to wordpress.org only", () => {
    expect(parseTopics(feed(["nice", "[My Plugin] Nice &#8211; really (4 stars)", at(3), '<p>\n Replies: 2 </p><p>Rating: 4 stars</p><p>Good <img src=x onerror="alert(1)">one</p>']))).toEqual([
      { title: "Nice – really", url: "https://wordpress.org/support/topic/nice/", author: "an & on", date: "2026-12-03T00:00:00.000Z", stars: 4, text: "Good one" },
    ]);
    for (const url of ["https://evil.com/support/topic/x/", "javascript:alert(1)", "https://wordpress.org.evil.com/support/topic/x/", "https://wordpress.org/support/topic/x/?a=https://evil.com", "http://wordpress.org/support/topic/x/"]) expect(parseTopics(feed([url, "x", at(1)])), url).toEqual([]);
    expect(parseTopics("<html>")).toEqual([]);
    expect(parseTopics(feed(...Array.from({ length: 30 }, (_, i): [string, string, string] => [`t${i}`, "x", at(1)])))).toHaveLength(10);
  });

  it("says a new topic once, never the first look, nor an old one brought back", () => {
    const now = new Date(Date.UTC(2026, 11, 20));
    const look = (seen: SeenTopics, support: string | null, reviews: string | null = null) => newTopics(seen, [read(support, reviews)], now);
    const first = look({}, feed(["a", "A", at(10)]));
    expect(first.fresh).toEqual([]);
    const next = look(first.seen, feed(["b", "B", at(21)], ["a", "A", at(10)], ["old", "Old", at(1)]), feed(["r", "R (5 stars)", at(21)]));
    expect(next.fresh.map((f) => [f.kind, f.topic.title])).toEqual([["questions", "B"]]);
    expect(look(next.seen, feed(["b", "B", at(21)])).fresh).toEqual([]);
    // Not read this time: nothing is forgotten.
    expect(look(next.seen, null).seen).toEqual(next.seen);
    expect(look(next.seen, null, feed(["s", "S (1 star)", at(22)])).fresh[0].topic.stars).toBe(1);
  });

  it("notifies only when asked for, a few at a time", () => {
    const first = newTopics({}, [read(feed())], new Date(Date.UTC(2026, 11, 1)));
    const { fresh } = newTopics(first.seen, [read(feed(...[1, 2, 3, 4, 5].map((n): [string, string, string] => [`t${n}`, `T${n}`, at(n + 1)])))]);
    expect(fresh).toHaveLength(5);
    expect(topicNotices(fresh, DEFAULT_SETTINGS, "s")).toEqual([]);
    const on = { ...DEFAULT_SETTINGS, reviewNotifications: { pluginTopics: true } };
    expect(topicNotices(fresh, on, "s").map((n) => [n.kind, n.title, n.count])).toEqual([["pluginQuestion", "T5", undefined], ["pluginQuestion", "T4", undefined], ["more", "", 3]]);
    expect(topicNotices(fresh, { ...on, notifications: { enabled: false } }, "s")).toEqual([]);
  });
});

describe("following the plugins (TOD-336)", () => {
  beforeEach(forgetPlugins);
  const info = (version: string) => parsePluginInfo("p", { info: JSON.stringify({ version, versions: {} }) });

  it("reads each one once, and only those allowed here", () => {
    const boards = [board("a", "https://wordpress.org/plugins/x/"), board("b", "x"), board("c", "y"), board("d", "z", "2026-01-01T00:00:00Z"), board("e", "http://no")];
    expect(boardPlugins(boards)).toEqual(["x", "y"]);
    expect(watchedPlugins(boards, { "wordpress:wordpress.org/x": true, "wordpress:wordpress.org/y": false })).toEqual(["x"]);
  });

  it("says a new version once, never the first look nor a version put back", () => {
    const first = newVersions({}, [info("1.0")]);
    expect(first.fresh).toEqual([]);
    const next = newVersions(first.seen, [info("1.1")]);
    expect(next.fresh.map((i) => i.version)).toEqual(["1.1"]);
    expect(newVersions(next.seen, [info("1.1")]).fresh).toEqual([]);
    expect(newVersions(next.seen, [info("1.0")]).fresh).toEqual([]);
    expect(pluginNotices(next.fresh, DEFAULT_SETTINGS, "s")).toMatchObject([{ kind: "releasePublished", number: "1.1", url: "https://wordpress.org/plugins/p/" }]);
  });

  it("keeps the last answer when the site doesn't reply, but shows nothing of a refused one", async () => {
    const good = { readPlugin: async () => JSON.stringify({ version: "1", versions: {} }) };
    const fails = (code: string) => ({ readPlugin: () => Promise.reject(new Error(code)) });
    expect((await readPlugin("p", 0, good)).info?.version).toBe("1");
    expect(await readPlugin("p", 60_000, fails("failed:x"))).toMatchObject({ error: null });
    expect(await readPlugin("p", -1, fails("failed:x"))).toMatchObject({ info: { version: "1" }, error: { code: "failed" } });
    expect(await readPlugin("p", -1, fails("refusedrepo:wordpress.org/p"))).toMatchObject({ info: null, error: { code: "refusedrepo" } });
  });
});
