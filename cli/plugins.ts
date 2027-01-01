// What WordPress.org says of the boards' plugins (TOD-336), for the todoom MCP server. The
// same questions as the application's (sites.rs), for the plugins allowed on this computer.
import type { Board } from "../src/types";
import { eachAtOnce } from "../src/lib/atOnce";
import ASKS from "../src/lib/pluginAsks.json";
import { publishText } from "../src/lib/publishText";
import { MAX_WATCHED, watchedRepos } from "../src/lib/reviewWatch";
import { parseRepo, parseReviews, repoKey, reviewError, type GitTag } from "../src/lib/reviews";
import { reviewErrorText } from "../src/lib/reviewErrorText";
import { askPlugin, isPluginSlug, parsePlugin, pluginKey, pluginUrl, publishProblems, type PluginAsk, type PluginInfo } from "../src/lib/wpPlugin";
import { forgeAccess, readReviews, type ForgeAccess } from "./forge";
import { TodoomError } from "./store";
import { VERSION } from "./version";

const TIMEOUT_MS = 25_000;
const MAX_ANSWER = 4 * 1024 * 1024;

interface SiteAsk {
  method: string;
  url: string;
  depth?: string;
  body?: string;
}

/** Asks a site: no redirect followed, at most MAX_ANSWER; the errors are the application's codes. */
export const askSite = async (ask: SiteAsk, get: typeof fetch = fetch): Promise<string> => (await sendSite(ask, get)).text;

/** The answer, and the latest revision when an SVN repository gave it. */
export async function sendSite(ask: SiteAsk, get: typeof fetch = fetch): Promise<{ text: string; youngest: string | null }> {
  let answer: Response;
  try {
    answer = await get(ask.url, {
      method: ask.method,
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "User-Agent": `Todoom/${VERSION}`, ...(ask.depth ? { Depth: ask.depth } : {}), ...(ask.body ? { "Content-Type": "text/xml" } : {}) },
      body: ask.body,
    });
  } catch (e) {
    throw new Error(`failed:${e instanceof Error ? (e.name === "TimeoutError" ? "timeout" : e.message) : e}`, { cause: e });
  }
  if (answer.status === 404 || answer.status === 410) throw new Error("notfound");
  if (!answer.ok) throw new Error(`failed:HTTP ${answer.status}`);
  const kept: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of (answer.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > MAX_ANSWER) throw new Error("failed:answer too long");
    kept.push(chunk);
  }
  const youngest = answer.headers.get("SVN-Youngest-Rev") ?? "";
  return { text: Buffer.concat(kept).toString("utf8"), youngest: /^\d{1,15}$/.test(youngest) ? youngest : null };
}

export function pluginAsk(slug: string, what: PluginAsk): SiteAsk {
  const ask: SiteAsk = ASKS[what];
  if (!isPluginSlug(slug)) throw new Error("badrepo");
  return { ...ask, url: ask.url.replace("{slug}", slug) };
}

/** The plugins of the boards, or of one, as they are online; those not allowed here are said, never asked. */
export async function pluginStatus(
  { boards, board }: { boards: Board[]; board?: Board },
  read = (slug: string, what: PluginAsk) => askSite(pluginAsk(slug, what)),
  access: ForgeAccess = forgeAccess(),
  readRepo = readReviews,
) {
  const named = new Map<string, Board[]>();
  for (const b of board ? [board] : boards) {
    const slug = b.archivedAt ? null : parsePlugin(b.plugin);
    if (slug) named.set(slug, [...(named.get(slug) ?? []), b]);
  }
  if (board && !named.size) throw new TodoomError(`« ${board.name} » n'a pas de plugin WordPress.org (update_board, plugin)`);
  const infos = new Map<string, PluginInfo>();
  const unread = new Map<string, string>();
  const may = [...named.keys()].filter((slug) => access.repos[pluginKey(slug)] === true).slice(0, MAX_WATCHED);
  await eachAtOnce(may, 2, async (slug) => {
    try {
      infos.set(slug, await askPlugin(slug, read));
    } catch (e) {
      unread.set(slug, reviewErrorText(reviewError(e)));
    }
  });
  // The latest Git tag of a board's repository, when it may be read here too: a version tagged and never published.
  const tags = new Map<string, GitTag>();
  const repos = watchedRepos([...infos.keys()].flatMap((slug) => named.get(slug)!), access.hosts, access.repos);
  await eachAtOnce(repos, 2, async ({ key, repo }) => {
    const tag = await readRepo(repo.forge, repo.host, repo.path)
      .then((said) => parseReviews(repo.forge, said, Date.now(), repo.host).latestTag)
      .catch(() => undefined);
    if (tag) tags.set(key, tag);
  });
  const warnings = (slug: string, info: PluginInfo) => {
    const own = named.get(slug)!.flatMap((b) => {
      const repo = parseRepo(b.repo);
      return (repo && tags.get(repoKey(repo))) ?? [];
    });
    return [...new Set((own.length ? own : [null]).flatMap((tag) => publishProblems(info, tag).map(publishText)))];
  };
  const names = (slug: string) => named.get(slug)!.map((b) => b.name);
  return {
    checkedAt: new Date().toISOString(),
    plugins: [...infos.values()].map(({ slug, ...info }) => ({ boards: names(slug), plugin: slug, url: pluginUrl(slug), warnings: warnings(slug, { slug, ...info }), ...info, versions: info.versions.slice(0, 20) })),
    // Only the user allows one, in the application.
    notRead: [...named.keys()].filter((slug) => !infos.has(slug)).map((slug) => ({ boards: names(slug), plugin: slug, why: unread.get(slug) ?? "Pas autorisé sur cet ordinateur : l'utilisateur l'autorise dans le panneau « PR/MR » du tableau." })),
  };
}
