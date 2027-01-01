// A board's plugin on WordPress.org (TOD-336): which one a board names, and what the site
// says of it. Asked by the app (sites.rs) and by the todoom MCP server (cli/plugins.ts),
// both at the addresses of pluginAsks.json. Everything read is written by others: kept as
// plain text.

import { parseRepo, type GitTag } from "./reviews";

/** The WordPress.org name of a plugin: lower case letters, digits and dashes (is_plugin_slug in Rust). */
export const isPluginSlug = (slug: string) => /^[a-z0-9][a-z0-9-]{0,99}$/.test(slug);

/** The plugin named by its address (the page in any language, its SVN repository) or its short name; null when it isn't one. */
export function parsePlugin(text: string | undefined): string | null {
  const typed = text?.trim().toLowerCase() ?? "";
  if (isPluginSlug(typed)) return typed;
  const found =
    /^(?:https?:\/\/)?(?:[a-z-]+\.)?wordpress\.org\/plugins\/([^/?#]+)(?:[/?#].*)?$/.exec(typed) ?? /^(?:https?:\/\/)?plugins\.svn\.wordpress\.org\/([^/?#]+)(?:\/.*)?$/.exec(typed);
  return found && isPluginSlug(found[1]) ? found[1] : null;
}

/** Its name in this computer's answers, beside the repositories' (repoKey). */
export const pluginKey = (slug: string) => `wordpress:wordpress.org/${slug}`;
export const pluginUrl = (slug: string) => `https://wordpress.org/plugins/${slug}/`;

export interface PluginVersion {
  version: string;
  /** When its tag was written in the SVN repository; null when it isn't known. */
  date: string | null;
}

export interface PluginInfo {
  slug: string;
  name: string;
  version: string;
  /** ISO; null when the site's date can't be read. */
  updatedAt: string | null;
  /** The latest WordPress it says it was tested with. */
  tested: string;
  /** At least this many sites have it active: the site rounds down. */
  installs: number;
  /** Out of 5; null without any. */
  rating: number | null;
  ratings: number;
  /** Support topics of the last two months, as the site counts them. */
  support: { topics: number; solved: number };
  /** What the online version changes, as plain text; "" when its changelog doesn't say. */
  changes: string;
  /** Latest first, the online one included. */
  versions: PluginVersion[];
  /** Downloads of each of the last days, oldest first. */
  downloads: { day: string; count: number }[];
  /** The GitHub or GitLab repository its page gives, if any. */
  repo: string | null;
  /** What its SVN repository holds, to tell a version left half published (TOD-337); null when it wasn't read. */
  svn: SvnState | null;
  /** The latest questions of its support forum and the latest reviews (TOD-339), written by anyone; null when they weren't read. */
  questions: PluginTopic[] | null;
  reviews: PluginTopic[] | null;
}

export interface PluginTopic {
  title: string;
  /** On wordpress.org, always. */
  url: string;
  author: string;
  date: string | null;
  /** Out of 5, for a review. */
  stars: number | null;
  /** Its beginning, as plain text. */
  text: string;
}

export interface SvnState {
  /** « Stable tag » of trunk/readme.txt: the version WordPress.org is told to serve. */
  stable: string;
  /** When that file was last written; null when it isn't known. */
  stableAt: string | null;
  /** That version has its folder in tags/ (or is trunk itself). */
  hasTag: boolean;
  /** The highest version in tags/, pre-releases left out. */
  newest: PluginVersion | null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", hellip: "…", ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»" };
const decode = (text: string) =>
  text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|([a-z]{2,8}));/gi, (all, dec: string, hex: string, name: string) => {
    if (name) return ENTITIES[name.toLowerCase()] ?? all;
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code > 31 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : "";
  });

/** Each « < » goes with what follows up to its « > », even one never closed: none is left. */
const withoutTags = (html: string) =>
  html
    .split("<")
    .map((part, i) => (i ? part.slice(part.indexOf(">") + 1) : part))
    .join("");

/** HTML as plain text: its lines and list items, no tag. Shown as text, never as HTML. */
export const plainText = (html: string) =>
  decode(withoutTags(html.replace(/<li[^>]*>/gi, "\n- ").replace(/<(?:br|\/p|\/li|\/h\d|\/ul|\/ol|\/div)\b[^>]*>/gi, "\n")))
    .split("\n")
    .map((l) => l.replace(/[ \t\r]+/g, " ").trim())
    .filter((l, i, all) => l && l !== "-" && !(i && l === all[i - 1]))
    .join("\n");

/** What a version changes: the changelog from its heading to the next one. */
export function changesOf(changelog: string, version: string): string {
  const parts = changelog.split(/(?=<h[1-6][^>]*>)/i);
  const own = parts.find((p) => {
    const title = plainText(/^<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/i.exec(p)?.[1] ?? "");
    return title.split(/[^\w.-]+/).some((word) => word.replace(/^v/i, "") === version);
  });
  return own ? plainText(own.replace(/^<h[1-6][^>]*>[\s\S]*?<\/h[1-6]>/i, "")).slice(0, 4000) : "";
}

/** -1, 0 or 1: 1.10 after 1.9, 1.2.0 the same as 1.2, a pre-release (1.2-beta) before its version. */
export function compareVersions(a: string, b: string): number {
  const read = (v: string) => {
    const [, numbers = "", rest = ""] = /^v?(\d+(?:\.\d+)*)(.*)$/i.exec(v.trim()) ?? ["", "", v];
    return { numbers: numbers ? numbers.split(".").map(Number) : [], rest: rest.replace(/^[-._+ ]+/, "") };
  };
  const x = read(a);
  const y = read(b);
  for (let i = 0; i < Math.max(x.numbers.length, y.numbers.length); i++) {
    const d = (x.numbers[i] ?? 0) - (y.numbers[i] ?? 0);
    if (d) return Math.sign(d);
  }
  if (x.rest === y.rest) return 0;
  if (!x.rest || !y.rest) return x.rest ? -1 : 1;
  return Math.sign(x.rest.localeCompare(y.rest, "en", { numeric: true }));
}

const number = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : 0);
const line = (v: unknown, max = 200) => (typeof v === "string" ? plainText(v).replace(/\n/g, " ").slice(0, max) : "");

/** « 2026-10-19 9:01pm GMT », as ISO. */
function siteDate(text: unknown): string | null {
  const m = typeof text === "string" && /^(\d{4}-\d{2}-\d{2}) (\d{1,2}):(\d{2})(am|pm) GMT$/i.exec(text);
  if (!m) return null;
  const hour = (Number(m[2]) % 12) + (m[4].toLowerCase() === "pm" ? 12 : 0);
  const at = new Date(`${m[1]}T${String(hour).padStart(2, "0")}:${m[3]}:00Z`);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

/** The tags of an SVN repository and when each was written (PROPFIND on its tags/ folder). */
export function parseTags(xml: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const [, block] of xml.matchAll(/<(?:\w+:)?response\b[^>]*>([\s\S]*?)<\/(?:\w+:)?response>/g)) {
    const href = /<(?:\w+:)?href>([^<]*)</.exec(block)?.[1] ?? "";
    const name = /\/tags\/([^/]+)\/?$/.exec(href)?.[1];
    const date = /<(?:\w+:)?creationdate[^>]*>([^<]*)</.exec(block)?.[1] ?? "";
    if (!name || Number.isNaN(Date.parse(date))) continue;
    try {
      out.set(decodeURIComponent(decode(name)), new Date(date).toISOString());
    } catch {
      /* a name that isn't one */
    }
  }
  return out;
}

/** { "2026-12-31": "10", … }, oldest first; the day under way left out, its count is not finished. */
export function parseDownloads(json: string, today: string): { day: string; count: number }[] {
  const raw: unknown = JSON.parse(json);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
  return Object.entries(raw)
    .filter(([day, n]) => /^\d{4}-\d{2}-\d{2}$/.test(day) && day < today && /^\d{1,12}$/.test(String(n)))
    .map(([day, n]) => ({ day, count: Number(n) }))
    .sort((a, b) => a.day.localeCompare(b.day));
}

/** What the site says of a plugin. Only `info` is needed: the others add to it when they were read. */
export function parsePluginInfo(slug: string, answers: { info: string } & { [what in Exclude<PluginAsk, "info">]?: string | null }, now = new Date()): PluginInfo {
  const raw = JSON.parse(answers.info) as Record<string, unknown> | null;
  if (!raw || typeof raw !== "object" || typeof raw.version !== "string") throw new Error("failed:?");
  const version = line(raw.version, 50);
  const tags = answers.tags ? parseTags(answers.tags) : new Map<string, string>();
  const named = raw.versions && typeof raw.versions === "object" ? Object.keys(raw.versions).filter((v) => v !== "trunk") : [];
  const versions = [...new Set([version, ...named])]
    .slice(0, 500)
    .sort((a, b) => compareVersions(b, a))
    .map((v) => ({ version: v.slice(0, 50), date: tags.get(v) ?? null }));
  const ratings = number(raw.num_ratings);
  const sections = raw.sections as { changelog?: unknown } | undefined;
  let downloads: PluginInfo["downloads"] = [];
  try {
    if (answers.downloads) downloads = parseDownloads(answers.downloads, now.toISOString().slice(0, 10)).slice(-7);
  } catch {
    /* not what was expected: shown without */
  }
  const home = typeof raw.homepage === "string" ? raw.homepage : "";
  return {
    slug,
    name: line(raw.name) || slug,
    version,
    updatedAt: siteDate(raw.last_updated),
    tested: line(raw.tested, 50),
    installs: number(raw.active_installs),
    // The site gives it out of 100.
    rating: ratings ? Math.round(number(raw.rating) / 2) / 10 : null,
    ratings,
    support: { topics: number(raw.support_threads), solved: number(raw.support_threads_resolved) },
    changes: changesOf(typeof sections?.changelog === "string" ? sections.changelog : "", version),
    versions,
    downloads,
    repo: [raw.repository_url, home].find((u): u is string => typeof u === "string" && /^https:\/\/(github\.com|gitlab\.[^/]+)\//i.test(u) && !!parseRepo(u)) ?? null,
    questions: answers.support ? parseTopics(answers.support) : null,
    reviews: answers.reviews ? parseTopics(answers.reviews) : null,
    svn: answers.readme && answers.tags ? svnState(answers.readme, answers.readmeDate ?? "", tags) : null,
  };
}

const MAX_TOPICS = 10;

/** The topics of a forum's RSS feed, latest first. What doesn't lead to a topic of wordpress.org is left out. */
export function parseTopics(rss: string): PluginTopic[] {
  const topics: PluginTopic[] = [];
  for (const [, item] of rss.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/g)) {
    const tag = (name: string) => {
      const inner = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(item)?.[1].trim() ?? "";
      return /^<!\[CDATA\[([\s\S]*)\]\]>$/.exec(inner)?.[1] ?? inner;
    };
    const url = /^https:\/\/(?:[a-z-]+\.)?wordpress\.org\/support\/topic\/[\w%-]+\/?$/.exec(decode(tag("link")))?.[0];
    if (!url) continue;
    // « [Plugin] The title (5 stars) »
    const [, title, stars] = /^(?:\[[^\]]*\] )?(.*?)(?: \((\d) stars?\))?$/.exec(line(tag("title"), 300)) ?? [];
    const date = Date.parse(tag("pubDate"));
    topics.push({
      title: title || url,
      url,
      author: line(tag("dc:creator"), 100),
      date: Number.isNaN(date) ? null : new Date(date).toISOString(),
      stars: stars ? Number(stars) : null,
      text: plainText(tag("description")).replace(/^Replies: \d+\n?/, "").replace(/^Rating: \d stars?\n?/, "").slice(0, 500),
    });
  }
  return topics.sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "")).slice(0, MAX_TOPICS);
}

/** The version a tag names: « 1.4.0 », « v1.4 », « release-1.4.0 », « <slug>-1.4.0 »; null for a pre-release or anything else. */
export function versionOfTag(tag: string, slug = ""): string | null {
  const bare = tag.trim().toLowerCase();
  const own = ["release", "version", slug].find((p) => p && bare.startsWith(p) && /^[-_/@ ]/.test(bare.slice(p.length)));
  return /^v?(\d+(?:\.\d+)*)$/.exec(own ? bare.slice(own.length + 1) : bare)?.[1] ?? null;
}

function svnState(readme: string, readmeDate: string, tags: Map<string, string>): SvnState | null {
  const stable = /^[ \t*]*Stable tag[ \t*]*:[ \t*]*([^\s*]{1,50})/im.exec(readme.slice(0, 20_000))?.[1];
  if (!stable) return null;
  const date = /<(?:\w+:)?creationdate[^>]*>([^<]*)</.exec(readmeDate)?.[1] ?? "";
  const newest = [...tags].filter(([name]) => versionOfTag(name)).sort(([a], [b]) => compareVersions(b, a))[0];
  return {
    stable,
    stableAt: Number.isNaN(Date.parse(date)) ? null : new Date(date).toISOString(),
    hasTag: stable.toLowerCase() === "trunk" || tags.has(stable),
    newest: newest ? { version: newest[0], date: newest[1] } : null,
  };
}

/** Publishing takes several steps, and the site a while to follow: nothing is said before. */
export const PUBLISH_DELAY_MS = 60 * 60_000;

export type PublishProblem =
  /** The latest Git tag isn't what the site serves. */
  | { kind: "notOnline"; tag: string; online: string }
  /** The version to serve has no folder in tags/. */
  | { kind: "noTag"; stable: string }
  /** A later version is in tags/, and « Stable tag » still names the one before. */
  | { kind: "oldStable"; newest: string; stable: string };

/** What was forgotten while publishing a version: gone by itself once it is online. */
export function publishProblems(info: PluginInfo, tag?: GitTag | null, now = Date.now()): PublishProblem[] {
  // Without a date, the step isn't known to be over.
  const settled = (at: string | null | undefined) => !!at && now - Date.parse(at) >= PUBLISH_DELAY_MS;
  const out: PublishProblem[] = [];
  const { svn } = info;
  if (svn && !svn.hasTag && settled(svn.stableAt)) out.push({ kind: "noTag", stable: svn.stable });
  const served = svn && versionOfTag(svn.stable);
  if (svn?.newest && served && compareVersions(svn.newest.version, served) > 0 && settled(svn.newest.date)) out.push({ kind: "oldStable", newest: svn.newest.version, stable: svn.stable });
  const version = tag ? versionOfTag(tag.name, info.slug) : null;
  if (version && compareVersions(version, info.version) > 0 && settled(tag?.at)) out.push({ kind: "notOnline", tag: tag!.name, online: info.version });
  return out;
}

export type PluginAsk = "info" | "downloads" | "tags" | "readme" | "readmeDate" | "support" | "reviews";

/** Everything about a plugin: a refusal or a failure of `info` is thrown, the others are done without. */
export async function askPlugin(slug: string, ask: (slug: string, what: PluginAsk) => Promise<string>): Promise<PluginInfo> {
  const info = await ask(slug, "info");
  const others = ["downloads", "tags", "readme", "readmeDate", "support", "reviews"] as const;
  const said = await Promise.all(others.map(async (what) => [what, await ask(slug, what).catch(() => null)] as const));
  return parsePluginInfo(slug, { info, ...Object.fromEntries(said) });
}
